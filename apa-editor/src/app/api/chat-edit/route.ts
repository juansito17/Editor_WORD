import { verifyUrls, resolveDoi, buildApaFromCrossRef, searchCrossRefByBibliographicQuery } from '@/lib/referenceTools';
import type { WebSearchModelId } from '@/lib/referenceTools';
import { GeminiCliClient } from '@/lib/gemini-cli';
import type { GeminiCliModelId } from '@/lib/gemini-cli/types';
import fs from 'node:fs';
import path from 'node:path';
import { topKByRelevance } from '@/lib/embeddingCache';
import { buildSearchQueries, buildWebSearchContext, performWebSearch } from '../../../lib/searchService';
import { jsonrepair } from 'jsonrepair';
import { runCitationAuditWithAi, runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import {
    createLongFormRun,
    finalizeLongFormRun,
    markLongFormSectionCompleted,
    markLongFormSectionFailed,
    markLongFormSectionStarted,
} from '@/lib/subagentRuntime';
import {
    createCopilotChatCompletion,
    extractCopilotToolCalls,
    streamCopilotTextCompletion,
} from '@/lib/githubCopilot';
import { loadSkills, findSkill } from '@/lib/skills';
import type { Skill } from '@/lib/skills';

export { buildSearchQueries, performWebSearch };

type GeminiRestModelId = 'gemini-3-flash-preview' | 'gemini-2.5-flash-lite' | 'gemini-2.5-pro';

const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
];

function normalizeGeminiRestFallbackModels(input?: unknown): GeminiRestModelId[] {
    if (!Array.isArray(input)) return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    const allowed = new Set<string>(DEFAULT_GEMINI_REST_FALLBACK_MODELS);
    const filtered = input
        .map(value => String(value).trim())
        .filter((value): value is GeminiRestModelId => allowed.has(value));
    const deduped = Array.from(new Set(filtered));
    return deduped.length > 0 ? deduped : [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
}

function buildGeminiCliOptions(fallbackModels: GeminiRestModelId[]): {
    apiModelId: GeminiCliModelId;
    fallbackModelIds: GeminiCliModelId[];
} {
    const normalized = fallbackModels.length > 0 ? fallbackModels : DEFAULT_GEMINI_REST_FALLBACK_MODELS;
    return {
        apiModelId: normalized[0],
        fallbackModelIds: normalized.slice(1),
    };
}

function canFallbackFromCliToApi(error: unknown, enabled: boolean, apiKey?: string): boolean {
    if (!enabled) return false;
    if (!(apiKey?.trim() || process.env.GEMINI_API_KEY)) return false;

    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '');
    return status === 429 || status === 503 || /rate.?limit|resource_exhausted|unavailable|cooling down|enfriamiento/i.test(message);
}

// ── Utilidades ────────────────────────────────────────────────────────────────

function sse(data: object): string {
    return `data: ${JSON.stringify(data)}\n\n`;
}

function classifyError(err: any): 'rate_limit' | 'auth' | 'timeout' | 'unknown' {
    const msg = String(err?.message ?? '');
    const status = err?.status ?? 0;
    if (status === 429 || msg.includes('429') || /quota|rate.?limit|resource_exhausted/i.test(msg)) return 'rate_limit';
    if (status === 401 || status === 403 || /invalid.?api.?key|permission/i.test(msg)) return 'auth';
    if (status === 408 || /timeout|aborted/i.test(msg)) return 'timeout';
    return 'unknown';
}

// ── Streaming via Gemini CLI (OAuth) ────────────────────────────────────────

async function* streamGeminiCli(
    prompt: string,
    systemPrompt: string,
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    apiKey?: string,
    cliFallbackToApiEnabled = false,
): AsyncGenerator<string> {
    const cliModels = buildGeminiCliOptions(fallbackModels);
    const client = new GeminiCliClient({
        apiModelId: cliModels.apiModelId,
        fallbackModelIds: cliModels.fallbackModelIds,
    });
    const messages = [{ role: 'user' as const, content: prompt }];
    try {
        for await (const chunk of client.createMessage(systemPrompt, messages)) {
            if (chunk.type === 'text' && chunk.text) yield chunk.text;
        }
    } catch (error) {
        if (!canFallbackFromCliToApi(error, cliFallbackToApiEnabled, apiKey)) {
            throw error;
        }

        console.warn('Gemini CLI exhausted during chat stream. Falling back to Gemini API.');
        yield* streamGemini(prompt, systemPrompt, apiKey, fallbackModels);
    }
}

// ── Streaming directo a Gemini REST API ───────────────────────────────────────

// Ordered fallback list: preview first, stable models as backup
async function* streamGemini(
    prompt: string,
    systemPrompt: string,
    userApiKey?: string,
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    chatImage?: { data: string, mimeType: string }
): AsyncGenerator<string> {
    const apiKey = userApiKey?.trim() || process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY no configurada. Añade una API key en Configuración.');

    let lastErr: any;

    for (const model of fallbackModels) {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?key=${apiKey}&alt=sse`;

        const parts: any[] = [{ text: prompt }];
        if (chatImage) {
            parts.push({
                inlineData: {
                    data: chatImage.data,
                    mimeType: chatImage.mimeType
                }
            });
        }

        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts }],
                generationConfig: { temperature: 0.3, maxOutputTokens: 8192 },
            }),
            signal: AbortSignal.timeout(120_000),
        });

        if (!res.ok || !res.body) {
            const detail = await res.text().catch(() => '');
            let errMsg = `Gemini API error ${res.status} (${model})`;
            try {
                const errJson = JSON.parse(detail);
                errMsg = errJson?.error?.message ?? errMsg;
            } catch { /* usar el mensaje genérico */ }
            const err: any = new Error(errMsg);
            err.status = res.status;
            // Only retry on overload errors; propagate auth/quota errors immediately
            if (res.status === 503 || res.status === 429) {
                lastErr = err;
                console.warn(`Model ${model} returned ${res.status}, trying next fallback...`);
                continue;
            }
            throw err;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() ?? '';

                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    const json = line.slice(6).trim();
                    if (json === '[DONE]') return;
                    try {
                        const chunk = JSON.parse(json);
                        const text: string = chunk.candidates?.[0]?.content?.parts
                            ?.map((p: any) => p.text ?? '')
                            .join('') ?? '';
                        if (text) yield text;
                    } catch { /* skip malformed chunk */ }
                }
            }
        } finally {
            reader.releaseLock();
        }
        return; // success — stop trying fallback models
    }

    // All models failed
    throw lastErr ?? new Error('Todos los modelos de Gemini están no disponibles ahora mismo.');
}

async function* streamGitHubCopilot(
    prompt: string,
    systemPrompt: string,
    githubToken?: string,
    copilotModel?: string,
): AsyncGenerator<string> {
    yield* streamCopilotTextCompletion({
        githubToken: githubToken ?? '',
        model: copilotModel,
        systemPrompt,
        prompt,
        temperature: 0.3,
        maxTokens: 8192,
        signal: AbortSignal.timeout(120_000),
    });
}

// ── Reparador de JSON malformado ──────────────────────────────────────────────
// Usa jsonrepair para manejar todos los casos: control chars, comas finales,
// comillas no escapadas, JSON truncado, texto extra después del JSON, etc.

// ── Detección de intención "eliminar referencias" ──────────────────────────────
const DELETE_REFS_RE = /\b(borra(r)?|elimina(r)?|quita(r)?|saca(r)?|suprime|suprimir|remueve|remover)\b.{0,60}\b(referencias?|bibliograf[íi]a|fuentes?|citas?|citaciones?)\b|\b(referencias?|bibliograf[íi]a|fuentes?|citas?|citaciones?)\b.{0,40}\b(que no (uso|uso|se usan|se utilicen)|innecesarias|sobrantes|no citadas)\b/i;

function isDeletingReferences(message: string): boolean {
    return DELETE_REFS_RE.test(message);
}

// ── Detección de búsqueda web ────────────────────────────────────────────────

const WEB_SEARCH_RE = /\b(busca|buscar|encuentra|encontrar|localiza|localizar|googlea|investiga|investigar|consulta en internet|referencia de|autor de|artículo de|paper de|doi de|libro de|publicación de|fuente sobre|información sobre|qué dice|quién escribió|año de publicación|cuándo se publicó|datos (de|del|sobre|actualizados)|cifras (de|del|sobre)|estadísticas|estadística|fuente(s)? primaria|dato(s)? actualizado|reciente(s)?|último(s)? informe|último(s)? reporte|noticias (de|sobre)|según (el|la|los|las)|informe (de|del|sobre)|reporte (de|del|sobre)|índice (de|del)|porcentaje (de|del)|tasa (de|del)|crecimiento (de|del)|mercado (de|del)|sector (de|del)|fuente(s)? real(es)?|referencia(s)? real(es)?|fuente(s)? de verdad|referencia(s)? de verdad|fuente(s)? verdadera(s)?|fuente(s)? válida(s)?|fuente(s)? verificada(s)?|fuente(s)? existente(s)?|fuente(s)? bibliográfica(s)?|referencia(s)? bibliográfica(s)?)\b|\b(agrega(r)?|añade|añadir|incluye|incluir|inserta(r)?|pon(er)?|coloca(r)?|añade|suma)\b.{0,60}\b(fuentes?|referencias?)\b/i;

function needsWebSearch(message: string): boolean {
    if (isDeletingReferences(message)) return false;
    return WEB_SEARCH_RE.test(message);
}

// ── Detección de intención "añadir referencias" ────────────────────────────────

const ADD_REFS_RE = /\b(agrega(r)?|añade|añadir|incluye|incluir|inserta(r)?|pon(er)?|coloca(r)?|suma|dame|sugiere|genera|crea|necesito)\b.{0,60}\b(fuentes?|referencias?)\b|\b(fuentes?|referencias?)\b.{0,40}\b(real(es)?|de verdad|verdadera(s)?|válida(s)?|verificada(s)?|existente(s)?|bibliográfica(s)?|académica(s)?)\b/i;

function isAddingReferences(message: string): boolean {
    if (isDeletingReferences(message)) return false;
    return ADD_REFS_RE.test(message);
}

// ── Detección de verificación de links ─────────────────────────────────────────

const VERIFY_LINKS_RE = /\b(verifica|verificar|comprueba|comprobar|entra a|visita|checa|revisa|comprueba|confirma|valida|existen|funcionan|están?(\s+activ|\s+viv|\s+roto|\s+muerto|\s+disponible)|links? (rotos?|muertos?|inválidos?|que no existen?|que fallen?)|urls? (rotas?|muertas?|inválidas?)|404|dead links?)\b/i;

const CORRECT_CITATIONS_RE = /\b(corrige|corregir|ajusta|ajustar|normaliza|normalizar|revisa|revisar|arregla|arreglar|pon|poner)\b.{0,50}\b(citas?|citaciones?|citas intratextuales|citas en el texto|in-text citations?)\b|\b(citas?|citaciones?)\b.{0,50}\b(apa\s*7|apa7|seg[uú]n las referencias|teniendo en cuenta las referencias)\b/i;
const AUDIT_CITATIONS_RE = /\b(verifica|verificar|revisa|revisar|detecta|detectar|identifica|identificar|encuentra|encontrar|audita|auditar|busca|buscar|comprueba|comprobar)\b.{0,70}\b(citas?|citaciones?|citas intratextuales|citas en el texto)\b.{0,70}\b(sin referencia|sin referencias|no respaldadas|no respaldados|faltantes|faltan|inconsistentes|huérfanas|huerfanas|que no estén en las referencias|que no aparezcan en las referencias)\b|\b(citas?|citaciones?)\b.{0,70}\b(sin referencia|sin referencias|no respaldadas|no respaldados|faltantes|huérfanas|huerfanas)\b/i;
const CORRECT_REFERENCES_RE = /\b(corrige|corregir|ajusta|ajustar|normaliza|normalizar|revisa|revisar|arregla|arreglar|formatea|formatear|depura|depurar)\b.{0,60}\b(referencias|bibliograf[íi]a|fuentes bibliogr[aá]ficas|lista de referencias)\b|\b(referencias|bibliograf[íi]a)\b.{0,60}\b(apa\s*7|apa7|formato|formatear|corregir|normalizar)\b/i;
const WORD_CITATION_ISSUE_RE = /\b(word)\b.{0,80}\b(no\s+me\s+la\s+detecta|no\s+detecta|no\s+reconoce|no\s+la\s+reconoce|no\s+me\s+la\s+reconoce|detectar|reconocer)\b|\b(cita|citaci[oó]n|laudon|traver)\b.{0,80}\b(word)\b.{0,80}\b(no\s+detecta|no\s+reconoce)\b/i;

function needsLinkVerification(message: string): boolean {
    return VERIFY_LINKS_RE.test(message);
}

function needsCitationCorrection(message: string): boolean {
    return CORRECT_CITATIONS_RE.test(message);
}

function needsCitationAudit(message: string): boolean {
    return AUDIT_CITATIONS_RE.test(message);
}

function needsReferenceCorrection(message: string): boolean {
    if (isDeletingReferences(message)) return false;
    return CORRECT_REFERENCES_RE.test(message);
}

const ADD_LINKS_TO_REFS_RE = /\b(agrega(r)?|a[ñn]ade|a[ñn]adir|incluye|incluir|inserta(r)?|pon(er)?|coloca(r)?)\b.{0,80}\b(enlaces?|links?|url[s]?|doi[s]?|hipervínculo[s]?|vínculo[s]?)\b.{0,80}\b(referencias?|bibliograf[íi]a|fuentes?)\b|\b(referencias?|bibliograf[íi]a|fuentes?)\b.{0,80}\b(con\s+)?(sus\s+)?(enlaces?|links?|url[s]?|doi[s]?)\b/i;

function needsReferenceUrlUpdate(message: string): boolean {
    if (isDeletingReferences(message)) return false;
    return ADD_LINKS_TO_REFS_RE.test(message);
}

function needsWordCitationCompatibilityFix(message: string): boolean {
    return WORD_CITATION_ISSUE_RE.test(message);
}

/** Extrae todas las URLs http(s) de un array de bloques Reference */
function extractRefUrls(blocks: any[]): string[] {
    if (!Array.isArray(blocks)) return [];
    const urlRe = /https?:\/\/[^\s,;)\]]+/g;
    const urls = new Set<string>();
    for (const b of blocks) {
        if (b.type === 'Reference' && b.text) {
            const matches = String(b.text).matchAll(urlRe);
            for (const m of matches) urls.add(m[0].replace(/[.,;)\]]+$/, ''));
        }
    }
    return [...urls];
}

function normalizeTextForMatching(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function countWords(text: string): number {
    const trimmed = text.trim();
    if (!trimmed) return 0;
    return trimmed.split(/\s+/).filter(Boolean).length;
}

function countWordsInBlocks(blocks: any[] | null | undefined): number {
    if (!Array.isArray(blocks) || blocks.length === 0) return 0;
    return blocks.reduce((sum, block) => {
        const text = typeof block?.text === 'string' ? block.text : '';
        return sum + countWords(text);
    }, 0);
}

function isLikelyFollowUpMessage(message: string): boolean {
    const trimmed = message.trim();
    if (!trimmed) return false;
    if (trimmed.length <= 40) return true;
    return /\b(eso|esa|ese|esto|lo|la|le|ahi|all[ií]|aqu[ií]|quedo|qued[oó]|repetid[oa]|corrige|arregla|ajusta|ese nombre|la profe|portada)\b/i.test(trimmed);
}

function buildEffectiveMessage(message: string, history: { role: string; content: string }[]): string {
    const trimmed = message.trim();
    if (!isLikelyFollowUpMessage(trimmed) || history.length === 0) {
        return trimmed;
    }

    const lastUser = [...history].reverse().find(item => item.role === 'user' && item.content.trim());
    const lastAssistant = [...history].reverse().find(item => item.role !== 'user' && item.content.trim());
    const contextParts = [trimmed];

    if (lastUser?.content && normalizeTextForMatching(lastUser.content) !== normalizeTextForMatching(trimmed)) {
        contextParts.push(`Contexto del pedido anterior: ${lastUser.content.trim()}`);
    }

    if (lastAssistant?.content) {
        contextParts.push(`Respuesta anterior de la IA: ${lastAssistant.content.trim()}`);
    }

    return contextParts.join('\n');
}

function isReferenceLookupRequest(message: string): boolean {
    return /\b(doi|url|link|enlace|internet|web|fuente|referencia)\b/i.test(message)
        && /\b(busca|buscar|encuentra|encontrar|localiza|localizar|consulta|investiga|revisa|verifica|comprueba)\b/i.test(message);
}

function shouldLookupAllReferences(message: string): boolean {
    return /\b(todas?|cada una|cada referencia|toda la bibliograf[íi]a|todas las referencias)\b/i.test(message);
}

function selectRelevantReferenceBlocks(message: string, blocks: any[]): any[] {
    const referenceBlocks = Array.isArray(blocks) ? blocks.filter(block => block?.type === 'Reference') : [];
    if (referenceBlocks.length <= 1) return referenceBlocks;
    if (shouldLookupAllReferences(message)) return referenceBlocks;

    const needle = normalizeTextForMatching(message);
    const scored = referenceBlocks
        .map(block => {
            const haystack = normalizeTextForMatching(String(block.text ?? ''));
            const score = haystack
                .split(' ')
                .filter(token => token.length >= 4 && needle.includes(token))
                .length;
            return { block, score };
        })
        .sort((a, b) => b.score - a.score);

    if ((scored[0]?.score ?? 0) <= 0) return referenceBlocks.slice(0, 1);
    return scored.filter(item => item.score > 0).slice(0, 2).map(item => item.block);
}

async function buildPublicReferenceLookupContext(message: string, blocks: any[]): Promise<string> {
    const references = selectRelevantReferenceBlocks(message, blocks);
    if (references.length === 0) return '';

    const lookupResults = await Promise.all(references.map(async referenceBlock => {
        const query = String(referenceBlock.text ?? '').trim();
        if (!query) return null;
        try {
            const match = await searchCrossRefByBibliographicQuery(query);
            if (!match) return null;
            const apa = match.raw ? buildApaFromCrossRef(match.raw) : '';
            return [
                `Referencia consultada: ${query}`,
                `Coincidencia encontrada: ${match.title}`,
                `Autores: ${match.authors}`,
                `Año: ${match.year}`,
                `Fuente: ${match.source || 'N/A'}`,
                `DOI: ${match.doi ?? 'N/A'}`,
                `URL verificada: ${match.url ?? 'N/A'}`,
                apa ? `Referencia APA sugerida: ${apa}` : '',
            ].filter(Boolean).join('\n');
        } catch (error) {
            console.warn('public reference lookup failed:', error);
            return null;
        }
    }));

    const entries = lookupResults.filter((entry): entry is string => Boolean(entry));
    if (entries.length === 0) return '';

    return `\n\nRESULTADOS DE VERIFICACIÓN BIBLIOGRÁFICA PÚBLICA (Crossref):\n${entries.join('\n\n')}\n\nREGLA CRÍTICA: Usa estos DOI o URLs solo si aparecen explícitamente arriba. Si no hay DOI o URL verificada, no la inventes.`;
}

async function buildReferenceLookupContext(message: string, blocks: any[], apiKey?: string): Promise<string> {
    if (!Array.isArray(blocks) || blocks.length === 0) return '';

    const references = selectRelevantReferenceBlocks(message, blocks);
    if (references.length === 0) return '';

    if (apiKey?.trim()) {
        const referenceQueries = references
            .map(referenceBlock => String(referenceBlock.text ?? '').trim())
            .filter(Boolean)
            .slice(0, shouldLookupAllReferences(message) ? 8 : 3);

        const contexts = await Promise.all(referenceQueries.map(async query => {
            try {
                const { result, mode } = await performWebSearch(query, apiKey);
                return buildWebSearchContext(result, mode);
            } catch (error) {
                const message = String((error as any)?.message ?? error ?? 'error');
                console.warn(`reference web lookup failed: ${message}`);
                return '';
            }
        }));

        const joined = contexts.filter(Boolean).join('\n\n');
        if (joined) return joined;
    }

    return buildPublicReferenceLookupContext(message, blocks);
}

// ── Edit scope: sección específica vs documento completo ──────────────────────

/** Extrae el número de ítems a conservar del mensaje del usuario, si está presente. */
function extractKeepCount(msg: string): number | null {
    const wordMap: Record<string, number> = {
        'una': 1, 'uno': 1, 'dos': 2, 'tres': 3, 'cuatro': 4, 'cinco': 5,
        'seis': 6, 'siete': 7, 'ocho': 8, 'nueve': 9, 'diez': 10,
    };
    const m = msg.match(
        /\b(?:solo?|únicamente|conserva[r]?|deja[r]?|mantén|manten|keep|dejar)\s+(?:solo?\s+)?(\d+|una?|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b/i,
    );
    if (!m) return null;
    const raw = m[1].toLowerCase();
    return wordMap[raw] ?? (parseInt(raw, 10) || null);
}

function clampPageCount(value: number): number {
    return Math.min(50, Math.max(1, Math.round(value)));
}

export function buildLongFormToolContext(params: {
    pages: number;
    message: string;
    docTitle?: string;
    topic?: string;
}): string {
    const pages = clampPageCount(params.pages);
    const wordsPerPage = 450;
    const targetWords = pages * wordsPerPage;
    const topic = (params.topic ?? params.docTitle ?? params.message)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 220);

    return [
        `MODO REDACCIÓN EXTENSA ACTIVADO: ${pages} página(s) solicitadas.`,
        `Objetivo de extensión: ~${targetWords} palabras (referencia: ${wordsPerPage} palabras por página).`,
        `Tema objetivo: ${topic || 'Tema indicado por el usuario'}.`,
        'PLAN OBLIGATORIO DE SALIDA:',
        '- Redacta por secciones con subtítulos APA (Heading1/Heading2) para sostener la extensión.',
        '- Mantén continuidad argumental y evita relleno repetitivo.',
        '- Si el usuario pidió referencias, distribuye citas intratextuales y referencias finales coherentes con APA 7.',
        '- No recortes el contenido por brevedad: prioriza cumplir la extensión pedida.',
        '- Si estás editando documento, devuelve bloques válidos para insertar directamente.',
    ].join('\n');
}

type LongFormSubagentSection = {
    id: string;
    agentName: string;
    role: string;
    heading: string;
    targetWords: number;
    task: string;
};

type LongFormSubagentPlan = {
    enabled: boolean;
    pages: number;
    totalWords: number;
    rationale?: string;
    sections: LongFormSubagentSection[];
};

const DEFAULT_SUBAGENT_SECTION_TIMEOUT_MS = 90_000;
const DEFAULT_SUBAGENT_SECTION_MAX_RETRIES = 2;
const DEFAULT_SUBAGENT_MAX_CONCURRENCY = 2;

function parsePositiveIntEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
    return Math.floor(numeric);
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            const timeoutError = new Error(`Timeout while executing ${label} (${timeoutMs}ms).`);
            (timeoutError as any).status = 408;
            reject(timeoutError);
        }, timeoutMs);

        promise
            .then(value => {
                clearTimeout(timer);
                resolve(value);
            })
            .catch(error => {
                clearTimeout(timer);
                reject(error);
            });
    });
}

export function isRetryableSubagentError(error: unknown): boolean {
    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '').toLowerCase();
    if (status === 408 || status === 429 || status === 503) return true;
    return /timeout|aborted|rate.?limit|resource_exhausted|temporar|unavailable|network|econnreset|etimedout/i.test(message);
}

export function rotateFallbackModels(models: GeminiRestModelId[], attemptIndex: number): GeminiRestModelId[] {
    if (models.length <= 1 || attemptIndex <= 0) return models;
    const offset = attemptIndex % models.length;
    return [...models.slice(offset), ...models.slice(0, offset)];
}

function toPlainObject(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
    const trimmed = raw.trim();
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start === -1 || end === -1 || end < start) return null;
    try {
        const parsed = JSON.parse(jsonrepair(trimmed.slice(start, end + 1)));
        return toPlainObject(parsed);
    } catch {
        return null;
    }
}

export function normalizeLongFormSubagentPlan(raw: unknown): LongFormSubagentPlan | null {
    const root = toPlainObject(raw);
    if (!root) return null;

    const enabled = Boolean(root.enabled);
    if (!enabled) return null;

    const pagesRaw = Number(root.pages);
    if (!Number.isFinite(pagesRaw) || pagesRaw <= 0) return null;
    const pages = clampPageCount(pagesRaw);
    const totalWords = clampPageCount(pages) * 450;

    const sectionsRaw = Array.isArray(root.subagents) ? root.subagents : [];
    const sections: LongFormSubagentSection[] = sectionsRaw
        .map((item, index) => {
            const node = toPlainObject(item);
            if (!node) return null;
            const id = String(node.id ?? `subagent_${index + 1}`).trim() || `subagent_${index + 1}`;
            const agentName = String(node.agentName ?? node.name ?? `Agente ${index + 1}`).trim() || `Agente ${index + 1}`;
            const role = String(node.role ?? 'writer').trim() || 'writer';
            const heading = String(node.heading ?? node.section ?? `Sección ${index + 1}`).trim() || `Sección ${index + 1}`;
            const task = String(node.task ?? node.objective ?? '').trim();
            const targetWordsRaw = Number(node.targetWords);
            const targetWords = Number.isFinite(targetWordsRaw) && targetWordsRaw > 80
                ? Math.round(targetWordsRaw)
                : Math.round(totalWords / Math.max(1, sectionsRaw.length));

            if (!task) return null;
            return { id, agentName, role, heading, task, targetWords };
        })
        .filter((item): item is LongFormSubagentSection => Boolean(item));

    if (sections.length === 0) return null;

    // Ajustar objetivo total a la suma de subtareas generadas por la IA.
    const normalizedTotalWords = sections.reduce((sum, section) => sum + section.targetWords, 0);

    return {
        enabled: true,
        pages,
        totalWords: normalizedTotalWords,
        rationale: typeof root.rationale === 'string' ? root.rationale.trim() : undefined,
        sections,
    };
}

async function inferLongFormSubagentPlanWithAi(params: {
    userMessage: string;
    docTitle?: string;
    provider: string | undefined;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    fallbackModels: GeminiRestModelId[];
    cliFallbackToApiEnabled: boolean;
}): Promise<LongFormSubagentPlan | null> {
    const prompt = [
        'Eres un planner de subagentes para redacción académica.',
        `Mensaje del usuario: ${params.userMessage}`,
        `Título/contexto del documento: ${params.docTitle || 'N/A'}`,
        'Tu tarea:',
        '1) Detectar si el usuario pidió explícitamente escribir una cantidad de páginas/cuartillas/pages.',
        '2) Si NO lo pidió, responde JSON con enabled=false.',
        '3) Si SÍ lo pidió, responde JSON con enabled=true, pages (número), rationale y subagents.',
        '4) En subagents, crea agentes con: id, agentName, role, heading, task, targetWords.',
        'Reglas:',
        '- No inventes fuentes ni datos verificables.',
        '- targetWords debe sumar una extensión coherente con pages.',
        '- Responde SOLO JSON sin markdown.',
        'Formato JSON:',
        '{"enabled":true|false,"pages":5,"rationale":"...","subagents":[{"id":"...","agentName":"...","role":"writer","heading":"...","task":"...","targetWords":500}]}'
    ].join('\n');

    const systemPrompt = 'Devuelve exclusivamente JSON válido para orquestación de subagentes.';

    try {
        const raw = await generateWithProvider({
            provider: params.provider,
            prompt,
            systemPrompt,
            apiKey: params.apiKey,
            githubToken: params.githubToken,
            copilotModel: params.copilotModel,
            fallbackModels: params.fallbackModels,
            cliFallbackToApiEnabled: params.cliFallbackToApiEnabled,
        });

        const parsed = parseJsonObject(raw);
        return normalizeLongFormSubagentPlan(parsed);
    } catch (error) {
        console.warn('inferLongFormSubagentPlanWithAi failed:', error);
        return null;
    }
}

async function collectGeneratedText(stream: AsyncGenerator<string>): Promise<string> {
    let output = '';
    for await (const chunk of stream) {
        output += chunk;
    }
    return output.trim();
}

async function generateWithProvider(params: {
    provider: string | undefined;
    prompt: string;
    systemPrompt: string;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    fallbackModels: GeminiRestModelId[];
    cliFallbackToApiEnabled: boolean;
}): Promise<string> {
    const {
        provider,
        prompt,
        systemPrompt,
        apiKey,
        githubToken,
        copilotModel,
        fallbackModels,
        cliFallbackToApiEnabled,
    } = params;

    if (provider === 'gemini-cli') {
        return collectGeneratedText(streamGeminiCli(prompt, systemPrompt, fallbackModels, apiKey, cliFallbackToApiEnabled));
    }
    if (provider === 'github-copilot') {
        return collectGeneratedText(streamGitHubCopilot(prompt, systemPrompt, githubToken, copilotModel));
    }
    return collectGeneratedText(streamGemini(prompt, systemPrompt, apiKey, fallbackModels));
}

export async function runLongFormSubagents(params: {
    plan: LongFormSubagentPlan;
    userMessage: string;
    docTitle?: string;
    provider: string | undefined;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    fallbackModels: GeminiRestModelId[];
    cliFallbackToApiEnabled: boolean;
    send: (data: object) => Promise<void>;
}): Promise<{ draft: string; plan: LongFormSubagentPlan; runId: string; failedSections: number }> {
    const plan = params.plan;
    const topic = (params.docTitle || params.userMessage).trim();
    const systemPrompt = 'Eres un redactor académico experto en APA 7. Escribe texto formal, coherente y sin relleno.';
    const chunks: string[] = new Array(plan.sections.length).fill('');
    const timeoutMs = parsePositiveIntEnv('SUBAGENT_SECTION_TIMEOUT_MS', DEFAULT_SUBAGENT_SECTION_TIMEOUT_MS);
    const maxRetries = parsePositiveIntEnv('SUBAGENT_SECTION_MAX_RETRIES', DEFAULT_SUBAGENT_SECTION_MAX_RETRIES);
    const maxConcurrency = Math.max(
        1,
        Math.min(
            plan.sections.length,
            parsePositiveIntEnv('SUBAGENT_MAX_CONCURRENCY', DEFAULT_SUBAGENT_MAX_CONCURRENCY),
        ),
    );

    const runtimeRecord = createLongFormRun({
        pages: plan.pages,
        totalWords: plan.totalWords,
        userMessage: params.userMessage,
        docTitle: params.docTitle,
        sections: plan.sections.map(section => ({
            id: section.id,
            heading: section.heading,
            role: section.role,
            targetWords: section.targetWords,
        })),
    });
    let failedSections = 0;

    await params.send({
        thought: `Subagente planner: plan de ${plan.pages} páginas (~${plan.totalWords} palabras) listo. RunID: ${runtimeRecord.runId}`,
    });

    let cursor = 0;
    const runNextSection = async (): Promise<void> => {
        const currentIndex = cursor;
        cursor += 1;
        if (currentIndex >= plan.sections.length) return;

        const section = plan.sections[currentIndex];
        const sectionPrompt = [
            `TAREA DE SUBAGENTE ${section.agentName} (${section.role})`,
            `Tema: ${topic}`,
            `Pedido del usuario: ${params.userMessage}`,
            `Sección: ${section.heading}`,
            `Objetivo de la sección: ${section.task}`,
            `Extensión objetivo: ${section.targetWords} palabras (aprox).`,
            'Requisitos:',
            '- Redacta en español académico.',
            '- No inventes fuentes ni datos verificables no confirmados.',
            '- Incluye subtítulos internos solo si aportan claridad.',
            '- Devuelve texto plano, sin JSON ni markdown fences.',
        ].join('\n');

        let completed = false;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            const attemptStart = Date.now();
            const fallbackModels = rotateFallbackModels(params.fallbackModels, attempt - 1);
            markLongFormSectionStarted({
                runId: runtimeRecord.runId,
                sectionId: section.id,
                attempt,
                modelHint: fallbackModels[0],
            });

            await params.send({
                thought: `Subagente writer (${section.heading}): intento ${attempt}/${maxRetries}, objetivo ~${section.targetWords} palabras.`,
            });

            try {
                const sectionText = await withTimeout(
                    generateWithProvider({
                        provider: params.provider,
                        prompt: sectionPrompt,
                        systemPrompt,
                        apiKey: params.apiKey,
                        githubToken: params.githubToken,
                        copilotModel: params.copilotModel,
                        fallbackModels,
                        cliFallbackToApiEnabled: params.cliFallbackToApiEnabled,
                    }),
                    timeoutMs,
                    `subagente ${section.agentName}`,
                );

                chunks[currentIndex] = `## ${section.heading}\n${sectionText}`;
                markLongFormSectionCompleted({
                    runId: runtimeRecord.runId,
                    sectionId: section.id,
                    attempt,
                    durationMs: Date.now() - attemptStart,
                });
                completed = true;
                break;
            } catch (error) {
                const message = String((error as any)?.message ?? 'Error desconocido al ejecutar subagente.');
                const retryable = isRetryableSubagentError(error);
                const terminal = attempt >= maxRetries || !retryable;

                markLongFormSectionFailed({
                    runId: runtimeRecord.runId,
                    sectionId: section.id,
                    attempt,
                    error: message,
                    terminal,
                });

                await params.send({
                    thought: terminal
                        ? `Subagente writer (${section.heading}) falló de forma definitiva: ${message}`
                        : `Subagente writer (${section.heading}) falló (reintento automático): ${message}`,
                });

                if (terminal) {
                    failedSections += 1;
                    chunks[currentIndex] = [
                        `## ${section.heading}`,
                        '[Sección incompleta por error de generación automática. Conserva estructura y continúa el documento.]',
                    ].join('\n');
                }
            }
        }

        if (!completed && !chunks[currentIndex]) {
            failedSections += 1;
            chunks[currentIndex] = [
                `## ${section.heading}`,
                '[Sección incompleta por error de generación automática. Conserva estructura y continúa el documento.]',
            ].join('\n');
        }

        await runNextSection();
    };

    await Promise.all(Array.from({ length: maxConcurrency }, () => runNextSection()));
    finalizeLongFormRun({ runId: runtimeRecord.runId, failed: failedSections > 0 });

    return {
        draft: chunks.filter(Boolean).join('\n\n').trim(),
        plan,
        runId: runtimeRecord.runId,
        failedSections,
    };
}

type EditScope = 'full' | 'references' | 'abstract' | 'introduction' | 'conclusion';

/** Detecta si el mensaje apunta a una sección específica del documento (sin llamada extra al LLM). */
function classifyEditScope(message: string): EditScope {
    const m = message.toLowerCase();
    if (/\b(referencia[s]?|bibliograf[íi]a|bibliograph[yi]|fuentes?\s+bibliográficas?|reference[s]?)\b/.test(m)) return 'references';
    // "abstract" como sección — excluye "un abstract" o "crea abstract" (serían sección nueva = full scope)
    if (/\b(abstract)\b/.test(m) && !/\b(crea(r)?|agrega(r)?|añade|añadir|genera(r)?|incluye|incluir)\s+(un\s+)?abstract\b/.test(m)) return 'abstract';
    if (/\bintroducci[oó]n\b/.test(m)) return 'introduction';
    if (/\bconclusio?n(es)?\b/.test(m)) return 'conclusion';
    return 'full';
}

interface SectionInfo { section: any[]; start: number; end: number; }

export function buildDocumentPromptContext(params: {
    hasDocument: boolean;
    sectionInfo: SectionInfo | null;
    editScope: EditScope;
    blocksJson: string | null;
}): string {
    const { hasDocument, sectionInfo, editScope, blocksJson } = params;
    if (hasDocument) {
        return sectionInfo
            ? `SECCIÓN A MODIFICAR — "${editScope}" (el resto del documento se reconstruye automáticamente en el servidor; devuelve SOLO los bloques de esta sección):\n${blocksJson}`
            : `DOCUMENTO COMPLETO (JSON compacto):\n${blocksJson}`;
    }

    return 'No hay documento cargado aún. Si el usuario hace una consulta general, factual, de actualidad o pide una búsqueda en internet, respóndela normalmente con blocks=null. Solo genera bloques si el usuario pide crear o editar un documento desde cero.';
}

// La lógica de carga de skills se ha movido a @/lib/skills.ts.
// buildTaskInstructions ahora usa findSkill de esa librería.

export type AgentRole = 'researcher' | 'writer' | 'formatter' | string | null | undefined;

export function buildTaskInstructions(
    agentRoleOrSectionInfo: AgentRole | SectionInfo | null,
    sectionInfoOrEditScope: SectionInfo | EditScope | null,
    maybeEditScope?: EditScope,
): string {
    const usesLegacySignature = typeof sectionInfoOrEditScope === 'string' && maybeEditScope === undefined;
    const agentRole: AgentRole = usesLegacySignature ? 'general' : (agentRoleOrSectionInfo as AgentRole);
    const sectionInfo: SectionInfo | null = usesLegacySignature
        ? (agentRoleOrSectionInfo as SectionInfo | null)
        : (sectionInfoOrEditScope as SectionInfo | null);
    const editScope: EditScope = usesLegacySignature
        ? sectionInfoOrEditScope as EditScope
        : (maybeEditScope ?? 'full');

    let roleDescription = '';
    const safeAgentRole = typeof agentRole === 'string' ? agentRole.trim() : '';
    const normalizedAgentRole = safeAgentRole || 'general';

    // Buscar skill que coincida exactamente con el nombre o con el campo 'role'
    const skill = safeAgentRole ? findSkill(safeAgentRole) : undefined;

    if (skill) {
        roleDescription = `PERFIL DE AGENTE: ${skill.metadata.name}\n${skill.body}`;
    } else {
        // Fallback genérico si no se encuentra la skill
        roleDescription = `PERFIL DE AGENTE: ${normalizedAgentRole.toUpperCase()}\nEres un asistente experto en edición académica de alta precisión.`;
    }

    return `${roleDescription}

TAREAS PRINCIPALES:
1. Clasifica el mensaje en uno de cuatro tipos:

   A) CONSULTA SOBRE EL DOCUMENTO: el usuario quiere información, análisis o un resumen del contenido actual, pero NO pide modificarlo.
      Ejemplos: "resumen del documento", "¿de qué trata?", "¿cuántas secciones tiene?".
      → Responde en el chat con la respuesta. Devuelve "blocks": null (no toques el documento).

   B) ACCIÓN EDITORIAL: el usuario quiere modificar, agregar o eliminar contenido del documento.
      Ejemplos: "agrega un resumen", "añade abstract", "crea una introducción", "mejora el tono", "corrige la norma APA".
      ${sectionInfo
            ? `→ El servidor ya aisló la sección "${editScope}" (mostrada arriba). Ejecuta la modificación y devuelve SOLO los bloques de esa sección en el array "blocks". NO copies bloques de otras secciones.`
            : '→ Ejecuta la modificación. Devuelve el DOCUMENTO COMPLETO en "blocks": todos los bloques originales más los cambios. No omitas ningún bloque.'}

   C) CONSULTA GENERAL O BÚSQUEDA WEB: el usuario pide información factual, de actualidad o de internet sin editar el documento.
      Ejemplos: "busca en internet", "¿qué dice APA 7?", "dame fuentes reales".
      → Responde directamente la consulta. Devuelve "blocks": null.
        → NO digas que falta un documento.
        → NO digas que "no dispones de información actualizada" si tienes contexto factual o de búsqueda.
        → Si el usuario pide fuentes o referencias, Solo incluye listas de referencias cuando aporte valor real a la respuesta.

   D) AMBIGUO / FUERA DE CONTEXTO: saludos, confirmaciones sueltas.
      → Pregunta qué quiere hacer. Devuelve "blocks": null.

2. Mantén estrictamente las normas APA 7 para bloques (HeadingX, Paragraph, Reference).
3. NUNCA menciones herramientas internas o tu proceso de pensamiento en la respuesta en lenguaje natural. No uses frases como "Mi herramienta web..." o "Como agente investigador...".
4. NUNCA inventes URLs. Usa exclusivamente las que provengan de tu contexto de búsqueda web. Si no tienes URL, omítela en la referencia.`;
}

/**
 * Extrae el rango de bloques de la sección detectada.
 * Returns null si la sección no existe en el documento (fallback a full).
 */
function extractSection(scope: EditScope, blocks: any[]): SectionInfo | null {
    if (scope === 'full' || !blocks.length) return null;

    if (scope === 'references') {
        // Empieza en el primer bloque Reference o en el heading "Referencias / References"
        const start = blocks.findIndex(b =>
            b.type === 'Reference' ||
            (['Heading1', 'Heading2'].includes(b.type) && /referencias|references/i.test(b.text ?? ''))
        );
        if (start === -1) return null;
        return { section: blocks.slice(start), start, end: blocks.length - 1 };
    }

    const headingRe: Record<string, RegExp> = {
        abstract: /\b(abstract|resumen)\b/i,
        introduction: /\bintroducci[oó]n\b/i,
        conclusion: /\bconclusio?n(es)?\b/i,
    };
    const re = headingRe[scope];
    if (!re) return null;

    const headingIdx = blocks.findIndex(b =>
        ['Heading1', 'Heading2', 'Heading3'].includes(b.type) && re.test(b.text ?? '')
    );
    if (headingIdx === -1) return null;

    // El siguiente heading del mismo nivel o superior marca el fin de la sección
    const headingLevel = parseInt((blocks[headingIdx].type as string).replace('Heading', ''), 10);
    let end = blocks.length - 1;
    for (let i = headingIdx + 1; i < blocks.length; i++) {
        const hMatch = (blocks[i].type as string).match(/^Heading(\d)$/);
        if (hMatch && parseInt(hMatch[1], 10) <= headingLevel) { end = i - 1; break; }
    }
    return { section: blocks.slice(headingIdx, end + 1), start: headingIdx, end };
}

// ── Herramientas AI (function calling) ────────────────────────────────────────

interface ToolCall {
    name: string;
    args: Record<string, unknown>;
}

type ToolPlannerProvider = 'gemini-api' | 'gemini-cli' | string | undefined;

type ToolName = string;

type ToolDeclaration = {
    name: string;
    description: string;
    parameters: {
        type: 'object';
        properties: Record<string, unknown>;
        required?: string[];
    };
};

/** Carga las declaraciones de herramientas base desde config/tools.json */
function loadBaseTools(): ToolDeclaration[] {
    const toolsPath = path.join(process.cwd(), 'src', 'config', 'tools.json');
    if (!fs.existsSync(toolsPath)) return [];
    try {
        const content = fs.readFileSync(toolsPath, 'utf8');
        return JSON.parse(content);
    } catch (e) {
        console.error('Error al cargar base tools:', e);
        return [];
    }
}

function getAvailableToolDeclarations(options: { provider?: ToolPlannerProvider; apiKey?: string }): ToolDeclaration[] {
    const hasRestApiKey = Boolean(options.apiKey?.trim());
    const canUsePublicReferenceSearch = options.provider === 'github-copilot';

    const baseTools = loadBaseTools().filter(tool => {
        if (tool.name === 'web_search' && !hasRestApiKey && !canUsePublicReferenceSearch) {
            return false;
        }
        return true;
    });

    // Inyectar Skills dinámicas como herramientas virtuales (Progressive Disclosure)
    const skills = loadSkills();
    const skillTools: ToolDeclaration[] = skills.map(skill => ({
        name: `skill_${skill.metadata.name}`,
        description: skill.metadata.description,
        parameters: {
            type: 'object',
            properties: {}
        }
    }));

    return [...baseTools, ...skillTools];
}


/**
 * Llama a Gemini (planificación, sin streaming) para decidir qué herramientas
 * son necesarias dado el mensaje del usuario y el contexto del documento.
 * Falla de forma segura devolviendo [] si la llamada no tiene éxito.
 */
function buildPlanningPrompt(message: string, docTitle: string, toolContext: string = ''): string {
    const context = docTitle ? `Documento actual: "${docTitle}"\n\n` : '';
    const tc = toolContext ? `\n\nRESULTADOS DE HERRAMIENTAS/SKILLS PREVIAS (Úsalos para decidir si necesitas más o si ya tienes la respuesta):\n${toolContext}\n\n` : '';
    return (
        `${context}Mensaje del usuario: "${message}"\n\n${tc}` +
        `¿Necesitas alguna herramienta o habilidad especializada (Skill) para responder correctamente? ` +
        `Si ves una herramienta que empieza por 'skill_', úsala si el usuario pide tareas descritas en su nombre o si crees que sus reglas especializadas ayudarán a la tarea. ` +
        `Si el usuario solo pide editar texto genérico, no llames ninguna herramienta.`
    );
}

function normalizePlannedCalls(plannedCalls: ToolCall[] | null | undefined): ToolCall[] | null {
    if (!plannedCalls || plannedCalls.length === 0) return null;
    return plannedCalls;
}

async function planToolCallsWithRest(
    message: string,
    docTitle: string,
    apiKey: string,
    availableTools: ToolDeclaration[],
    primaryModel?: string,
    toolContext: string = '',
): Promise<ToolCall[] | null> {
    const modelId = primaryModel || 'gemini-2.5-flash-lite';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${apiKey}`;
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext);

    try {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: planningPrompt }] }],
                tools: [{ functionDeclarations: availableTools }],
                toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
                generationConfig: { temperature: 0.0, maxOutputTokens: 256 },
            }),
            signal: AbortSignal.timeout(20_000),
        });

        if (!res.ok) {
            console.warn(`planToolCalls: HTTP ${res.status}`);
            return null;
        }

        const json = await res.json();
        const parts: any[] = json.candidates?.[0]?.content?.parts ?? [];
        return parts
            .filter((p: any) => p.functionCall)
            .map((p: any) => ({
                name: p.functionCall.name as string,
                args: (p.functionCall.args ?? {}) as Record<string, unknown>,
            }));
    } catch (e) {
        console.warn('planToolCallsWithRest failed, skipping planner:', e);
        return null;
    }
}

async function planToolCallsWithCli(
    message: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    apiKey?: string,
    cliFallbackToApiEnabled = false,
    toolContext: string = '',
): Promise<ToolCall[] | null> {
    const cliModels = buildGeminiCliOptions(fallbackModels);
    const client = new GeminiCliClient({
        apiModelId: cliModels.apiModelId,
        fallbackModelIds: cliModels.fallbackModelIds,
        temperature: 0,
        maxOutputTokens: 256,
        enableGoogleSearch: false,
    });
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext);

    try {
        const toolCalls: ToolCall[] = [];
        for await (const chunk of client.createMessage(
            'Eres un planificador de herramientas. Si no necesitas herramientas, responde sin function calls.',
            [{ role: 'user', content: planningPrompt }],
            availableTools.map(tool => ({
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
            })),
        )) {
            if (chunk.type !== 'tool_calls') continue;

            const functionCall = chunk.tool_call?.function;
            if (!functionCall?.name) continue;

            let args: Record<string, unknown> = {};
            const rawArgs = functionCall.arguments;
            if (typeof rawArgs === 'string' && rawArgs.trim()) {
                try {
                    args = JSON.parse(rawArgs) as Record<string, unknown>;
                } catch {
                    args = {};
                }
            }

            toolCalls.push({
                name: String(functionCall.name),
                args,
            });
        }

        return toolCalls;
    } catch (e) {
        if (canFallbackFromCliToApi(e, cliFallbackToApiEnabled, apiKey) && apiKey) {
            console.warn('planToolCallsWithCli failed. Falling back to Gemini API planner.');
            return planToolCallsWithRest(message, docTitle, apiKey, availableTools, fallbackModels[0], toolContext);
        }
        console.warn('planToolCallsWithCli failed, skipping planner:', e);
        return null;
    }
}

async function planToolCallsWithCopilot(
    message: string,
    docTitle: string,
    githubToken: string,
    availableTools: ToolDeclaration[],
    copilotModel?: string,
    toolContext: string = '',
): Promise<ToolCall[] | null> {
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext);

    try {
        const payload = await createCopilotChatCompletion({
            githubToken,
            model: copilotModel,
            messages: [
                {
                    role: 'system',
                    content: 'Eres un planificador de herramientas. Si no necesitas herramientas, responde sin tool calls.',
                },
                { role: 'user', content: planningPrompt },
            ],
            tools: availableTools.map(tool => ({
                type: 'function',
                function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                },
            })),
            toolChoice: 'auto',
            temperature: 0,
            maxTokens: 256,
            signal: AbortSignal.timeout(20_000),
        });

        return extractCopilotToolCalls(payload);
    } catch (e) {
        console.warn('planToolCallsWithCopilot failed, skipping planner:', e);
        return null;
    }
}

export async function planToolCalls(
    message: string,
    docTitle: string,
    options: {
        provider?: ToolPlannerProvider;
        apiKey?: string;
        githubToken?: string;
        copilotModel?: string;
        fallbackModels?: GeminiRestModelId[];
        cliFallbackToApiEnabled?: boolean;
    },
    toolContext: string = '',
): Promise<ToolCall[] | null> {
    const availableTools = getAvailableToolDeclarations(options);
    const availableToolNamesSet = new Set<string>(availableTools.map(tool => tool.name));

    if (options.provider === 'github-copilot' && options.githubToken?.trim()) {
        const plannedCalls = await planToolCallsWithCopilot(
            message,
            docTitle,
            options.githubToken,
            availableTools,
            options.copilotModel,
            toolContext,
        );
        return normalizePlannedCalls(plannedCalls?.filter(call => availableToolNamesSet.has(call.name)) ?? plannedCalls);
    }

    if (options.provider === 'gemini-cli') {
        const plannedCalls = await planToolCallsWithCli(
            message,
            docTitle,
            availableTools,
            normalizeGeminiRestFallbackModels(options.fallbackModels),
            options.apiKey,
            Boolean(options.cliFallbackToApiEnabled),
            toolContext,
        );
        return normalizePlannedCalls(plannedCalls?.filter(call => availableToolNamesSet.has(call.name)) ?? plannedCalls);
    }

    if (options.apiKey) {
        const fallbackModels = normalizeGeminiRestFallbackModels(options.fallbackModels);
        const plannedCalls = await planToolCallsWithRest(message, docTitle, options.apiKey, availableTools, fallbackModels[0], toolContext);
        return normalizePlannedCalls(plannedCalls?.filter(call => availableToolNamesSet.has(call.name)) ?? plannedCalls);
    }

    return null;
}

/** Ejecuta una herramienta y devuelve su resultado como string listo para inyectar en el prompt. */
async function executeTool(
    call: ToolCall,
    blocks: any[],
    apiKey: string | undefined,
    webSearchPrimaryModel: WebSearchModelId | undefined,
    send: (data: object) => Promise<void>,
): Promise<string> {
    if (call.name === 'web_search') {
        await send({ status: 'searching' });
        try {
            const query = String(call.args.query ?? '');
            const { result, mode } = await performWebSearch(buildSearchQueries(query, blocks), apiKey, webSearchPrimaryModel);
            await send({ status: 'thinking' });
            return buildWebSearchContext(result, mode);
        } catch (e) {
            await send({ status: 'thinking' });
            console.warn('web_search tool failed:', e);
            return 'La búsqueda web no pudo completarse. Responde con la información que tengas disponible.';
        }
    }

    if (call.name === 'verify_links') {
        await send({ status: 'verifying' });
        try {
            const urlsArg = Array.isArray(call.args.urls) ? (call.args.urls as string[]) : [];
            const urlsToCheck = urlsArg.length > 0 ? urlsArg : extractRefUrls(blocks);
            if (urlsToCheck.length === 0) {
                await send({ status: 'thinking' });
                return 'No se encontraron URLs en los bloques de Referencia del documento actual.';
            }
            const results = await verifyUrls(urlsToCheck);
            const lines = results.map(r =>
                r.alive
                    ? `✅ ${r.url} → HTTP ${r.status} (activa)`
                    : `❌ ${r.url} → ${r.error ?? `HTTP ${r.status}`} (inactiva)`,
            );
            await send({ status: 'thinking' });
            return [
                'VERIFICACIÓN REAL DE URLs (comprobadas mediante HTTP — resultados 100% reales, no inferidos):',
                lines.join('\n'),
                '\nACCIÓN REQUERIDA: Basándote EXCLUSIVAMENTE en estos resultados, elimina o corrige las referencias cuya URL esté marcada con ❌. Si la fuente sigue siendo válida pero la URL falló, mantén la referencia SIN URL.',
            ].join('\n');
        } catch (e) {
            await send({ status: 'thinking' });
            console.warn('verify_links tool failed:', e);
            return 'No se pudieron verificar los links en este momento.';
        }
    }

    if (call.name === 'resolve_doi') {
        try {
            const doi = String(call.args.doi ?? '');
            const resolved = await resolveDoi(doi);
            const apa = resolved.raw ? buildApaFromCrossRef(resolved.raw) : '';
            return [
                `METADATOS DOI ${doi}:`,
                `Título: ${resolved.title}`,
                `Autores: ${resolved.authors}`,
                `Año: ${resolved.year}`,
                `Fuente: ${resolved.source}`,
                `DOI: ${resolved.doi ?? 'N/A'}`,
                `URL: ${resolved.url ?? 'N/A'}`,
                apa ? `\nReferencia APA 7 generada:\n${apa}` : '',
            ].filter(Boolean).join('\n');
        } catch (e) {
            console.warn('resolve_doi tool failed:', e);
            return `No se pudieron obtener los metadatos del DOI ${call.args.doi}.`;
        }
    }

    if (call.name === 'plan_long_form_writing') {
        const requestedPages = typeof call.args.pages === 'number'
            ? call.args.pages
            : parseInt(String(call.args.pages ?? ''), 10);
        if (!Number.isFinite(requestedPages) || requestedPages <= 0) {
            return '';
        }

        const topic = typeof call.args.topic === 'string' ? call.args.topic : '';
        const context = buildLongFormToolContext({
            pages: requestedPages,
            message: topic || 'Redacción extensa solicitada por el usuario.',
            topic,
        });
        await send({ thought: `Planificando redacción extensa para ${Math.round(requestedPages)} página(s).` });
        return context;
    }

    if (call.name.startsWith('skill_')) {
        const skillName = call.name.replace('skill_', '');
        const skills = loadSkills();
        const skill = skills.find(s => s.metadata.name === skillName);
        if (skill) {
            await send({ status: 'thinking', thought: `Cargando instrucciones de la habilidad: ${skillName}` });
            return `CONOCIMIENTO/INSTRUCCIONES ADICIONALES PARA LA HABILIDAD "${skillName}":\n${skill.body}`;
        }
        return `Error: La habilidad "${skillName}" no está instalada.`;
    }

    console.warn(`executeTool: herramienta desconocida "${call.name}"`);
    return '';
}

// ── Handler principal ─────────────────────────────────────────────────────────

export async function POST(req: Request) {
    const {
        blocks,
        message,
        history,
        provider,
        apiKey: bodyApiKey,
        githubToken,
        copilotModel,
        fallbackModels: rawFallbackModels,
        webSearchPrimaryModel,
        cliFallbackToApiEnabled = false,
        streaming = true,
        chatImage,
    } = await req.json();

    if (!message) {
        return new Response(sse({ error: 'Message is required' }), {
            status: 400,
            headers: { 'Content-Type': 'text/event-stream' },
        });
    }

    const encoder = new TextEncoder();
    const stream = new TransformStream();
    const writer = stream.writable.getWriter();

    const send = async (data: object) => {
        await writer.write(encoder.encode(sse(data)));
    };

    // Ejecutar en background para poder devolver el stream inmediatamente
    (async () => {
        try {
            const recentHistory: { role: string; content: string }[] = Array.isArray(history) ? history.slice(-4) : [];
            const effectiveMessage = buildEffectiveMessage(String(message), recentHistory);
            const fallbackModels = normalizeGeminiRestFallbackModels(rawFallbackModels);
            const historyText = recentHistory.length > 0
                ? '\n\nCONVERSACIÓN RECIENTE:\n' + recentHistory.map(m => `${m.role === 'user' ? 'Usuario' : 'IA'}: ${m.content.slice(0, 300)}`).join('\n')
                : '';

            const hasDocument = Array.isArray(blocks) && blocks.length > 0;
            let blocksPayload = blocks;
            if (hasDocument && blocks.length > 60) {
                blocksPayload = [...blocks.slice(0, 40), ...blocks.slice(-10)];
            }

            // Scope detection: si el edit apunta a una sección específica, mandamos solo esa
            const editScope = hasDocument ? classifyEditScope(effectiveMessage) : 'full';
            const sectionInfo = (editScope !== 'full' && hasDocument) ? extractSection(editScope, blocks) : null;
            // focusedBlocks y blocksJson se calculan después del pre-filtrado semántico

            // Emitir estado inicial para mantener la conexión viva
            await send({ status: 'thinking' });

            if (needsWordCitationCompatibilityFix(effectiveMessage) && hasDocument) {
                await send({ status: 'reviewing_references' });
                const referenceFix = await runReferenceCorrectionWithAi({
                    blocks: blocks ?? [],
                    provider,
                    apiKey: bodyApiKey as string | undefined,
                    githubToken: githubToken as string | undefined,
                    copilotModel: copilotModel as string | undefined,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                    userMessage: `${effectiveMessage}. Corrige la sección final de referencias para que los metadatos queden compatibles con Word y APA 7.`,
                });

                await send({ status: 'reviewing_citations' });
                const citationFix = await runCitationCorrectionWithAi({
                    blocks: referenceFix.blocks,
                    provider,
                    apiKey: bodyApiKey as string | undefined,
                    githubToken: githubToken as string | undefined,
                    copilotModel: copilotModel as string | undefined,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                    userMessage: `${effectiveMessage}. Corrige la citación intratextual para que quede en APA 7 y sea compatible con el reconocimiento de citas de Word.`,
                });

                const explanation = [referenceFix.explanation, citationFix.explanation]
                    .filter(Boolean)
                    .join(' ')
                    .trim();

                await send({
                    blocks: citationFix.blocks,
                    explanation: explanation || 'Revisé referencias y citas para mejorar la compatibilidad con Word.',
                    referenceReview: referenceFix,
                    citationReview: citationFix,
                });
                return;
            }

            // ── Herramientas AI: agentic tool loop ──────────────────────────────────────────────────────────────
            let webContext = '';
            let verifyContext = '';
            let doiContext = '';
            let skillContext = '';
            let longFormContext = '';
            let longFormDraftContext = '';
            let citationCorrectionResult: Awaited<ReturnType<typeof runCitationCorrectionWithAi>> | null = null;
            let citationAuditResult: Awaited<ReturnType<typeof runCitationAuditWithAi>> | null = null;
            let referenceCorrectionResult: Awaited<ReturnType<typeof runReferenceCorrectionWithAi>> | null = null;
            let longFormToolApplied = false;

            const effectiveApiKey = (bodyApiKey as string | undefined)?.trim() || process.env.GEMINI_API_KEY;
            const docTitle =
                blocks?.find((b: any) => b.type === 'TitlePage')?.metadata?.title?.trim()
                ?? blocks?.find((b: any) => ['Title', 'Heading1'].includes(b.type))?.text?.trim()
                ?? '';
            const aiLongFormPlan = await inferLongFormSubagentPlanWithAi({
                userMessage: effectiveMessage,
                docTitle,
                provider,
                apiKey: bodyApiKey as string | undefined,
                githubToken: githubToken as string | undefined,
                copilotModel: copilotModel as string | undefined,
                fallbackModels,
                cliFallbackToApiEnabled,
            });

            let toolCallsResult: ToolCall[] | null = null;
            let toolContextStr = '';
            let loopCount = 0;
            const MAX_AGENT_LOOPS = 4;

            while (loopCount < MAX_AGENT_LOOPS) {
                const currentToolCalls = await planToolCalls(effectiveMessage, docTitle, {
                    provider,
                    apiKey: effectiveApiKey,
                    githubToken: githubToken as string | undefined,
                    copilotModel: copilotModel as string | undefined,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                }, toolContextStr);

                let callsToRun = currentToolCalls ?? [];
                if (!longFormToolApplied && aiLongFormPlan && !callsToRun.some(call => call.name === 'plan_long_form_writing')) {
                    callsToRun = [
                        ...callsToRun,
                        {
                            name: 'plan_long_form_writing',
                            args: {
                                pages: aiLongFormPlan.pages,
                                topic: docTitle || effectiveMessage,
                            },
                        },
                    ];
                }

                if (loopCount === 0) {
                    toolCallsResult = callsToRun.length > 0 ? callsToRun : null;
                }

                if (callsToRun.length === 0) {
                    await send({ thought: `Iteración ${loopCount + 1}: Ya tengo toda la información. Procediendo a redactar la respuesta...` });
                    break;
                }

                await send({ thought: `Iteración ${loopCount + 1}: Ejecutando ${callsToRun.length} acción(es)...` });
                let executedAny = false;

                for (const call of callsToRun) {
                    if (call.name === 'correct_in_text_citations') {
                        await send({ status: 'reviewing_citations' });
                        citationCorrectionResult = await runCitationCorrectionWithAi({
                            blocks: blocks ?? [],
                            provider,
                            apiKey: bodyApiKey as string | undefined,
                            githubToken: githubToken as string | undefined,
                            copilotModel: copilotModel as string | undefined,
                            fallbackModels,
                            cliFallbackToApiEnabled,
                            userMessage: effectiveMessage,
                        });
                        executedAny = true;
                        continue;
                    }
                    if (call.name === 'audit_in_text_citations') {
                        await send({ status: 'auditing_citations' });
                        citationAuditResult = await runCitationAuditWithAi({
                            blocks: blocks ?? [],
                            provider,
                            apiKey: bodyApiKey as string | undefined,
                            githubToken: githubToken as string | undefined,
                            copilotModel: copilotModel as string | undefined,
                            fallbackModels,
                            cliFallbackToApiEnabled,
                            userMessage: effectiveMessage,
                        });
                        executedAny = true;
                        continue;
                    }
                    if (call.name === 'correct_references') {
                        let lookupContext = '';
                        if (needsWebSearch(effectiveMessage) || isReferenceLookupRequest(effectiveMessage)) {
                            await send({ thought: 'Iniciando búsqueda de contexto para referenciación...' });
                            await send({ status: 'searching' });
                            lookupContext = await buildReferenceLookupContext(effectiveMessage, blocks ?? [], effectiveApiKey);
                            await send({ status: 'reviewing_references' });
                        }
                        await send({ thought: 'Evaluando y corrigiendo lista de referencias...', status: 'reviewing_references' });
                        referenceCorrectionResult = await runReferenceCorrectionWithAi({
                            blocks: blocks ?? [],
                            provider,
                            apiKey: bodyApiKey as string | undefined,
                            githubToken: githubToken as string | undefined,
                            copilotModel: copilotModel as string | undefined,
                            fallbackModels,
                            cliFallbackToApiEnabled,
                            userMessage: effectiveMessage,
                            lookupContext,
                        });
                        executedAny = true;
                        continue;
                    }
                    const result = await executeTool(call, blocks ?? [], effectiveApiKey, webSearchPrimaryModel as WebSearchModelId | undefined, send);
                    if (!result) continue;
                    toolContextStr += `\n\n=== Resultado de la herramienta ${call.name} ===\n${result}`;
                    if (call.name === 'web_search') {
                        webContext += `\n\n${result}`;
                        await send({ thought: `Búsqueda en internet finalizada con éxito.` });
                    } else if (call.name === 'verify_links') {
                        verifyContext += `\n\n${result}`;
                        await send({ thought: `Procesamiento de estado HTTP de los links completado.` });
                    } else if (call.name === 'resolve_doi') {
                        doiContext += `\n\n${result}`;
                        await send({ thought: `Metadatos recuperados vía Crossref DOI.` });
                    } else if (call.name === 'plan_long_form_writing') {
                        longFormContext += `\n\n${result}`;
                        longFormToolApplied = true;
                    } else if (call.name.startsWith('skill_')) {
                        skillContext += `\n\n${result}`;
                    }
                    executedAny = true;
                }

                if (citationCorrectionResult || citationAuditResult || referenceCorrectionResult) {
                    break;
                }

                if (!executedAny) {
                    break;
                }

                loopCount++;
            }

            if (aiLongFormPlan) {
                const longFormSubagentResult = await runLongFormSubagents({
                    plan: aiLongFormPlan,
                    userMessage: effectiveMessage,
                    docTitle,
                    provider,
                    apiKey: bodyApiKey as string | undefined,
                    githubToken: githubToken as string | undefined,
                    copilotModel: copilotModel as string | undefined,
                    fallbackModels,
                    cliFallbackToApiEnabled,
                    send,
                });

                longFormDraftContext = [
                    '\n\nBORRADOR PRELIMINAR GENERADO POR SUBAGENTES (planner + writers por sección):',
                    longFormSubagentResult.draft,
                    `\nRunID de orquestación: ${longFormSubagentResult.runId}.`,
                    `\nMeta de extensión: ${longFormSubagentResult.plan.totalWords} palabras para ${longFormSubagentResult.plan.pages} páginas.`,
                    longFormSubagentResult.failedSections > 0
                        ? `Secciones con fallback por error: ${longFormSubagentResult.failedSections}.`
                        : 'Todas las secciones se generaron sin fallos terminales.',
                    'INSTRUCCIÓN: convierte este borrador en bloques APA válidos y mantenlo íntegro, sin comprimirlo en un resumen.',
                ].join('\n');
            }

            if (toolCallsResult !== null) {
                if (citationCorrectionResult) {
                    await send({ blocks: citationCorrectionResult.blocks, explanation: citationCorrectionResult.explanation, citationReview: citationCorrectionResult });
                    return;
                }

                if (citationAuditResult) {
                    await send({ explanation: citationAuditResult.explanation, citationAudit: citationAuditResult });
                    return;
                }

                if (referenceCorrectionResult) {
                    await send({ blocks: referenceCorrectionResult.blocks, explanation: referenceCorrectionResult.explanation, referenceReview: referenceCorrectionResult });
                    return;
                }
            } else {
                if (needsCitationCorrection(effectiveMessage) && hasDocument) {
                    await send({ status: 'reviewing_citations' });
                    citationCorrectionResult = await runCitationCorrectionWithAi({
                        blocks: blocks ?? [],
                        provider,
                        apiKey: bodyApiKey as string | undefined,
                        githubToken: githubToken as string | undefined,
                        copilotModel: copilotModel as string | undefined,
                        fallbackModels,
                        cliFallbackToApiEnabled,
                        userMessage: effectiveMessage,
                    });
                    await send({ blocks: citationCorrectionResult.blocks, explanation: citationCorrectionResult.explanation, citationReview: citationCorrectionResult });
                    return;
                }

                if (needsCitationAudit(effectiveMessage) && hasDocument) {
                    await send({ status: 'auditing_citations' });
                    citationAuditResult = await runCitationAuditWithAi({
                        blocks: blocks ?? [],
                        provider,
                        apiKey: bodyApiKey as string | undefined,
                        githubToken: githubToken as string | undefined,
                        copilotModel: copilotModel as string | undefined,
                        fallbackModels,
                        cliFallbackToApiEnabled,
                        userMessage: effectiveMessage,
                    });
                    await send({ explanation: citationAuditResult.explanation, citationAudit: citationAuditResult });
                    return;
                }

                if ((needsReferenceCorrection(effectiveMessage) || needsReferenceUrlUpdate(effectiveMessage)) && hasDocument) {
                    let lookupContext = '';
                    if (needsWebSearch(effectiveMessage) || isReferenceLookupRequest(effectiveMessage) || needsReferenceUrlUpdate(effectiveMessage)) {
                        await send({ status: 'searching' });
                        lookupContext = await buildReferenceLookupContext(effectiveMessage, blocks ?? [], effectiveApiKey);
                    }
                    await send({ status: 'reviewing_references' });
                    referenceCorrectionResult = await runReferenceCorrectionWithAi({
                        blocks: blocks ?? [],
                        provider,
                        apiKey: bodyApiKey as string | undefined,
                        githubToken: githubToken as string | undefined,
                        copilotModel: copilotModel as string | undefined,
                        fallbackModels,
                        cliFallbackToApiEnabled,
                        userMessage: effectiveMessage,
                        lookupContext,
                    });
                    await send({ blocks: referenceCorrectionResult.blocks, explanation: referenceCorrectionResult.explanation, referenceReview: referenceCorrectionResult });
                    return;
                }

                if (needsWebSearch(effectiveMessage)) {
                    try {
                        await send({ status: 'searching' });
                        const searchQueries = buildSearchQueries(effectiveMessage, blocks ?? []);
                        const { result: searchResult, mode } = await performWebSearch(searchQueries, effectiveApiKey, webSearchPrimaryModel as WebSearchModelId | undefined);
                        if (searchResult.text) {
                            webContext = `\n\n${buildWebSearchContext(searchResult, mode)}`;
                        }
                        await send({ status: 'thinking' });
                    } catch (searchErr) {
                        // La búsqueda falló — continuar sin contexto web (no es fatal)
                        const message = String((searchErr as any)?.message ?? searchErr ?? 'error');
                        console.warn(`webSearch failed, continuing without: ${message}`);
                    }
                }

                if (!webContext && hasDocument && isReferenceLookupRequest(effectiveMessage)) {
                    try {
                        const publicLookupContext = await buildPublicReferenceLookupContext(effectiveMessage, blocks ?? []);
                        if (publicLookupContext) {
                            webContext = publicLookupContext;
                        }
                    } catch (publicLookupErr) {
                        console.warn('public reference lookup failed, continuing without:', publicLookupErr);
                    }
                }

                if (needsLinkVerification(effectiveMessage) && hasDocument) {
                    try {
                        await send({ status: 'verifying' });
                        const urlsToCheck = extractRefUrls(blocks);
                        if (urlsToCheck.length > 0) {
                            const results = await verifyUrls(urlsToCheck);
                            const lines = results.map(r =>
                                r.alive
                                    ? `✅ ${r.url} → HTTP ${r.status} (existe)`
                                    : `❌ ${r.url} → ${r.error ?? `HTTP ${r.status}`} (no existe o inaccesible)`
                            );
                            verifyContext = `\n\nVERIFICACIÓN REAL DE URLs (comprobadas mediante HTTP — resultados 100% reales, no inferidos):\n${lines.join('\n')}\n\nACCIÓN REQUERIDA: Basándote EXCLUSIVAMENTE en estos resultados, elimina del documento todas las referencias cuya URL esté marcada con ❌. Si la referencia tiene URL con ❌ pero el resto de los datos (autor, año, título) son válidos y conocidos, puedes mantenerla SIN URL. Si tanto la URL como la fuente son inválidas/inventadas, elimina toda la referencia.`;
                        } else {
                            verifyContext = '\n\nNo se encontraron URLs en los bloques de Referencia del documento actual.';
                        }
                        await send({ status: 'thinking' });
                    } catch (verifyErr) {
                        console.warn('verifyUrls failed, continuing without:', verifyErr);
                    }
                }

            }

            // ── Pre-filtrado semántico de referencias ─────────────────────────────────────────
            // Si el usuario pide conservar N referencias, usamos embeddings para elegir
            // las más relevantes al documento ANTES de enviarlas al LLM.
            let focusedBlocks: any[] = sectionInfo ? sectionInfo.section : blocksPayload;
            if (editScope === 'references' && sectionInfo && effectiveApiKey) {
                const keepN = extractKeepCount(message);
                if (keepN !== null) {
                    const headingBlocks = sectionInfo.section.filter((b: any) => b.type !== 'Reference');
                    const refBlocks = sectionInfo.section.filter((b: any) => b.type === 'Reference');
                    if (refBlocks.length > keepN) {
                        const docContext = (blocks ?? [])
                            .filter((b: any) => ['TitlePage', 'Title', 'Heading1', 'Paragraph'].includes(b.type))
                            .slice(0, 5)
                            .map((b: any) => b.text ?? b.metadata?.title ?? '')
                            .join(' ')
                            .slice(0, 600)
                            .trim();
                        try {
                            const selectedIdx = await topKByRelevance({
                                query: docContext || effectiveMessage,
                                candidates: refBlocks.map((b: any) => b.text ?? ''),
                                topK: keepN,
                                apiKey: effectiveApiKey,
                            });
                            focusedBlocks = [...headingBlocks, ...selectedIdx.map(i => refBlocks[i])];
                        } catch (embErr) {
                            console.warn('Embedding pre-filter failed, using full section:', embErr);
                        }
                    }
                }
            }
            const blocksJson = hasDocument ? JSON.stringify(focusedBlocks) : null;

            let agentRole: AgentRole = 'writer';
            if (webContext || verifyContext || doiContext || needsWebSearch(effectiveMessage)) {
                agentRole = 'researcher';
            } else if (effectiveMessage.toLowerCase().match(/apa|sangría|formato|cita|referencia|norma/)) {
                agentRole = 'formatter';
            }
            await send({ thought: `Delegando la respuesta final al Agente Especialista: [${agentRole.toUpperCase()}]` });

            const prompt = `Actúa como un editor experto de documentos APA 7.${historyText}${webContext}${verifyContext}${doiContext}${skillContext}${longFormContext}${longFormDraftContext}

INSTRUCCIÓN DEL USUARIO:
"${effectiveMessage}"

${buildDocumentPromptContext({
                hasDocument,
                sectionInfo,
                editScope,
                blocksJson,
            })}

${buildTaskInstructions(agentRole, sectionInfo, editScope)}

RESPONDE EN DOS PARTES:
1. Primero escribe tu respuesta en español de forma natural y conversacional.
   - Para tipo B (modificaste el documento): OBLIGATORIO detallar qué cambiaste. Indica cuántos bloques se modificaron, qué tipo de correcciones aplicaste (formato, puntuación, datos bibliográficos, URLs, etc.) y cualquier observación relevante. Mínimo 3 oraciones. NO escribas solo "Hecho." ni respuestas de una sola palabra.
   - Para tipo A/C (no modificaste el documento): Responde directamente la consulta o pide aclaración. Puede ser tan larga como sea necesario.
2. Luego escribe exactamente en su propia línea, sin nada más: ---JSON---
3. Luego el JSON puro sin texto extra ni markdown ni bloques de código.
   - Si modificaste el documento (tipo B): {"blocks":[...],"explanation":""}
   - Si NO modificaste el documento (tipo A o C): {"blocks":null,"explanation":""}

Reglas de bloques APA 7:
- Heading1: centrado, negrita.
- Heading2: izquierda, negrita.
- Heading3: izquierda, negrita cursiva.
- Heading4/5: inline con el párrafo, empieza con "Nombre del Título. Texto continúa..."
- Paragraph: sangría primera línea 0.5in.
- BlockQuote: citas ≥40 palabras, sangría izquierda 0.5in, sin comillas.
- Table: datos tabulares en Markdown puro bajo 'text', metadatos en 'metadata.title' y opcionalmente 'metadata.note'. NUNCA incluyas "Tabla 1" en el título.
- Figure: figuras, diagramas o imágenes extraídas. Título descriptivo en 'metadata.title', notas en 'metadata.note', y base64 en 'metadata.src' si hubiese.
- Reference: sangría francesa 0.5in. El formato cambia según la fuente.
    Libro: Apellido, A. (Año). *Título*. Editorial.
    Artículo: Apellido, A. (Año). Título del artículo. *Revista, 12*(3), 45-67. https://doi.org/...
    Web: Autor u organización. (Año). Título de la página. Sitio web. URL
    Incluir SIEMPRE el campo "metadata" con: {"type":"Book"|"JournalArticle"|"WebSite"|"Report", "author":"Apellido, A.", "year":"2023", "title":"Título sin cursiva", "publisher":"Editorial", "journal":"Revista o sitio", "volume":"12", "issue":"3", "pages":"45-67", "doi":"10.1234/abcd", "city":"Ciudad", "url":"https://..."}
- ListItem: solo el texto del ítem, sin viñeta.`;

            // Streaming real: los tokens llegan conforme el modelo los genera
            const systemPrompt = "Eres un editor asistente experto en APA 7. Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, búsquedas o capacidades del sistema. Responde siempre con la información disponible.";
            const messageStream = provider === 'gemini-cli'
                ? streamGeminiCli(prompt, systemPrompt, fallbackModels, bodyApiKey as string | undefined, cliFallbackToApiEnabled)
                : provider === 'github-copilot'
                    ? streamGitHubCopilot(prompt, systemPrompt, githubToken as string | undefined, copilotModel as string | undefined)
                    : streamGemini(prompt, systemPrompt, bodyApiKey, fallbackModels, chatImage);

            // Regex flexible: detecta ---JSON--- con cualquier whitespace alrededor
            const SEP_RE = /\r?\n?---JSON---\r?\n?/;
            const SEP = '---JSON---'; // texto fijo para búsqueda en buffer
            let buffer = '';
            let expStreamed = 0;   // chars ya enviados como delta
            let expDone = false;   // se encontró el separador
            let sepMatchIdx = -1;  // índice donde empieza el separador
            let sepEndIdx = -1;    // índice donde termina el separador

            for await (const text of messageStream) {
                buffer += text;

                if (!expDone) {
                    const match = SEP_RE.exec(buffer);
                    if (match) {
                        sepMatchIdx = match.index;
                        sepEndIdx = match.index + match[0].length;
                        // Enviar el resto de la explicación hasta el separador
                        if (streaming) {
                            const tail = buffer.slice(expStreamed, sepMatchIdx);
                            if (tail) await send({ delta: tail });
                        }
                        expDone = true;
                    } else if (streaming) {
                        // Zona segura: evitar enviar un separador partido
                        const safeEnd = Math.max(expStreamed, buffer.length - (SEP.length + 4));
                        if (safeEnd > expStreamed) {
                            await send({ delta: buffer.slice(expStreamed, safeEnd) });
                            expStreamed = safeEnd;
                        }
                    }
                }
            }

            // Parsear JSON después del separador
            let jsonRaw = (sepEndIdx !== -1 ? buffer.slice(sepEndIdx) : '').trim();
            jsonRaw = jsonRaw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
            const jStart = jsonRaw.indexOf('{');
            const jEnd = jsonRaw.lastIndexOf('}');

            // Si no hay separador ni JSON, el modelo respondió en texto plano → tipo A (consulta)
            if (sepEndIdx === -1 || jStart === -1 || jEnd === -1) {
                // Enviar los tokens que quedaron sin enviar del buffer
                if (streaming) {
                    const unsent = buffer.slice(expStreamed);
                    if (unsent) await send({ delta: unsent });
                }
                const fullText = buffer.trim();
                await send({ blocks: null, explanation: fullText });
            } else {
                const parsed = JSON.parse(jsonrepair(jsonRaw.slice(jStart, jEnd + 1)));
                const explanation = (sepMatchIdx !== -1 ? buffer.slice(0, sepMatchIdx) : parsed.explanation ?? 'Hecho.').trim();
                // Si fue un edit de sección, parcha los bloques devueltos en el documento completo
                let finalBlocks: any[] | null = parsed.blocks ?? null;
                if (finalBlocks && sectionInfo) {
                    finalBlocks = [
                        ...blocks.slice(0, sectionInfo.start),
                        ...finalBlocks,
                        ...blocks.slice(sectionInfo.end + 1),
                    ];
                }

                // Garantía de longitud para redacción larga: si queda corto, forzar una segunda pasada de expansión.
                if (finalBlocks && aiLongFormPlan && longFormDraftContext) {
                    const targetWords = aiLongFormPlan.totalWords;
                    const minAcceptedWords = Math.round(targetWords * 0.8);
                    const currentWords = countWordsInBlocks(finalBlocks);

                    if (currentWords < minAcceptedWords) {
                        await send({
                            thought: `La salida quedó corta (${currentWords}/${targetWords} palabras). Forzando expansión automática para cumplir extensión.`,
                        });

                        const expansionPrompt = [
                            'Expande el documento para cumplir la extensión solicitada por el usuario.',
                            `Meta de palabras: ${targetWords}. Mínimo aceptable: ${minAcceptedWords}.`,
                            `Palabras actuales aproximadas: ${currentWords}.`,
                            `Instrucción del usuario: ${effectiveMessage}`,
                            longFormDraftContext,
                            'BLOQUES ACTUALES (JSON):',
                            JSON.stringify(finalBlocks),
                            'Reglas:',
                            '- Mantén APA 7 en tipos de bloque.',
                            '- No resumas. No elimines contenido útil existente.',
                            '- Amplía desarrollo argumental con coherencia y continuidad temática.',
                            '- Devuelve SOLO JSON puro con formato: {"blocks":[...]}.',
                        ].join('\n\n');

                        try {
                            const expandedRaw = await generateWithProvider({
                                provider,
                                prompt: expansionPrompt,
                                systemPrompt: 'Eres un redactor académico APA 7. Responde únicamente JSON válido con bloques completos.',
                                apiKey: bodyApiKey as string | undefined,
                                githubToken: githubToken as string | undefined,
                                copilotModel: copilotModel as string | undefined,
                                fallbackModels,
                                cliFallbackToApiEnabled,
                            });

                            const expandedJson = parseJsonObject(expandedRaw);
                            const expandedBlocks = Array.isArray(expandedJson?.blocks) ? expandedJson.blocks : null;
                            if (expandedBlocks) {
                                const expandedWordCount = countWordsInBlocks(expandedBlocks);
                                if (expandedWordCount > currentWords) {
                                    finalBlocks = expandedBlocks;
                                    await send({ thought: `Expansión aplicada: ${expandedWordCount} palabras aproximadas.` });
                                }
                            }
                        } catch (expansionError) {
                            console.warn('long-form expansion pass failed:', expansionError);
                        }
                    }
                }

                await send({ blocks: finalBlocks, explanation });
            }

        } catch (err: any) {
            console.error('Error in chat-edit:', err);
            const kind = classifyError(err);
            if (kind === 'rate_limit') {
                const waitMatch = err.message?.match(/(\d+)s/);
                const waitSec = waitMatch ? parseInt(waitMatch[1]) + 2 : 15;
                await send({ error: 'rate_limit', waitSeconds: waitSec });
            } else {
                await send({ error: err.message ?? 'Error interno del servidor.' });
            }
        } finally {
            try { await writer.close(); } catch { /* ya cerrado por abort */ }
        }
    })();

    return new Response(stream.readable, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
        },
    });
}
