import { jsonrepair } from 'jsonrepair';
import { GeminiCliClient } from '@/lib/gemini-cli';
import type { GeminiCliModelId } from '@/lib/gemini-cli/types';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import { invokeCopilotTextCompletion } from '@/lib/githubCopilot';
import { invokeClaudeCode } from '@/lib/claude-code';
import { warn } from '@/lib/logger';
import { findSkill } from '@/lib/skills';
import { correctInTextCitations } from '@/lib/citationCorrection';

export const GEMINI_MODEL_OPTIONS: GeminiRestModelId[] = [
    'gemini-3-flash-preview',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-3-pro-preview',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite-preview',
];

const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-3-flash-preview',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite-preview',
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

function buildGeminiCliOptions(fallbackModels?: GeminiRestModelId[]): {
    apiModelId: GeminiCliModelId;
    fallbackModelIds: GeminiCliModelId[];
} {
    const normalized = normalizeGeminiRestFallbackModels(fallbackModels);
    return {
        apiModelId: normalized[0] as GeminiCliModelId,
        fallbackModelIds: normalized.slice(1) as GeminiCliModelId[],
    };
}

type CitationToolMode = 'correct' | 'audit';

type CitationTextBlock = {
    blockIndex: number;
    type: string;
    text: string;
};

type CitationReferenceBlock = {
    blockIndex: number;
    text: string;
    metadata?: Record<string, unknown>;
};

type CitationAiUpdate = {
    blockIndex: number;
    newText: string;
    reason?: string;
};

export type CitationAiCorrectionResult = {
    blocks: any[];
    explanation: string;
    modifiedBlocks: number;
    updates: CitationAiUpdate[];
};

export type CitationAiIssue = {
    citationText: string;
    reason: string;
    blockIndex: number;
    blockType: string;
    suggestedReference?: string;
};

export type CitationAiAuditResult = {
    explanation: string;
    totalCitationsReviewed: number;
    unmatchedCitations: number;
    issues: CitationAiIssue[];
};

function countNetModifiedBlocks(previousBlocks: any[], nextBlocks: any[]): number {
    return nextBlocks.reduce((count, block, index) => {
        const previous = previousBlocks[index];
        return JSON.stringify(block ?? null) === JSON.stringify(previous ?? null) ? count : count + 1;
    }, 0);
}

type InvokeCitationAiInput = {
    blocks: any[];
    provider?: string;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    userMessage?: string;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    zaiModels?: ZaiModelId[];
    codexToken?: string;
    codexModel?: string;
    signal?: AbortSignal;
};

type InternalInvokeCitationAiInput = InvokeCitationAiInput & {
    mode: CitationToolMode;
};

const TEXT_BLOCK_TYPES = new Set(['Paragraph', 'Abstract', 'BlockQuote', 'ListItem']);

const PARENTHETICAL_CITATION_RE_LOCAL = /\(([^()]*?(?:s\.f\.|n\.d\.|\d{4}[a-z]?)[^()]*)\)/gi;

export function requiresCitationReview(blocks: any[]): boolean {
    const { textBlocks, references } = buildCitationContext(blocks);
    if (textBlocks.length === 0 || references.length === 0) return false;
    const allText = textBlocks.map((b: any) => b.text).join('\n');
    const matches = [...allText.matchAll(PARENTHETICAL_CITATION_RE_LOCAL)];
    if (matches.length === 0) return false;
    const badPatternRe = /\(\s*\d{4}[a-z]?\s*\)|\(\s*,|\s{2,}/;
    return matches.some(m => badPatternRe.test(m[0]));
}

export function requiresCitationAudit(blocks: any[]): boolean {
    const { textBlocks, references } = buildCitationContext(blocks);
    if (textBlocks.length === 0 || references.length === 0) return false;
    const allText = textBlocks.map((b: any) => b.text).join('\n');
    return PARENTHETICAL_CITATION_RE_LOCAL.test(allText);
}

const METADATA_NOTE_BLOCK_TYPES = new Set(['Figure', 'Table']);

function buildCitationContext(blocks: any[]): { textBlocks: CitationTextBlock[]; references: CitationReferenceBlock[] } {
    const textBlocks = blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) =>
            (TEXT_BLOCK_TYPES.has(block?.type) && typeof block?.text === 'string') ||
            (METADATA_NOTE_BLOCK_TYPES.has(block?.type) && typeof block?.metadata?.note === 'string')
        )
        .map(({ block, index }) => ({
            blockIndex: index,
            type: String(block.type),
            text: TEXT_BLOCK_TYPES.has(block?.type) ? String(block.text) : String(block.metadata.note),
        }));

    const references = blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => block?.type === 'Reference')
        .map(({ block, index }) => ({
            blockIndex: index,
            text: String(block.text ?? ''),
            metadata: block?.metadata && typeof block.metadata === 'object' ? block.metadata : undefined,
        }));

    return { textBlocks, references };
}

function canFallbackFromCliToApi(error: unknown, enabled: boolean, apiKey?: string): boolean {
    if (!enabled) return false;
    if (!(apiKey?.trim() || process.env.GEMINI_API_KEY)) return false;

    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '');
    return status === 429 || status === 503 || /rate.?limit|resource_exhausted|unavailable|cooling down|enfriamiento/i.test(message);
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
        throw new Error('La IA no devolvió un objeto JSON válido para la revisión de citas.');
    }
    return cleaned.slice(start, end + 1);
}

function parseAiJson<T>(raw: string): T {
    return JSON.parse(jsonrepair(extractJsonObject(raw))) as T;
}

function buildExpectedJsonShape(mode: CitationToolMode): string {
    if (mode === 'correct') {
        return [
            '{',
            '  "explanation": "resumen breve en español",',
            '  "updates": [',
            '    { "blockIndex": 3, "newText": "texto corregido", "reason": "qué corregiste" }',
            '  ]',
            '}',
        ].join('\n');
    }

    return [
        '{',
        '  "explanation": "resumen breve en español",',
        '  "totalCitationsReviewed": 12,',
        '  "issues": [',
        '    {',
        '      "blockIndex": 3,',
        '      "blockType": "Paragraph",',
        '      "citationText": "(Pérez, 2024)",',
        '      "reason": "No existe una referencia final compatible",',
        '      "suggestedReference": "opcional"',
        '    }',
        '  ]',
        '}',
    ].join('\n');
}

function buildJsonRepairPrompt(mode: CitationToolMode, rawResponse: string): string {
    return [
        'Convierte la siguiente respuesta en un objeto JSON válido y nada más.',
        'No añadas comentarios, explicaciones, markdown ni bloques de código.',
        'Si faltan campos opcionales, usa arrays vacíos o valores razonables sin inventar contenido no presente.',
        'Respeta exactamente esta forma esperada:',
        buildExpectedJsonShape(mode),
        'Respuesta original a reparar:',
        rawResponse,
    ].join('\n\n');
}

function buildCorrectionPrompt(blocks: any[], userMessage?: string): string {
    const context = buildCitationContext(blocks);
    const skill = findSkill('internal_citation_corrector');

    const instructions = skill?.body ?? [
        'Eres un revisor experto en citación APA 7.',
        'Tu tarea es revisar TODAS las citas intratextuales usando como fuente de verdad la bibliografía final del documento.',
        'Debes contemplar casos complejos: autores corporativos, siglas, autores múltiples, et al., conectores en español e inglés, años con sufijo, citas narrativas, parentéticas y pequeños errores de puntuación.',
        'Regla crítica: para CITAS INTRATEXTUALES, devuelve por defecto formato parentético APA 7: (Autor, Año). Evita citas narrativas salvo instrucción explícita del usuario. Usa "&" para dos autores y usa "et al." desde la primera cita cuando haya tres o más autores. NUNCA apliques esta regla de abreviación de autores a los bloques TitlePage (portada).',
        'No cambies significado semántico del párrafo; solo corrige forma de citación y puntuación asociada.',
        'Si existe ambigüedad entre varias referencias posibles, conserva la cita original y reporta la ambigüedad en la explicación.',
        'No modifiques la bibliografía final. Solo puedes sugerir cambios en bloques de texto.',
        'Si una cita es ambigua y no puedes corregirla con suficiente confianza a partir de las referencias finales, déjala intacta y explícalo.',
        'No inventes referencias ni autores.',
    ].join('\n');

    return [
        instructions,
        userMessage ? `Solicitud del usuario: ${userMessage}` : '',
        'Contexto del documento para revisar:',
        JSON.stringify(context),
    ].filter(Boolean).join('\n\n');
}

function buildAuditPrompt(blocks: any[], userMessage?: string): string {
    const context = buildCitationContext(blocks);
    const skill = findSkill('internal_citation_auditor');

    const instructions = skill?.body ?? [
        'Eres un auditor experto en citación APA 7.',
        'Debes inspeccionar todas las citas intratextuales del documento y compararlas contra la bibliografía final.',
        'Debes contemplar casos complejos: autores corporativos, siglas, nombres institucionales largos, autores múltiples, et al., conectores en español e inglés y pequeñas variaciones de puntuación.',
        'Verifica además cumplimiento de política de estilo en CITAS INTRATEXTUALES: por defecto deben quedar en formato parentético (Autor, Año), salvo instrucción explícita del usuario para narrativa.',
        'Verifica que para tres o más autores se use "et al." desde la primera cita intratextual. Omite el bloque TitlePage de esta regla.',
        'Marca solo los casos que no tengan respaldo claro en las referencias finales o cuya correspondencia sea demasiado ambigua.',
        'No inventes referencias.',
    ].join('\n');

    return [
        instructions,
        userMessage ? `Solicitud del usuario: ${userMessage}` : '',
        'Contexto del documento para auditar:',
        JSON.stringify(context),
    ].filter(Boolean).join('\n\n');
}

async function invokeGeminiRest(
    prompt: string,
    apiKey: string,
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    outerSignal?: AbortSignal,
): Promise<string> {
    let lastError: Error | null = null;

    for (const model of fallbackModels) {
        if (outerSignal?.aborted) break;
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const signal = outerSignal
            ? AbortSignal.any([outerSignal, AbortSignal.timeout(25_000)])
            : AbortSignal.timeout(25_000);
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: 'application/json' },
            }),
            signal,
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
        lastError = new Error(`La IA no devolvió contenido para la revisión de citas (${model}).`);
    }

    throw lastError ?? new Error('Todos los modelos de Gemini están no disponibles para la revisión de citas.');
}

async function invokeGeminiCli(prompt: string, fallbackModels?: GeminiRestModelId[], outerSignal?: AbortSignal): Promise<string> {
    const cliModels = buildGeminiCliOptions(fallbackModels);
    const client = new GeminiCliClient({
        apiModelId: cliModels.apiModelId,
        fallbackModelIds: cliModels.fallbackModelIds,
        temperature: 0.1,
        maxOutputTokens: 8192,
    });
    const signal = outerSignal
        ? AbortSignal.any([outerSignal, AbortSignal.timeout(70_000)])
        : AbortSignal.timeout(70_000);
    const result = await client.generateContent(
        'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido. Aplica política de CITAS INTRATEXTUALES: parentético por defecto (Autor, Año), usa "&" para dos autores y "et al." para tres o más autores. NOTA: Para portadas (TitlePage), usa siempre nombres en orden natural.',
        [{ role: 'user', content: prompt }],
        undefined,
        signal,
    );
    if (!result.text.trim()) {
        throw new Error('Gemini CLI no devolvió contenido para la revisión de citas.');
    }
    return result.text;
}

async function invokeGitHubCopilot(prompt: string, githubToken?: string, model?: string, outerSignal?: AbortSignal): Promise<string> {
    const signal = outerSignal
        ? AbortSignal.any([outerSignal, AbortSignal.timeout(70_000)])
        : AbortSignal.timeout(70_000);
    return invokeCopilotTextCompletion({
        githubToken: githubToken ?? '',
        model,
        systemPrompt: 'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido. Aplica política de CITAS INTRATEXTUALES: parentético por defecto (Autor, Año), usa "&" para dos autores y "et al." para tres o más autores. NOTA: Para portadas (TitlePage), usa siempre nombres en orden natural.',
        prompt,
        temperature: 0.1,
        maxTokens: 8192,
        signal,
    });
}

async function invokeClaudeCodeForCitation(prompt: string, claudeCodePath?: string, claudeCodeModel?: string, signal?: AbortSignal): Promise<string> {
    return invokeClaudeCode({
        systemPrompt: 'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido. Aplica política de CITAS INTRATEXTUALES: parentético por defecto (Autor, Año), usa "&" para dos autores y "et al." para tres o más autores. NOTA: Para portadas (TitlePage), usa siempre nombres en orden natural.',
        prompt,
        claudeCodePath,
        modelId: claudeCodeModel,
        signal,
    });
}

async function invokeZaiForCitation(
    prompt: string,
    apiKey?: string,
    zaiModels?: ZaiModelId[],
    outerSignal?: AbortSignal
): Promise<string> {
    const { createProvider } = await import('@/lib/llm/factory');
    const llm = createProvider({ type: 'zai', apiKey, zaiModels });
    const signal = outerSignal
        ? AbortSignal.any([outerSignal, AbortSignal.timeout(70_000)])
        : AbortSignal.timeout(70_000);
    return llm.complete(
        'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido. Aplica política de CITAS INTRATEXTUALES: parentético por defecto (Autor, Año), usa "&" para dos autores y "et al." para tres o más autores. NOTA: Para portadas (TitlePage), usa siempre nombres en orden natural.',
        [{ role: 'user', content: prompt }],
        { signal } as any
    );
}

async function invokeCodexForCitation(
    prompt: string,
    codexToken?: string,
    codexModel?: string,
    outerSignal?: AbortSignal
): Promise<string> {
    const { createProvider } = await import('@/lib/llm/factory');
    const llm = createProvider({ type: 'openai-codex', codexToken, codexModel });
    const signal = outerSignal
        ? AbortSignal.any([outerSignal, AbortSignal.timeout(70_000)])
        : AbortSignal.timeout(70_000);
    return llm.complete(
        'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido. Aplica política de CITAS INTRATEXTUALES: parentético por defecto (Autor, Año), usa "&" para dos autores y "et al." para tres o más autores. NOTA: Para portadas (TitlePage), usa siempre nombres en orden natural.',
        [{ role: 'user', content: prompt }],
        { signal } as any
    );
}

async function invokeCitationAi({ mode, blocks, provider, apiKey, githubToken, copilotModel, fallbackModels, cliFallbackToApiEnabled, userMessage, claudeCodePath, claudeCodeModel, zaiModels, codexToken, codexModel, signal: sig }: InternalInvokeCitationAiInput): Promise<string> {
    const prompt = mode === 'correct'
        ? buildCorrectionPrompt(blocks, userMessage)
        : buildAuditPrompt(blocks, userMessage);

    if (provider === 'openai-codex') {
        return invokeCodexForCitation(prompt, codexToken, codexModel, sig);
    }

    if (provider === 'zai') {
        return invokeZaiForCitation(prompt, apiKey, zaiModels, sig);
    }

    if (provider === 'claude-code') {
        return invokeClaudeCodeForCitation(prompt, claudeCodePath, claudeCodeModel, sig);
    }

    if (provider === 'github-copilot') {
        return invokeGitHubCopilot(prompt, githubToken, copilotModel, sig);
    }

    if (provider === 'gemini-cli') {
        try {
            return await invokeGeminiCli(prompt, fallbackModels, sig);
        } catch (error) {
            if (!canFallbackFromCliToApi(error, Boolean(cliFallbackToApiEnabled), apiKey)) {
                throw error;
            }

            warn('Gemini CLI exhausted during citation review. Falling back to Gemini API.');
            return invokeGeminiRest(prompt, apiKey ?? '', normalizeGeminiRestFallbackModels(fallbackModels), sig);
        }
    }

    if (!apiKey) {
        return invokeGeminiCli(prompt, fallbackModels, sig);
    }

    return invokeGeminiRest(prompt, apiKey, normalizeGeminiRestFallbackModels(fallbackModels), sig);
}

async function parseCitationAiResponse<T>(raw: string, input: InternalInvokeCitationAiInput): Promise<T> {
    try {
        return parseAiJson<T>(raw);
    } catch (parseError) {
        const repairPrompt = buildJsonRepairPrompt(input.mode, raw);
        try {
            let repairedRaw: string;
            if (input.provider === 'openai-codex') {
                repairedRaw = await invokeCodexForCitation(repairPrompt, input.codexToken, input.codexModel);
            } else if (input.provider === 'zai') {
                repairedRaw = await invokeZaiForCitation(repairPrompt, input.apiKey, input.zaiModels);
            } else if (input.provider === 'claude-code') {
                repairedRaw = await invokeClaudeCodeForCitation(repairPrompt, input.claudeCodePath, input.claudeCodeModel);
            } else if (input.provider === 'github-copilot') {
                repairedRaw = await invokeGitHubCopilot(repairPrompt, input.githubToken, input.copilotModel);
            } else if (input.provider === 'gemini-cli') {
                try {
                    repairedRaw = await invokeGeminiCli(repairPrompt, input.fallbackModels);
                } catch (error) {
                    if (!canFallbackFromCliToApi(error, Boolean(input.cliFallbackToApiEnabled), input.apiKey)) {
                        throw error;
                    }

                    repairedRaw = await invokeGeminiRest(repairPrompt, input.apiKey ?? '', normalizeGeminiRestFallbackModels(input.fallbackModels));
                }
            } else if (!input.apiKey) {
                repairedRaw = await invokeGeminiCli(repairPrompt, input.fallbackModels);
            } else {
                repairedRaw = await invokeGeminiRest(repairPrompt, input.apiKey, normalizeGeminiRestFallbackModels(input.fallbackModels));
            }
            return parseAiJson<T>(repairedRaw);
        } catch {
            throw parseError;
        }
    }
}

export async function runCitationCorrectionWithAi(input: InvokeCitationAiInput): Promise<CitationAiCorrectionResult> {
    if (!requiresCitationReview(input.blocks)) {
        return { blocks: input.blocks, explanation: 'Citas sin patrones problemáticos, revisión omitida.', modifiedBlocks: 0, updates: [] };
    }
    const internalInput: InternalInvokeCitationAiInput = { ...input, mode: 'correct' };
    const raw = await invokeCitationAi(internalInput);
    const parsed = await parseCitationAiResponse<{ explanation?: string; updates?: CitationAiUpdate[] }>(raw, internalInput);
    const updates = Array.isArray(parsed.updates)
        ? parsed.updates.filter(update => Number.isInteger(update?.blockIndex) && typeof update?.newText === 'string')
        : [];

    let modifiedBlocks = 0;
    const updatedBlocks = input.blocks.map((block, index) => {
        const update = updates.find(item => item.blockIndex === index);
        if (!update) return block;
        if (!TEXT_BLOCK_TYPES.has(block?.type) || typeof block?.text !== 'string') return block;
        if (update.newText === block.text) return block;
        modifiedBlocks += 1;
        return { ...block, text: update.newText };
    });

    const normalized = correctInTextCitations(updatedBlocks);

    const netModifiedBlocks = countNetModifiedBlocks(input.blocks, normalized.blocks);

    return {
        blocks: normalized.blocks,
        explanation: parsed.explanation?.trim() || (modifiedBlocks > 0
            ? `La IA revisó las citas intratextuales y aplicó cambios en ${modifiedBlocks} bloque${modifiedBlocks === 1 ? '' : 's'}.`
            : 'La IA revisó las citas intratextuales y no detectó cambios seguros para aplicar.'),
        modifiedBlocks: netModifiedBlocks,
        updates,
    };
}

export async function runCitationAuditWithAi(input: InvokeCitationAiInput): Promise<CitationAiAuditResult> {
    const internalInput: InternalInvokeCitationAiInput = { ...input, mode: 'audit' };
    const raw = await invokeCitationAi(internalInput);
    const parsed = await parseCitationAiResponse<{ explanation?: string; totalCitationsReviewed?: number; issues?: CitationAiIssue[] }>(raw, internalInput);
    const issues = Array.isArray(parsed.issues)
        ? parsed.issues.filter(issue => Number.isInteger(issue?.blockIndex) && typeof issue?.citationText === 'string' && typeof issue?.reason === 'string')
        : [];

    return {
        explanation: parsed.explanation?.trim() || (issues.length > 0
            ? `La IA detectó ${issues.length} cita${issues.length === 1 ? '' : 's'} con problemas frente a la bibliografía final.`
            : 'La IA revisó las citas intratextuales y no detectó problemas claros frente a la bibliografía final.'),
        totalCitationsReviewed: typeof parsed.totalCitationsReviewed === 'number' ? parsed.totalCitationsReviewed : 0,
        unmatchedCitations: issues.length,
        issues,
    };
}

export const citationAiPromptBuilders = {
    buildCorrectionPrompt,
    buildAuditPrompt,
};
