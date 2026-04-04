import { jsonrepair } from 'jsonrepair';
import { GeminiCliClient } from '@/lib/gemini-cli';
import type { GeminiCliModelId } from '@/lib/gemini-cli/types';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import { invokeCopilotTextCompletion } from '@/lib/githubCopilot';
import { invokeClaudeCode } from '@/lib/claude-code';
import { warn } from '@/lib/logger';
import { findSkill } from './skills';
import { auditInTextCitations } from './citationCorrection';
import { requiresReferenceReview } from './referenceReview';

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
        apiModelId: normalized[0] as unknown as GeminiCliModelId,
        fallbackModelIds: normalized.slice(1) as unknown as GeminiCliModelId[],
    };
}

function canFallbackFromCliToApi(error: unknown, enabled: boolean, apiKey?: string): boolean {
    if (!enabled) return false;
    if (!(apiKey?.trim() || process.env.GEMINI_API_KEY)) return false;

    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '');
    return status === 429 || status === 503 || /rate.?limit|resource_exhausted|unavailable|cooling down|enfriamiento/i.test(message);
}

type InvokeReferenceAiInput = {
    blocks: any[];
    provider?: string;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    userMessage?: string;
    lookupContext?: string;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    zaiModels?: ZaiModelId[];
    codexToken?: string;
    codexModel?: string;
    signal?: AbortSignal;
};

type ReferenceAiUpdate = {
    blockIndex: number;
    newText: string;
    metadata?: Record<string, unknown>;
    reason?: string;
};

export type ReferenceAiCorrectionResult = {
    blocks: any[];
    explanation: string;
    modifiedBlocks: number;
    updates: ReferenceAiUpdate[];
};

function normalizeReferenceAuthorMetadata(author?: string): string | undefined {
    if (!author) return author;
    return author
        .replace(/\s+&\s+/g, ', ')
        .replace(/\s+y\s+/gi, ', ')
        .replace(/\s+and\s+/gi, ', ')
        .replace(/\s*,\s*,+/g, ', ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/,\s*$/, '');
}

function normalizeReferenceTextOutput(text?: string): string | undefined {
    if (!text) return text;

    const yearMatch = text.match(/\(\s*(?:n\.d\.|\d{4}[a-z]?)\s*\)/i);
    if (!yearMatch || yearMatch.index === undefined) {
        return text.replace(/\s+/g, ' ').trim();
    }

    const authorSegment = text.slice(0, yearMatch.index)
        .replace(/,\s*y\s+/gi, ', & ')
        .replace(/,\s*and\s+/gi, ', & ')
        .replace(/\s*&\s*/g, ' & ')
        .replace(/\s+/g, ' ')
        .trimEnd();
    const remainder = text.slice(yearMatch.index).replace(/\s+/g, ' ').trimStart();

    return `${authorSegment} ${remainder}`.trim();
}

function buildReferenceContext(blocks: any[]) {
    const title = blocks.find(block => ['TitlePage', 'Title', 'Heading1'].includes(block?.type));
    const introParagraphs = blocks
        .filter(block => block?.type === 'Paragraph' && typeof block?.text === 'string')
        .slice(0, 3)
        .map((block, index) => ({ blockIndex: index, text: block.text }));
    const references = blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => block?.type === 'Reference')
        .filter(({ block }) => requiresReferenceReview(block?.metadata ?? {}))
        .map(({ block, index }) => ({
            blockIndex: index,
            text: String(block.text ?? ''),
            // Solo campos necesarios para la corrección — omitir metadata voluminosa
            metadata: block?.metadata && typeof block.metadata === 'object' ? {
                type: block.metadata.type,
                author: block.metadata.author,
                year: block.metadata.year,
                title: block.metadata.title,
                publisher: block.metadata.publisher,
                journal: block.metadata.journal,
                url: block.metadata.url,
                doi: block.metadata.doi,
                volume: block.metadata.volume,
            } : undefined,
        }));

    return {
        title: title?.metadata?.title ?? title?.text ?? '',
        introParagraphs,
        references,
    };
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
        throw new Error('La IA no devolvió un objeto JSON válido para la revisión de referencias.');
    }
    return cleaned.slice(start, end + 1);
}

function parseAiJson<T>(raw: string): T {
    return JSON.parse(jsonrepair(extractJsonObject(raw))) as T;
}

function buildExpectedJsonShape(): string {
    return [
        '{',
        '  "explanation": "resumen breve en español",',
        '  "updates": [',
        '    {',
        '      "blockIndex": 10,',
        '      "newText": "Apellido, A. A. (2023). Título. Editorial.",',
        '      "metadata": { "type": "Book", "author": "Apellido, A. A.", "year": "2023", "title": "Título", "publisher": "Editorial" },',
        '      "reason": "qué corregiste"',
        '    }',
        '  ]',
        '}',
    ].join('\n');
}

function buildRepairPrompt(rawResponse: string): string {
    return [
        'Convierte la siguiente respuesta en un objeto JSON válido y nada más.',
        'No añadas comentarios, explicaciones, markdown ni bloques de código.',
        'Respeta exactamente esta forma esperada:',
        buildExpectedJsonShape(),
        'Respuesta original a reparar:',
        rawResponse,
    ].join('\n\n');
}

function buildReferenceCorrectionPrompt(blocks: any[], userMessage?: string, lookupContext?: string): string {
    const context = buildReferenceContext(blocks);
    const skill = findSkill('internal_reference_corrector');

    const instructions = skill?.body ?? [
        'Eres un editor experto en referencias APA 7.',
        'Debes corregir la lista final de referencias del documento usando APA 7.',
        'Corrige puntuación, orden de elementos, uso de cursivas, capitalización, metadatos y consistencia entre texto y metadata.',
        'Regla crítica: si metadata.author contiene varios autores personales, devuélvelo en forma canónica para procesamiento interno, por ejemplo "Laudon, K. C., Traver, C. G."; no uses "y" ni "&" dentro de metadata.author.',
        'No toques bloques que no sean Reference.',
        'No elimines ni vacíes referencias que todavía estén citadas en el texto del documento.',
        'No inventes URLs, DOIs, autores ni años que no estén sustentados por el propio bloque o sus metadatos.',
        'Si una referencia está incompleta y no puedes completarla con confianza, mejora solo lo seguro y explícalo.',
        'Títulos de artículos, capítulos y libros en sentence case (solo primera palabra y nombres propios en mayúscula). Los nombres de revistas sí van en Title Case.',
        'DOIs siempre como URL completa: https://doi.org/10.xxxx/xxxxx. Nunca como "doi: 10.xxx" ni otro formato abreviado.',
        'Ordena la lista de referencias alfabéticamente por apellido del primer autor. Si coincide autor, ordena por año (más antiguo primero). Si coinciden autor y año, ordena por título.',
    ].join('\n');

    return [
        instructions,
        userMessage ? `Solicitud del usuario: ${userMessage}` : '',
        lookupContext ? `Contexto externo verificado:\n${lookupContext}` : '',
        'Contexto del documento:',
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
        lastError = new Error(`La IA no devolvió contenido para la revisión de referencias (${model}).`);
    }

    throw lastError ?? new Error('Todos los modelos de Gemini están no disponibles para la revisión de referencias.');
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
        'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido.',
        [{ role: 'user', content: prompt }],
        undefined,
        signal,
    );
    if (!result.text.trim()) {
        throw new Error('Gemini CLI no devolvió contenido para la revisión de referencias.');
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
        systemPrompt: 'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido.',
        prompt,
        temperature: 0.1,
        maxTokens: 8192,
        signal,
    });
}

async function invokeClaudeCodeForReference(prompt: string, claudeCodePath?: string, claudeCodeModel?: string, signal?: AbortSignal): Promise<string> {
    return invokeClaudeCode({
        systemPrompt: 'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido.',
        prompt,
        claudeCodePath,
        modelId: claudeCodeModel,
        signal,
    });
}

async function invokeZaiForReference(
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
        'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido.',
        [{ role: 'user', content: prompt }],
        { signal } as any
    );
}

async function invokeCodexForReference(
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
        'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido.',
        [{ role: 'user', content: prompt }],
        { signal } as any
    );
}

async function invokeReferenceAi(input: InvokeReferenceAiInput): Promise<string> {
    const prompt = buildReferenceCorrectionPrompt(input.blocks, input.userMessage, input.lookupContext);
    const sig = input.signal;
    if (input.provider === 'openai-codex') {
        return invokeCodexForReference(prompt, input.codexToken, input.codexModel, sig);
    }
    if (input.provider === 'zai') {
        return invokeZaiForReference(prompt, input.apiKey, input.zaiModels, sig);
    }
    if (input.provider === 'claude-code') {
        return invokeClaudeCodeForReference(prompt, input.claudeCodePath, input.claudeCodeModel, sig);
    }
    if (input.provider === 'github-copilot') {
        return invokeGitHubCopilot(prompt, input.githubToken, input.copilotModel, sig);
    }
    if (input.provider === 'gemini-cli') {
        try {
            return await invokeGeminiCli(prompt, input.fallbackModels, sig);
        } catch (error) {
            if (!canFallbackFromCliToApi(error, Boolean(input.cliFallbackToApiEnabled), input.apiKey)) {
                throw error;
            }

            warn('Gemini CLI exhausted during reference review. Falling back to Gemini API.');
            return invokeGeminiRest(prompt, input.apiKey ?? '', normalizeGeminiRestFallbackModels(input.fallbackModels), sig);
        }
    }

    if (!input.apiKey) {
        return invokeGeminiCli(prompt, input.fallbackModels, sig);
    }
    return invokeGeminiRest(prompt, input.apiKey, normalizeGeminiRestFallbackModels(input.fallbackModels), sig);
}

async function parseReferenceAiResponse<T>(raw: string, input: InvokeReferenceAiInput): Promise<T> {
    try {
        return parseAiJson<T>(raw);
    } catch (parseError) {
        const repairPrompt = buildRepairPrompt(raw);
        try {
            let repairedRaw: string;
            const sig = input.signal;
            if (input.provider === 'openai-codex') {
                repairedRaw = await invokeCodexForReference(repairPrompt, input.codexToken, input.codexModel, sig);
            } else if (input.provider === 'zai') {
                repairedRaw = await invokeZaiForReference(repairPrompt, input.apiKey, input.zaiModels, sig);
            } else if (input.provider === 'claude-code') {
                repairedRaw = await invokeClaudeCodeForReference(repairPrompt, input.claudeCodePath, input.claudeCodeModel, sig);
            } else if (input.provider === 'github-copilot') {
                repairedRaw = await invokeGitHubCopilot(repairPrompt, input.githubToken, input.copilotModel, sig);
            } else if (input.provider === 'gemini-cli') {
                try {
                    repairedRaw = await invokeGeminiCli(repairPrompt, input.fallbackModels, sig);
                } catch (error) {
                    if (!canFallbackFromCliToApi(error, Boolean(input.cliFallbackToApiEnabled), input.apiKey)) {
                        throw error;
                    }

                    repairedRaw = await invokeGeminiRest(repairPrompt, input.apiKey ?? '', normalizeGeminiRestFallbackModels(input.fallbackModels), sig);
                }
            } else if (!input.apiKey) {
                repairedRaw = await invokeGeminiCli(repairPrompt, input.fallbackModels, sig);
            } else {
                repairedRaw = await invokeGeminiRest(repairPrompt, input.apiKey, normalizeGeminiRestFallbackModels(input.fallbackModels), sig);
            }
            return parseAiJson<T>(repairedRaw);
        } catch {
            throw parseError;
        }
    }
}

export async function runReferenceCorrectionWithAi(input: InvokeReferenceAiInput): Promise<ReferenceAiCorrectionResult> {
    const referencesNeedingReview = input.blocks.filter(b => b?.type === 'Reference' && requiresReferenceReview(b?.metadata ?? {}));
    if (referencesNeedingReview.length === 0) {
        return { blocks: input.blocks, explanation: 'Todas las referencias ya cumplen los requisitos APA 7.', modifiedBlocks: 0, updates: [] };
    }

    const raw = await invokeReferenceAi(input);
    const parsed = await parseReferenceAiResponse<{ explanation?: string; updates?: ReferenceAiUpdate[] }>(raw, input);
    const updates = Array.isArray(parsed.updates)
        ? parsed.updates.filter(update => Number.isInteger(update?.blockIndex) && typeof update?.newText === 'string')
        : [];

    let modifiedBlocks = 0;
    const updatedBlocks = input.blocks.map((block, index) => {
        const update = updates.find(item => item.blockIndex === index);
        if (!update) return block;
        if (block?.type !== 'Reference') return block;

        const nextText = normalizeReferenceTextOutput(update.newText) ?? update.newText;
        const nextMetadata = update.metadata && typeof update.metadata === 'object'
            ? {
                ...(block.metadata ?? {}),
                ...update.metadata,
                author: normalizeReferenceAuthorMetadata(String((update.metadata as Record<string, unknown>).author ?? (block.metadata ?? {}).author ?? '')),
            }
            : block.metadata;

        const changed = nextText !== block.text || JSON.stringify(nextMetadata ?? {}) !== JSON.stringify(block.metadata ?? {});
        if (!changed) return block;

        modifiedBlocks += 1;
        return { ...block, text: nextText, metadata: nextMetadata };
    });

    if (modifiedBlocks > 0) {
        const beforeAudit = auditInTextCitations(input.blocks);
        const afterAudit = auditInTextCitations(updatedBlocks);

        const orphanedCitationsIncreased = afterAudit.unmatchedCitations > beforeAudit.unmatchedCitations;
        if (orphanedCitationsIncreased) {
            return {
                blocks: input.blocks,
                explanation: [
                    'Se detectó riesgo de eliminar o alterar referencias que aún respaldan citas del texto.',
                    `Citas huérfanas antes: ${beforeAudit.unmatchedCitations}. Después: ${afterAudit.unmatchedCitations}.`,
                    'Apliqué un rollback conservador para evitar pérdida de respaldo bibliográfico.',
                ].join(' '),
                modifiedBlocks: 0,
                updates: [],
            };
        }
    }

    return {
        blocks: updatedBlocks,
        explanation: parsed.explanation?.trim() || (modifiedBlocks > 0
            ? `La IA corrigió ${modifiedBlocks} referencia${modifiedBlocks === 1 ? '' : 's'} según APA 7.`
            : 'La IA revisó las referencias y no detectó cambios seguros para aplicar.'),
        modifiedBlocks,
        updates,
    };
}
