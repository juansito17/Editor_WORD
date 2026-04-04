import { NextResponse } from 'next/server';
import { jsonrepair } from 'jsonrepair';
import { GeminiCliClient } from '@/lib/gemini-cli';
import { enrichReference } from '@/lib/crossrefAgent';
import { generateHash, getFromCache, setToCache } from '@/lib/cacheManager';
import { log, warn } from '@/lib/logger';
import { runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import { invokeCopilotTextCompletion } from '@/lib/githubCopilot';
import { invokeClaudeCode } from '@/lib/claude-code';
import type { GeminiCliModelId } from '@/lib/gemini-cli/types';
import { findSkill } from '@/lib/skills';

import type { ZaiModelId } from '@/lib/llm/types';

type AiProvider = 'gemini-api' | 'gemini-cli' | 'github-copilot' | 'claude-code' | 'zai' | 'openai-codex';

type GeminiRestModelId = 'gemini-3-flash-preview' | 'gemini-2.5-flash-lite' | 'gemini-2.5-pro' | 'gemini-3.1-pro-preview' | 'gemini-3.1-flash-lite-preview';

const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite-preview',
];

const ALLOWED_BLOCK_TYPES = new Set([
    'TitlePage',
    'Abstract',
    'Title',
    'Heading1',
    'Heading2',
    'Heading3',
    'Heading4',
    'Heading5',
    'Paragraph',
    'BlockQuote',
    'Reference',
    'ListItem',
    'Table',
    'Figure',
    'TableOfContents',
]);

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
    // Filter only models that are supported by the CLI library
    const cliSupported: GeminiCliModelId[] = (fallbackModels as string[]).filter((m): m is GeminiCliModelId =>
        m !== 'gemini-3.1-pro-preview' && m !== 'gemini-3.1-flash-lite-preview'
    );

    // If no models remain after filtering, use the first two from the default CLI list as a safe fallback
    const normalized: GeminiCliModelId[] = cliSupported.length > 0 ? cliSupported : ['gemini-3-flash-preview', 'gemini-2.5-flash-lite'];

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

function parsePositiveIntEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.floor(parsed);
}

function withTimeout<T>(promiseFactory: (signal: AbortSignal) => Promise<T>, timeoutMs: number, label: string): Promise<T> {
    const controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            controller.abort();
            const timeoutError = new Error(`${label} excedió el tiempo límite (${timeoutMs}ms).`);
            (timeoutError as any).status = 408;
            reject(timeoutError);
        }, timeoutMs);

        promiseFactory(controller.signal)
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

async function invokeGeminiRest(
    systemPrompt: string,
    prompt: string,
    userApiKey?: string,
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    requestTimeoutMs = 120_000,
): Promise<string> {
    const apiKey = userApiKey?.trim() || process.env.GEMINI_API_KEY;
    if (!apiKey) {
        throw new Error('GEMINI_API_KEY no configurada. Añade una API key en Configuración.');
    }

    let lastError: Error | null = null;

    for (const model of fallbackModels) {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature: 0.2,
                    maxOutputTokens: 8192,
                    responseMimeType: 'application/json',
                },
            }),
            signal: AbortSignal.timeout(requestTimeoutMs),
        });

        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            const error = new Error(`Gemini REST error ${response.status} (${model}): ${detail || 'sin detalle'}`);
            if (response.status === 429 || response.status === 503) {
                lastError = error;
                continue;
            }
            throw error;
        }

        const json = await response.json();
        const text = json.candidates?.[0]?.content?.parts?.map((part: any) => part?.text ?? '').join('') ?? '';
        if (text.trim()) {
            return text;
        }
        lastError = new Error(`Gemini REST no devolvió contenido (${model}).`);
    }

    throw lastError ?? new Error('Todos los modelos de Gemini están no disponibles ahora mismo.');
}

async function invokeModel(
    systemPrompt: string,
    prompt: string,
    provider: AiProvider,
    apiKey?: string,
    githubToken?: string,
    copilotModel?: string,
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    cliFallbackToApiEnabled = false,
    timeoutMs = 120_000,
    claudeCodePath?: string,
    claudeCodeModel?: string,
    zaiModels?: ZaiModelId[],
    codexToken?: string,
    codexModel?: string,
): Promise<string> {
    if (provider === 'openai-codex') {
        const { createProvider } = await import('@/lib/llm/factory');
        const llm = createProvider({ type: 'openai-codex', codexToken, codexModel });
        return llm.complete(systemPrompt, [{ role: 'user', content: prompt }]);
    }
    if (provider === 'zai') {
        const { createProvider } = await import('@/lib/llm/factory');
        const llm = createProvider({ type: 'zai', apiKey, zaiModels });
        return llm.complete(systemPrompt, [{ role: 'user', content: prompt }]);
    }
    if (provider === 'claude-code') {
        return invokeClaudeCode({ systemPrompt, prompt, claudeCodePath, modelId: claudeCodeModel });
    }

    if (provider === 'github-copilot') {
        return invokeCopilotTextCompletion({
            githubToken: githubToken ?? '',
            model: copilotModel,
            systemPrompt,
            prompt,
            temperature: 0.2,
            maxTokens: 8192,
            signal: AbortSignal.timeout(timeoutMs),
        });
    }

    if (provider === 'gemini-cli') {
        const cliModels = buildGeminiCliOptions(fallbackModels);
        const client = new GeminiCliClient({
            apiModelId: cliModels.apiModelId,
            fallbackModelIds: cliModels.fallbackModelIds,
            temperature: 0.2,
        });

        try {
            const result = await client.generateContent(
                systemPrompt,
                [{ role: 'user', content: prompt }],
                undefined,
                AbortSignal.timeout(timeoutMs),
            );
            return result.text;
        } catch (error) {
            if (!canFallbackFromCliToApi(error, cliFallbackToApiEnabled, apiKey)) {
                throw error;
            }

            warn('Gemini CLI exhausted during format-apa. Falling back to Gemini API.');
            return invokeGeminiRest(systemPrompt, prompt, apiKey, fallbackModels, timeoutMs);
        }
    }

    return invokeGeminiRest(systemPrompt, prompt, apiKey, fallbackModels, timeoutMs);
}

// Pre-process text: split inline bullet lists ("• item1 • item2") into separate lines
function normalizeListItems(text: string): string {
    return text.split('\n').map(line => {
        const trimmed = line.trim();
        // If a line has more than one bullet marker, split each into its own line
        if ((trimmed.match(/•/g) || []).length > 1) {
            return trimmed.split(/•/).filter(s => s.trim()).map(s => `• ${s.trim()}`).join('\n');
        }
        return line;
    }).join('\n');
}

// Helper to safely split large documents into manageable chunks (~3000 chars)
function chunkText(text: string, maxLength = 3000): string[] {
    const paragraphs = text.split(/\n\n+/);
    const chunks: string[] = [];
    let currentChunk = '';

    for (const p of paragraphs) {
        if (currentChunk.length + p.length > maxLength && currentChunk.length > 0) {
            chunks.push(currentChunk.trim());
            currentChunk = '';
        }
        currentChunk += p + '\n\n';
    }
    if (currentChunk.trim().length > 0) {
        chunks.push(currentChunk.trim());
    }
    return chunks;
}

function stripCodeFences(value: string): string {
    return value
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
}

function extractJsonObject(raw: string): string {
    const cleaned = stripCodeFences(raw);
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1 || end < start) {
        throw new Error('La respuesta del modelo no contiene un objeto JSON completo.');
    }
    return cleaned.slice(start, end + 1);
}

function parseBlocksJson(raw: string): any[] {
    const parsed = JSON.parse(jsonrepair(extractJsonObject(raw))) as { blocks?: unknown };
    if (!Array.isArray(parsed.blocks)) {
        throw new Error('El JSON del modelo no contiene un arreglo blocks válido.');
    }
    return parsed.blocks;
}

function sanitizeMetadata(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).filter(([, metadataValue]) => metadataValue !== undefined)
    );
}

function normalizeBlockType(rawType: unknown, text: string): string {
    const candidate = typeof rawType === 'string' ? rawType.trim() : '';
    if (ALLOWED_BLOCK_TYPES.has(candidate)) return candidate;
    return 'Paragraph';
}

function normalizeBlockText(type: string, text: string): string {
    const normalized = text
        .replace(/\r\n/g, '\n')
        .replace(/<\/?(?:i|em|b|strong|u)\b[^>]*>/gi, '')
        .replace(/[\u2000-\u200B\u202F\u205F\u3000]/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .trim();

    return normalized;
}

function normalizeApaBlocks(blocks: any[]): any[] {
    const normalizedBlocks: any[] = [];

    for (const block of blocks) {
        if (!block || typeof block !== 'object' || Array.isArray(block)) continue;

        const metadata = sanitizeMetadata(block.metadata);
        const rawText = typeof block.text === 'string' ? block.text : '';
        const type = normalizeBlockType(block.type, rawText);
        const text = normalizeBlockText(type, rawText);

        if (!text && !['TitlePage', 'Table', 'Figure', 'Reference'].includes(type)) continue;

        normalizedBlocks.push({ type, text, metadata });
    }

    return normalizedBlocks;
}

function getReviewedBlocks(review: unknown): any[] | null {
    if (!review || typeof review !== 'object' || !Array.isArray((review as { blocks?: unknown }).blocks)) {
        return null;
    }

    return normalizeApaBlocks((review as { blocks: any[] }).blocks);
}

function actorOutputPassesQuickCheck(blocks: any[]): boolean {
    if (blocks.length < 2) return false;
    const htmlTagRe = /<\/?(?:div|span|p|br|h[1-6]|ul|ol|li|table|td|tr|th|strong|em|b|i|a)\b[^>]*>/i;
    if (blocks.some((b: any) => typeof b.text === 'string' && htmlTagRe.test(b.text))) return false;
    const refTexts = blocks
        .filter((b: any) => b.type === 'Reference' && typeof b.text === 'string')
        .map((b: any) => b.text.trim().toLowerCase().slice(0, 80));
    if (new Set(refTexts).size < refTexts.length) return false;
    return true;
}

export async function POST(req: Request) {
    const {
        text,
        provider = 'gemini-cli',
        apiKey,
        githubToken,
        copilotModel,
        fallbackModels: rawFallbackModels,
        cliFallbackToApiEnabled = false,
        claudeCodePath,
        claudeCodeModel,
        applyComments = false,
        comments: pendingComments = [],
        disableEnrichment = false,
        disableEvaluator = false,
        disableRefCorrection = false,
        disableCitationCorrection = false,
        chunkSize = 3500,
        zaiModels,
        codexToken,
        codexModel,
    } = await req.json() as {
        text?: string;
        provider?: AiProvider;
        apiKey?: string;
        githubToken?: string;
        copilotModel?: string;
        fallbackModels?: GeminiRestModelId[];
        cliFallbackToApiEnabled?: boolean;
        claudeCodePath?: string;
        claudeCodeModel?: string;
        applyComments?: boolean;
        comments?: Array<{ id: string; text: string; selection: string }>;
        disableEnrichment?: boolean;
        disableEvaluator?: boolean;
        disableRefCorrection?: boolean;
        disableCitationCorrection?: boolean;
        chunkSize?: number;
        zaiModels?: ZaiModelId[];
        codexToken?: string;
        codexModel?: string;
    };
    const fallbackModels = normalizeGeminiRestFallbackModels(rawFallbackModels);
    const modelTimeoutMs = parsePositiveIntEnv('FORMAT_APA_MODEL_TIMEOUT_MS', 45_000);
    const aiReviewTimeoutMs = parsePositiveIntEnv('FORMAT_APA_AI_REVIEW_TIMEOUT_MS', 90_000);
    const crossrefTimeoutMs = parsePositiveIntEnv('FORMAT_APA_CROSSREF_TIMEOUT_MS', 20_000);

    if (!text) {
        return NextResponse.json({ error: 'Text is required' }, { status: 400 });
    }

    const stream = new ReadableStream({
        async start(controller) {
            const encoder = new TextEncoder();
            const sendEvent = (payload: any) => {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            };

            try {
                sendEvent({ status: "Cortando documento en pedazos seguros..." });
                const effectiveChunkSize = (chunkSize === 3000 || chunkSize === 5000 || chunkSize === 7000) ? chunkSize : 3500;
                const chunks = chunkText(normalizeListItems(text), effectiveChunkSize);
                let allBlocks: any[] = [];

                for (let i = 0; i < chunks.length; i++) {
                    const currentTextChunk = chunks[i];

                    // Generate hash for this specific chunk and the APA rules
                    const chunkHash = generateHash(currentTextChunk, "apa7-actor-evaluator-v2");
                    const cachedResult = getFromCache(chunkHash);

                    if (cachedResult) {
                        sendEvent({ status: `Caché hit en parte ${i + 1} de ${chunks.length}. Recuperando...` });
                        allBlocks = allBlocks.concat(normalizeApaBlocks(cachedResult));
                        continue;
                    }

                    sendEvent({ status: `Analizando (Actor) parte ${i + 1} de ${chunks.length}...` });

                    const actorSkill = findSkill('internal_structurer_actor');
                    const prompt = `${actorSkill?.body ?? 'Actúa como un editor experto en estilo APA 7ª Edición...'}\n\nTEXTO A PROCESAR (PARTE ${i + 1} DE ${chunks.length}):\n${currentTextChunk}`;

                    const rawActorResult = await invokeModel(
                        'Eres un editor estructural experto en normas APA 7ª edición. Detecta la estructura académica real del documento, excluye índices o tablas de contenido, no devuelvas HTML residual ni encabezados duplicados y responde estrictamente y solamente con un objeto JSON. No reescribas el cuerpo del documento salvo limpieza mínima de ruido estructural; tu trabajo es separar la estructura y preservar el contenido. Si existe portada académica, debes conservar todos sus datos visibles dentro de un único TitlePage: título, autores reales, afiliación completa, asignatura o materia, docente y fecha. No clasifiques al docente como autor. No confundas programa o facultad con la asignatura. Para cada bloque Reference incluye en metadata el campo "type" OBLIGATORIO: "JournalArticle" si hay revista con volumen/número, "Book" si hay editorial, "Report" si el autor es un organismo oficial, "InternetSite" si solo hay URL, "DocumentFromInternetSite" para documentos de organismos con URL.',
                        prompt,
                        provider,
                        apiKey,
                        githubToken,
                        copilotModel,
                        fallbackModels,
                        cliFallbackToApiEnabled,
                        modelTimeoutMs,
                        claudeCodePath,
                        claudeCodeModel,
                        zaiModels,
                        codexToken,
                        codexModel,
                    );

                    let actorBlocks = null;
                    try {
                        actorBlocks = normalizeApaBlocks(parseBlocksJson(rawActorResult));
                    } catch (e) {
                        console.error("Failed to parse Actor JSON at chunk " + i, {
                            error: e instanceof Error ? e.message : String(e),
                            preview: rawActorResult.slice(0, 400),
                        });
                        continue;
                    }

                    if (actorBlocks) {
                        let verifiedBlocksForChunk = actorBlocks;
                        const shouldRunEvaluator = !disableEvaluator && !actorOutputPassesQuickCheck(actorBlocks);
                        if (shouldRunEvaluator) {
                            sendEvent({ status: `Auditando (Evaluador) parte ${i + 1} de ${chunks.length}...` });
                            try {
                                const evaluatorSkill = findSkill('internal_structurer_evaluator');
                                const verificationPrompt = `${evaluatorSkill?.body ?? 'Eres el "Agente Verificador APA 7"...'}\n\nJSON CRUDO A VERIFICAR:\n${JSON.stringify({ blocks: actorBlocks }, null, 2)}`;

                                const verificationResult = await invokeModel(
                                    'Eres un Agente Verificador APA estricto. Elimina ruido estructural, índices, HTML residual y duplicados; responde solamente con el objeto JSON auditado. No reescribas el cuerpo del documento salvo para corregir estructura, citas y referencias. Si hay TitlePage, verifica que incluya título, autores, afiliación, asignatura, docente y fecha; corrige reasignaciones erróneas como docente dentro de autores o programa dentro de course. Verifica que cada bloque Reference tenga metadata.type (uno de: JournalArticle, Book, Report, InternetSite, DocumentFromInternetSite); si falta, infierelo del texto de la referencia.',
                                    verificationPrompt,
                                    provider,
                                    apiKey,
                                    githubToken,
                                    copilotModel,
                                    fallbackModels,
                                    cliFallbackToApiEnabled,
                                    modelTimeoutMs,
                                    claudeCodePath,
                                    claudeCodeModel,
                                    zaiModels,
                                    codexToken,
                                    codexModel,
                                );

                                verifiedBlocksForChunk = normalizeApaBlocks(parseBlocksJson(verificationResult));
                            } catch (e) {
                                // Fallback to actor blocks if verification fails
                                warn('Failed to parse Evaluator JSON during format-apa, using actor blocks:', e);
                            }
                        } else {
                            sendEvent({ status: `Fragmento ${i + 1}/${chunks.length}: verificador omitido.` });
                        }

                        // Save the winner blocks to cache
                        setToCache(chunkHash, verifiedBlocksForChunk);
                        allBlocks = allBlocks.concat(verifiedBlocksForChunk);
                    }
                }

                if (allBlocks.length === 0) {
                    sendEvent({ error: 'LLM did not return any valid blocks' });
                    controller.close();
                    return;
                }

                const referencesCount = allBlocks.filter(b => b.type === 'Reference').length;
                let finalBlocks = allBlocks;

                if (referencesCount > 0) {
                    if (!disableEnrichment) {
                        sendEvent({ status: `Enriqueciendo ${referencesCount} citas con CrossRef...` });
                        finalBlocks = await withTimeout(
                            (_signal) => Promise.all(allBlocks.map(async (block) => {
                                if (block.type === 'Reference' && block.metadata) {
                                    return { ...block, metadata: await enrichReference(block.metadata) };
                                }
                                return block;
                            })),
                            crossrefTimeoutMs,
                            'Enriquecimiento CrossRef',
                        );
                        finalBlocks = normalizeApaBlocks(finalBlocks);
                    } else {
                        log('Skipping CrossRef enrichment as requested (disableEnrichment: true)');
                    }

                    if (!disableRefCorrection) {
                        sendEvent({ status: 'Revisando referencias con IA especializada...' });
                        try {
                            const referenceReview = await withTimeout(
                                (signal) => runReferenceCorrectionWithAi({
                                    blocks: finalBlocks,
                                    provider,
                                    apiKey,
                                    githubToken,
                                    copilotModel,
                                    fallbackModels,
                                    cliFallbackToApiEnabled,
                                    claudeCodePath,
                                    claudeCodeModel,
                                    zaiModels,
                                    codexToken,
                                    codexModel,
                                    signal,
                                    userMessage: (disableEnrichment ? 'REGLA CRÍTICA: NO busques en internet ni en CrossRef; usa SOLO el texto proporcionado para corregir. ' : '') +
                                        'Revisa y corrige la lista final de referencias del documento para que quede consistente con APA 7 y con metadatos internos confiables.',
                                }),
                                aiReviewTimeoutMs,
                                'Revisión de referencias IA',
                            );
                            const reviewedBlocks = getReviewedBlocks(referenceReview);
                            if (reviewedBlocks) {
                                finalBlocks = reviewedBlocks;
                            }
                        } catch (referenceError) {
                            warn('Reference AI review failed during format-apa, keeping enriched blocks:', referenceError);
                        }
                    }

                    if (!disableCitationCorrection) {
                        sendEvent({ status: 'Revisando citas con IA especializada...' });
                        try {
                            const citationReview = await withTimeout(
                                (signal) => runCitationCorrectionWithAi({
                                    blocks: finalBlocks,
                                    provider,
                                    apiKey,
                                    githubToken,
                                    copilotModel,
                                    fallbackModels,
                                    cliFallbackToApiEnabled,
                                    claudeCodePath,
                                    claudeCodeModel,
                                    zaiModels,
                                    codexToken,
                                    codexModel,
                                    signal,
                                    userMessage: 'Revisa y corrige todas las citas intratextuales del documento usando las referencias finales como fuente de verdad.',
                                }),
                                aiReviewTimeoutMs,
                                'Revisión de citas IA',
                            );
                            const reviewedBlocks = getReviewedBlocks(citationReview);
                            if (reviewedBlocks) {
                                finalBlocks = reviewedBlocks;
                            }
                        } catch (citationError) {
                            warn('Citation AI review failed during format-apa, keeping enriched blocks:', citationError);
                        }
                    }
                }

                finalBlocks = normalizeApaBlocks(finalBlocks);

                // Paso opcional: aplicar correcciones de comentarios
                let resolvedCommentIds: string[] = [];
                if (applyComments && pendingComments.length > 0) {
                    sendEvent({ status: `Aplicando ${pendingComments.length} corrección(es) de comentarios...` });
                    try {
                        const commentsContext = pendingComments.map((c: any, i: number) => {
                            const blockIdx = finalBlocks.findIndex((b: any) =>
                                Array.isArray(b.commentIds) && b.commentIds.includes(c.id)
                            );
                            const blockRef = blockIdx >= 0 ? ` — Bloque índice ${blockIdx}` : '';
                            return `${i + 1}. [id: "${c.id}"]${blockRef} Comentario: "${c.text}" — Texto original: "${c.selection}"`;
                        }).join('\n');

                        const commentPrompt = `Tienes el siguiente documento estructurado en formato JSON APA 7 y una lista de comentarios de corrección que deben aplicarse al texto. Para cada comentario, localiza el fragmento de texto al que se refiere y aplica la corrección indicada. Mantén el formato APA 7 y la estructura de bloques existente. Devuelve el JSON completo con todos los bloques (modificados y no modificados) y la lista de IDs de comentarios que aplicaste.

COMENTARIOS A APLICAR:
${commentsContext}

DOCUMENTO ACTUAL (JSON):
${JSON.stringify({ blocks: finalBlocks }, null, 2)}

Responde SOLO con un objeto JSON con esta forma exacta:
{
  "blocks": [...],
  "resolved_comment_ids": ["id1", "id2", ...]
}`;

                        const rawCommentResult = await invokeModel(
                            'Eres un editor académico experto en normas APA 7. Tu tarea es aplicar correcciones específicas señaladas por comentarios de revisión. Localiza cada fragmento indicado, aplica la corrección y devuelve el documento JSON completo con todos los bloques y los IDs de comentarios resueltos.',
                            commentPrompt,
                            provider,
                            apiKey,
                            githubToken,
                            copilotModel,
                            fallbackModels,
                            cliFallbackToApiEnabled,
                            modelTimeoutMs,
                            claudeCodePath,
                            claudeCodeModel,
                            zaiModels,
                            codexToken,
                            codexModel,
                        );

                        const cleaned = stripCodeFences(rawCommentResult);
                        const start = cleaned.indexOf('{');
                        const end = cleaned.lastIndexOf('}');
                        if (start !== -1 && end > start) {
                            const parsed = JSON.parse(jsonrepair(cleaned.slice(start, end + 1)));
                            if (Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
                                finalBlocks = normalizeApaBlocks(parsed.blocks);
                            }
                            if (Array.isArray(parsed.resolved_comment_ids)) {
                                resolvedCommentIds = parsed.resolved_comment_ids.map(String);
                            }
                            // If AI didn't return resolved_comment_ids, leave resolvedCommentIds = []
                            // so comments remain pending rather than being falsely marked as completed.
                        }
                    } catch (commentError) {
                        warn('Comment application pass failed, keeping structured blocks:', commentError);
                    }
                }

                sendEvent({ status: 'Completado', blocks: finalBlocks, resolvedCommentIds: resolvedCommentIds.length > 0 ? resolvedCommentIds : undefined });

            } catch (error: any) {
                console.error('Error formatting APA:', error);
                sendEvent({ error: error.message || 'Internal Server Error' });
            } finally {
                controller.close();
            }
        }
    });

    return new Response(stream, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
        },
    });
}
