import { serverApiKey } from '@/lib/billing/meter';
import {
    jsonSchema,
    streamText,
    type ModelMessage,
    type ToolChoice,
    type ToolSet,
} from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

import { info, warn } from '../../logger';
import { messageImages } from '@/lib/media/messageImages';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';
import { readSseData } from '../streaming';
import {
    DEEPSEEK_DEFAULT_MODEL,
    DEEPSEEK_MODEL_OPTIONS as CURRENT_DEEPSEEK_MODEL_OPTIONS,
    normalizeDeepSeekModelId,
    type DeepSeekModelId as CurrentDeepSeekModelId,
} from '../modelCatalog';

// ── Raw DeepSeek API helpers ────────────────────────────────────────────────
// The @ai-sdk/openai-compatible adapter cannot inject `reasoning_content` into
// individual assistant messages (it is not a standard OpenAI field).
// When prior turns contain reasoning_content we bypass the ai-sdk and POST
// directly to the DeepSeek API so we have full control over the payload.

interface RawDeepSeekMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string | null | Array<
        { type: 'text'; text: string } |
        { type: 'image_url'; image_url: { url: string } }
    >;
    reasoning_content?: string;
    tool_calls?: Array<{
        id: string;
        type: 'function';
        function: { name: string; arguments: string };
    }>;
    tool_call_id?: string;
    name?: string;
}

function buildRawDeepSeekMessages(
    system: string,
    messages: LLMMessage[],
    preserveReasoningContent: boolean,
    images?: LLMStreamOptions['images'],
): RawDeepSeekMessage[] {
    const result: RawDeepSeekMessage[] = [];
    if (system.trim()) result.push({ role: 'system', content: system.trim() });

    // Track pending tool_calls so we can pair tool results with their call ids
    const pendingCallIds: string[] = [];

    const lastUserIdx = messages.findLastIndex(msg => msg.role === 'user'
        && !msg.parts?.some((part: any) => part.functionResponse));
    for (const [index, msg] of messages.entries()) {
        if (msg.parts && msg.parts.length > 0) {
            const rawParts = msg.parts as any[];

            // Gather function calls
            const toolCalls = rawParts
                .filter(p => p.functionCall)
                .map((p, idx) => ({
                    id: p.functionCall.id ?? `call_raw_${result.length}_${idx}`,
                    type: 'function' as const,
                    function: {
                        name: String(p.functionCall.name ?? ''),
                        arguments: JSON.stringify(p.functionCall.args ?? {}),
                    },
                }));

            // Gather function responses
            const responsesParts = rawParts.filter(p => p.functionResponse);

            if (toolCalls.length > 0) {
                // Extract reasoning_content if stored
                const reasoningPart = rawParts.find(p => typeof p.reasoningContent === 'string');
                const assistantMsg: RawDeepSeekMessage = {
                    role: 'assistant',
                    content: msg.content || null,
                    tool_calls: toolCalls,
                };
                if (preserveReasoningContent) {
                    assistantMsg.reasoning_content = typeof reasoningPart?.reasoningContent === 'string'
                        ? reasoningPart.reasoningContent
                        : '';
                }
                result.push(assistantMsg);
                pendingCallIds.push(...toolCalls.map(tc => tc.id));
            }

            for (let i = 0; i < responsesParts.length; i++) {
                const p = responsesParts[i];
                const pendingId = pendingCallIds.shift();
                const callId = p.functionResponse?.id ?? pendingId ?? `call_raw_fallback_${i}`;
                const content = typeof p.functionResponse?.response?.result === 'string'
                    ? p.functionResponse.response.result
                    : JSON.stringify(p.functionResponse?.response?.result ?? '');
                result.push({
                    role: 'tool',
                    content,
                    tool_call_id: callId,
                    name: String(p.functionResponse?.name ?? 'unknown_tool'),
                });
            }
            if (toolCalls.length || responsesParts.length) continue;
        }

        if (msg.role === 'tool') {
            const pendingId = pendingCallIds.shift();
            const callId = msg.tool_call_id ?? pendingId ?? 'call_unknown';
            result.push({ role: 'tool', content: String(msg.content ?? ''), tool_call_id: callId });
            continue;
        }

        const content = String(msg.content ?? '');
        if (!content.trim() && msg.role === 'assistant') continue;
        const rawMessage: RawDeepSeekMessage = { role: msg.role as RawDeepSeekMessage['role'], content };
        const turnImages = [...messageImages(msg), ...(index === lastUserIdx ? images ?? [] : [])];
        if (turnImages.length) {
            rawMessage.content = [
                { type: 'text', text: content },
                ...turnImages.map(image => ({
                    type: 'image_url' as const,
                    image_url: { url: `data:${image.mimeType};base64,${image.data}` },
                })),
            ];
        }
        if (preserveReasoningContent && msg.role === 'assistant') {
            const reasoningPart = Array.isArray(msg.parts)
                ? (msg.parts as any[]).find(p => typeof p.reasoningContent === 'string')
                : undefined;
            rawMessage.reasoning_content = typeof reasoningPart?.reasoningContent === 'string'
                ? reasoningPart.reasoningContent
                : '';
        }
        result.push(rawMessage);
    }

    return result;
}

/** 429 (rate limit), 500/502/503 (busy) and 504 are worth retrying. */
const DEEPSEEK_TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);
const DEEPSEEK_ATTEMPTS = 3;
const DEEPSEEK_RETRY_BASE_MS = 1000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')); }, { once: true });
    });
}

export async function deepSeekResponseError(response: Response): Promise<Error> {
    const text = await response.text().catch(() => '');
    let detail = text;
    try { detail = JSON.parse(text)?.error?.message ?? text; } catch { /* plain text body */ }
    const messages: Record<number, string> = {
        401: 'La API key de DeepSeek no es válida. Revísala en Configuración.',
        402: 'Tu cuenta de DeepSeek no tiene saldo suficiente. Recárgala en platform.deepseek.com.',
        429: 'DeepSeek está limitando las peticiones en este momento. Inténtalo de nuevo en unos segundos.',
        503: 'DeepSeek está saturado en este momento. Inténtalo de nuevo en unos minutos.',
    };
    const err: any = new Error(messages[response.status] ?? `DeepSeek rechazó la petición (${response.status}): ${detail || 'sin detalle'}`);
    err.status = response.status;
    return err;
}

function rawToolsPayload(tools: unknown[] | undefined): object[] | undefined {
    if (!Array.isArray(tools) || tools.length === 0) return undefined;
    return tools.map((rawTool: any) => ({
        type: 'function',
        function: {
            name: String(rawTool.name ?? rawTool.function?.name ?? ''),
            description: String(rawTool.description ?? rawTool.function?.description ?? ''),
            parameters: rawTool.function?.parameters ?? rawTool.parameters ?? { type: 'object', properties: {} },
        },
    }));
}

async function* streamRawDeepSeek(params: {
    apiKey: string;
    apiModel: string;
    system: string;
    messages: LLMMessage[];
    images?: LLMStreamOptions['images'];
    tools?: unknown[];
    toolChoice?: unknown;
    maxTokens: number;
    signal?: AbortSignal;
    includeThoughts: boolean;
    preserveReasoningContent: boolean;
    thinkingBudget?: number;
}): AsyncGenerator<string> {
    const { apiKey, apiModel, system, messages, tools, maxTokens, signal, includeThoughts, preserveReasoningContent } = params;

    const rawMessages = buildRawDeepSeekMessages(system, messages, preserveReasoningContent, params.images);
    const rawTools = rawToolsPayload(tools);

    const body: Record<string, unknown> = {
        model: apiModel,
        messages: rawMessages,
        max_tokens: maxTokens,
        stream: true,
        stream_options: { include_usage: true },
        thinking: { type: preserveReasoningContent ? 'enabled' : 'disabled' },
    };
    if (preserveReasoningContent) {
        body.reasoning_effort = (params.thinkingBudget ?? 8192) <= 4096 ? 'low' : 'high';
    }
    if (rawTools && rawTools.length > 0) {
        body.tools = rawTools;
        const choice = convertToolChoiceToAiSdk(params.toolChoice);
        body.tool_choice = typeof choice === 'string' ? choice
            : choice?.type === 'tool' ? { type: 'function', function: { name: choice.toolName } } : 'auto';
    }

    // A busy or rate-limited API is retried with backoff before the response
    // starts streaming; other errors are reported in plain words.
    let response: Response | undefined;
    for (let attempt = 0; attempt < DEEPSEEK_ATTEMPTS; attempt++) {
        if (attempt > 0) await sleep(DEEPSEEK_RETRY_BASE_MS * 2 ** (attempt - 1), signal);
        response = await fetch(`${DEEPSEEK_BASE_URL}/v1/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(body),
            signal: signal ?? AbortSignal.timeout(600_000),
        });
        if (response.ok || !DEEPSEEK_TRANSIENT_STATUSES.has(response.status) || attempt === DEEPSEEK_ATTEMPTS - 1) break;
        warn(`[deepseek] la API respondió ${response.status} (intento ${attempt + 1}/${DEEPSEEK_ATTEMPTS}); reintentando`);
        await response.body?.cancel().catch(() => {});
    }

    if (!response!.ok) {
        throw await deepSeekResponseError(response!);
    }
    response = response!;

    if (!response.body) throw new Error('DeepSeek raw: no response body');
    const pendingToolCalls: Map<number, { id: string; name: string; args: string }> = new Map();
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheHitTokens = 0;
    let finished = false;
    for await (const data of readSseData(response.body)) {
        if (data === '[DONE]') { finished = true; break; }
        let chunk: any;
        try { chunk = JSON.parse(data); } catch { throw new Error('DeepSeek: evento de streaming inválido.'); }
        if (chunk.error) throw new Error(`DeepSeek: ${chunk.error.message ?? 'Error durante streaming'}`);
        // Usage (from stream_options)
        if (chunk.usage) {
            inputTokens = chunk.usage.prompt_tokens ?? inputTokens;
            outputTokens = chunk.usage.completion_tokens ?? outputTokens;
            if (chunk.usage.prompt_cache_hit_tokens) cacheHitTokens = chunk.usage.prompt_cache_hit_tokens;
        }

        const finishReason = chunk.choices?.[0]?.finish_reason;
        if (['length', 'content_filter', 'insufficient_system_resource'].includes(finishReason)) throw new Error(`DeepSeek: respuesta incompleta (${finishReason}).`);
        if (finishReason) finished = true;
        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;

        // Reasoning
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
            if (includeThoughts) yield `\x00THOUGHT\x00${delta.reasoning_content}`;
        }

        // Text
        if (typeof delta.content === 'string' && delta.content) {
            yield delta.content;
        }

        // Tool calls (streamed incrementally)
        if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0;
                if (!pendingToolCalls.has(idx)) {
                    pendingToolCalls.set(idx, {
                        id: tc.id ?? `call_stream_${idx}`,
                        name: tc.function?.name ?? '',
                        args: '',
                    });
                }
                const pending = pendingToolCalls.get(idx)!;
                if (tc.id) pending.id = tc.id;
                // name is only sent once in the first chunk — never concatenate
                if (tc.function?.name && !pending.name) pending.name = tc.function.name;
                // arguments ARE streamed across multiple chunks — always append
                if (tc.function?.arguments) pending.args += tc.function.arguments;
            }
        }

        // Finish
        if (finishReason === 'tool_calls' || (finishReason && pendingToolCalls.size > 0)) {
            for (const [, tc] of pendingToolCalls) {
                let parsedArgs: unknown = tc.args;
                try { parsedArgs = JSON.parse(tc.args); } catch { /* retain for repair */ }
                yield `\x00TOOL_CALL\x00${JSON.stringify({ id: tc.id, name: tc.name, args: parsedArgs })}\n`;
            }
            pendingToolCalls.clear();
        }
    }
    if (!finished) throw new Error('DeepSeek: stream incompleto.');
    for (const call of pendingToolCalls.values()) {
        let args: unknown = call.args;
        try { args = JSON.parse(call.args); } catch { /* preserve repairable arguments */ }
        yield `\x00TOOL_CALL\x00${JSON.stringify({ id: call.id, name: call.name, args })}\n`;
    }
    yield `\x00USAGE\x00${JSON.stringify({
        model: apiModel,
        usage: { promptTokenCount: inputTokens, candidatesTokenCount: outputTokens, totalTokenCount: inputTokens + outputTokens, cacheHitTokens },
    })}`;
}

export type DeepSeekModelId =
    | CurrentDeepSeekModelId
    | 'deepseek-v4-flash'
    | 'deepseek-chat'
    | 'deepseek-reasoner';

export { DEEPSEEK_DEFAULT_MODEL } from '../modelCatalog';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_DEFAULT_MAX_OUTPUT_TOKENS = 384_000;

interface DeepSeekModelInfo {
    name: string;
    apiModel: string;
    reasoning: boolean;
    contextWindow: number;
    maxOutput: number;
    supportsTools: boolean;
    supportsJsonOutput: boolean;
    supportsImages: boolean;
    deprecated?: boolean;
    deprecationDate?: string;
    replacement?: DeepSeekModelId;
    costPerMillionTokens?: {
        inputCacheHit?: number;
        inputCacheMiss: number;
        output: number;
    };
}

export const DEEPSEEK_MODEL_CATALOG: Record<DeepSeekModelId, DeepSeekModelInfo> = {
    'deepseek-flash': {
        name: 'DeepSeek V4.1 Flash',
        apiModel: 'deepseek-flash',
        reasoning: true,
        contextWindow: 1_048_576,
        maxOutput: 393216,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: true,
        // Tarifas pico; las horas valle cuestan la mitad.
        costPerMillionTokens: { inputCacheHit: 0.006, inputCacheMiss: 0.3, output: 1.2 },
    },
    'deepseek-v4-flash': {
        name: 'DeepSeek V4 Flash',
        apiModel: 'deepseek-v4-flash',
        reasoning: true,
        contextWindow: 1_048_576,
        maxOutput: 393216,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: true,
        deprecated: true,
        replacement: 'deepseek-flash',
        costPerMillionTokens: { inputCacheHit: 0.006, inputCacheMiss: 0.3, output: 1.2 },
    },
    'deepseek-v4-pro': {
        name: 'DeepSeek V4 Pro',
        apiModel: 'deepseek-v4-pro',
        reasoning: true,
        contextWindow: 1_048_576,
        maxOutput: 393216,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        costPerMillionTokens: { inputCacheHit: 0.044, inputCacheMiss: 1.32, output: 3.96 },
    },
    'deepseek-chat': {
        name: 'DeepSeek Chat (alias heredado de V4 Flash sin thinking)',
        apiModel: 'deepseek-chat',
        reasoning: false,
        contextWindow: 1_000_000,
        maxOutput: 384000,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        deprecated: true,
        deprecationDate: '2026-07-24',
        replacement: 'deepseek-flash',
        costPerMillionTokens: { inputCacheHit: 0.028, inputCacheMiss: 0.14, output: 0.28 },
    },
    'deepseek-reasoner': {
        name: 'DeepSeek Reasoner (alias heredado de V4 Flash con thinking)',
        apiModel: 'deepseek-reasoner',
        reasoning: true,
        contextWindow: 1_000_000,
        maxOutput: 384000,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        deprecated: true,
        deprecationDate: '2026-07-24',
        replacement: 'deepseek-flash',
        costPerMillionTokens: { inputCacheHit: 0.028, inputCacheMiss: 0.14, output: 0.28 },
    },
};

export const DEEPSEEK_MODEL_OPTIONS = [...CURRENT_DEEPSEEK_MODEL_OPTIONS] as DeepSeekModelId[];

export const DEEPSEEK_AI_SDK_MIGRATION_TARGET = {
    packageName: '@ai-sdk/openai-compatible',
    createProvider: 'createOpenAICompatible',
    baseURL: `${DEEPSEEK_BASE_URL}/v1`,
    reasoningField: 'reasoning_content',
} as const;

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function clampMaxOutputTokens(requested: unknown, modelInfo: DeepSeekModelInfo): number {
    const parsed = typeof requested === 'number' && Number.isFinite(requested)
        ? Math.trunc(requested)
        : DEEPSEEK_DEFAULT_MAX_OUTPUT_TOKENS;
    return Math.max(1, Math.min(parsed, modelInfo.maxOutput));
}

function normalizeAiSdkUsage(raw: any): Record<string, unknown> {
    return {
        promptTokenCount: Number(raw.inputTokens ?? raw.promptTokens ?? 0),
        candidatesTokenCount: Number(raw.outputTokens ?? raw.completionTokens ?? 0),
        totalTokenCount: Number(raw.totalTokens ?? 0),
        cacheHitTokens: Number(raw.promptTokensDetails?.cachedTokens ?? 0),
    };
}

function hasStoredReasoningContent(message: LLMMessage): boolean {
    return Array.isArray(message.parts)
        && (message.parts as any[]).some(p => typeof p.reasoningContent === 'string' && p.reasoningContent);
}

function shouldPreserveDeepSeekReasoningContent(
    modelInfo: DeepSeekModelInfo,
    options?: LLMStreamOptions,
): boolean {
    if (typeof options?.thinkingBudget === 'number' && options.thinkingBudget <= 0) return false;
    return modelInfo.reasoning || modelInfo.apiModel.startsWith('deepseek-v4-');
}

function buildAiSdkMessages(
    messages: LLMMessage[],
    images?: { data: string; mimeType: string }[],
    preserveReasoningContent: boolean = false,
): ModelMessage[] {
    const result: ModelMessage[] = [];
    const lastUserIdx = images?.length
        ? messages.findLastIndex(message => message.role === 'user'
            && !message.parts?.some((part: any) => part.functionResponse))
        : -1;
    let pendingToolCalls: Array<{ id: string; name: string }> = [];

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const isLastUserTurn = i === lastUserIdx && msg.role === 'user';

        if (msg.parts && msg.parts.length > 0) {
            const assistantContent: Array<{
                type: 'tool-call';
                toolCallId: string;
                toolName: string;
                input: unknown;
            }> = [];
            const toolContent: Array<{
                type: 'tool-result';
                toolCallId: string;
                toolName: string;
                output: { type: 'text'; value: string };
            }> = [];

            for (const part of msg.parts as any[]) {
                if (part.functionCall) {
                    const toolCallId = `call_${result.length}_${assistantContent.length}`;
                    const toolName = String(part.functionCall.name ?? '');
                    assistantContent.push({
                        type: 'tool-call',
                        toolCallId,
                        toolName,
                        input: part.functionCall.args ?? {},
                    });
                } else if (part.functionResponse) {
                    const pending = pendingToolCalls.shift();
                    const toolName = String(part.functionResponse.name ?? pending?.name ?? 'unknown_tool');
                    const responseContent = typeof part.functionResponse.response?.result === 'string'
                        ? part.functionResponse.response.result
                        : JSON.stringify(part.functionResponse.response?.result ?? '');
                    toolContent.push({
                        type: 'tool-result',
                        toolCallId: pending?.id ?? `call_${result.length}_fallback`,
                        toolName,
                        output: { type: 'text', value: responseContent },
                    });
                }
            }

            if (assistantContent.length > 0) {
                pendingToolCalls = assistantContent.map(part => ({ id: part.toolCallId, name: part.toolName }));
                // DeepSeek thinking mode: if the model emitted reasoning_content in this turn,
                // it must be sent back verbatim in the next request inside the assistant message.
                // We stored it in a { reasoningContent } part in route.ts (thoughtBuffer).
                const reasoningPart = (msg.parts as any[]).find(p => typeof p.reasoningContent === 'string');
                const assistantMsg: any = { role: 'assistant', content: assistantContent };
                if (preserveReasoningContent) {
                    assistantMsg.experimental_providerMetadata = {
                        openaiCompatible: {
                            reasoning_content: typeof reasoningPart?.reasoningContent === 'string'
                                ? reasoningPart.reasoningContent
                                : '',
                        },
                    };
                }
                result.push(assistantMsg);
            }
            if (toolContent.length > 0) {
                result.push({ role: 'tool', content: toolContent });
            }
            continue;
        }

        if (msg.role === 'tool') {
            result.push({
                role: 'tool',
                content: [{
                    type: 'tool-result',
                    toolCallId: msg.tool_call_id || 'call_unknown',
                    toolName: 'unknown_tool',
                    output: { type: 'text', value: msg.content },
                }],
            });
            continue;
        }

        const rawContent = String(msg.content ?? '');
        if (!rawContent.trim() && msg.role === 'assistant') continue;

        if (msg.role === 'assistant') {
            const assistantMsg: any = { role: 'assistant', content: rawContent };
            if (preserveReasoningContent) {
                assistantMsg.experimental_providerMetadata = {
                    openaiCompatible: { reasoning_content: '' },
                };
            }
            result.push(assistantMsg);
            continue;
        }

        const turnImages = [...messageImages(msg), ...(isLastUserTurn ? images ?? [] : [])];
        if (turnImages.length) {
            result.push({
                role: 'user',
                content: [
                    ...turnImages.map(image => ({
                        type: 'image' as const,
                        image: `data:${image.mimeType};base64,${image.data}`,
                    })),
                    ...(rawContent.trim() ? [{ type: 'text' as const, text: rawContent }] : []),
                ],
            } as ModelMessage);
        } else {
            result.push({ role: 'user', content: rawContent });
        }
    }

    return result;
}

function convertToolsToAiSdk(tools: unknown[] | undefined): ToolSet | undefined {
    if (!Array.isArray(tools) || tools.length === 0) return undefined;
    const result: ToolSet = {};

    for (const rawTool of tools) {
        const tool = rawTool as any;
        const name = String(tool.name ?? tool.function?.name ?? '').trim();
        if (!name) continue;
        const parameters = tool.function?.parameters ?? tool.parameters ?? { type: 'object', properties: {} };
        result[name] = {
            description: String(tool.description ?? tool.function?.description ?? ''),
            inputSchema: jsonSchema(parameters as any),
        } as ToolSet[string];
    }

    return Object.keys(result).length > 0 ? result : undefined;
}

function convertToolChoiceToAiSdk(toolChoice: unknown): ToolChoice<ToolSet> | undefined {
    if (toolChoice === undefined || toolChoice === null) return undefined;
    if (typeof toolChoice === 'string') {
        const normalized = toolChoice.toLowerCase();
        if (normalized === 'auto' || normalized === 'none' || normalized === 'required') return normalized;
        return undefined;
    }

    const tc = toolChoice as Record<string, unknown>;
    if (tc.mode) {
        const mode = String(tc.mode).toLowerCase();
        if (mode === 'auto') return 'auto';
        if (mode === 'none') return 'none';
        if (mode === 'required' || mode === 'any') {
            const allowed = tc.allowedFunctionNames as string[] | undefined;
            return allowed?.[0] ? { type: 'tool', toolName: allowed[0] } : 'required';
        }
    }
    if (tc.type === 'function' && typeof (tc.function as any)?.name === 'string') {
        return { type: 'tool', toolName: (tc.function as any).name };
    }
    if (tc.type === 'tool' && typeof tc.toolName === 'string') {
        return { type: 'tool', toolName: tc.toolName };
    }
    return undefined;
}

function parseToolInput(input: unknown): unknown {
    if (typeof input !== 'string') return input ?? {};
    try {
        return JSON.parse(input);
    } catch {
        return {};
    }
}

// ── Provider ───────────────────────────────────────────────────────────────────

export class DeepSeekProvider implements LLMProvider {
    private readonly model: DeepSeekModelId;

    constructor(
        private readonly apiKey?: string,
        model?: DeepSeekModelId,
    ) {
        this.model = model ? normalizeDeepSeekModelId(model) : DEEPSEEK_DEFAULT_MODEL;
    }

    getModel(): DeepSeekModelId {
        return this.model;
    }

    getModelInfo(): DeepSeekModelInfo {
        return DEEPSEEK_MODEL_CATALOG[this.model];
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const apiKey = this.apiKey?.trim() || serverApiKey('DEEPSEEK_API_KEY');
        if (!apiKey) {
            throw new Error(
                'DEEPSEEK_API_KEY no configurada. Añade tu API key de DeepSeek en Configuración o .env.local.',
            );
        }

        const includeThoughts = options?.includeThoughts !== false;
        const modelInfo = DEEPSEEK_MODEL_CATALOG[this.model];
        const hasImages = Boolean(options?.images?.length || messages.some(message => messageImages(message).length));
        if (hasImages && !modelInfo.supportsImages) {
            throw new Error(`DeepSeek: el modelo ${this.model} no soporta entrada de imágenes en la API actual. Usa Gemini/Z.AI para tareas con imágenes o elimina los adjuntos.`);
        }
        if (modelInfo.deprecated) {
            warn(`DeepSeek: ${this.model} es un alias heredado y será deprecado${modelInfo.deprecationDate ? ` el ${modelInfo.deprecationDate}` : ''}. Usa ${modelInfo.replacement ?? DEEPSEEK_DEFAULT_MODEL}.`);
        }

        const preserveReasoningContent = shouldPreserveDeepSeekReasoningContent(modelInfo, options);
        const requestMessages = buildAiSdkMessages(messages, hasImages ? options!.images : undefined, preserveReasoningContent);
        const aiSdkTools = modelInfo.supportsTools ? convertToolsToAiSdk(options?.tools) : undefined;
        const toolChoice = aiSdkTools ? convertToolChoiceToAiSdk(options?.toolChoice) : undefined;
        const provider = createOpenAICompatible({
            name: 'deepseek',
            apiKey,
            baseURL: DEEPSEEK_AI_SDK_MIGRATION_TARGET.baseURL,
            includeUsage: true,
        });
        const providerOptions: Record<string, unknown> = {};

        if (preserveReasoningContent) {
            providerOptions.deepseek = {
                thinking: { type: 'enabled' },
                reasoningEffort: (options?.thinkingBudget ?? 8192) <= 4096 ? 'low' : 'high',
            };
        } else if (typeof options?.thinkingBudget === 'number' && options.thinkingBudget <= 0) {
            providerOptions.deepseek = {
                thinking: { type: 'disabled' },
            };
        }

        // We always use raw fetch for reasoning-enabled models to avoid
        // compatibility issues with OpenAI-compatible adapter when streaming tool calls.
        const needsRawFetch = preserveReasoningContent || typeof options?.thinkingBudget === 'number' || messages.some(hasStoredReasoningContent);

        if (needsRawFetch) {
            info(`[deepseek-ai-sdk] stream() using raw fetch (reasoning_content round-trip) model=${this.model}`);
            yield* streamRawDeepSeek({
                apiKey,
                apiModel: modelInfo.apiModel,
                system,
                messages,
                images: options?.images,
                tools: options?.tools,
                toolChoice: options?.toolChoice,
                maxTokens: clampMaxOutputTokens(options?.maxOutputTokens, modelInfo),
                signal: options?.signal,
                includeThoughts,
                preserveReasoningContent,
                thinkingBudget: options?.thinkingBudget,
            });
            return;
        }

        info(`[deepseek-ai-sdk] stream() model=${this.model} apiModel=${modelInfo.apiModel} msgs=${requestMessages.length} hasTools=${Boolean(aiSdkTools)} toolCount=${aiSdkTools ? Object.keys(aiSdkTools).length : 0}`);

        const result = streamText({
            model: provider.chatModel(modelInfo.apiModel),
            system: system.trim() || undefined,
            messages: requestMessages,
            tools: aiSdkTools,
            toolChoice,
            maxOutputTokens: clampMaxOutputTokens(options?.maxOutputTokens, modelInfo),
            abortSignal: options?.signal ?? AbortSignal.timeout(600_000),
            maxRetries: DEEPSEEK_ATTEMPTS - 1,
            providerOptions: providerOptions as any,
        });

        for await (const part of result.fullStream as AsyncIterable<any>) {
            if (part.type === 'reasoning-delta') {
                const text = part.text ?? part.delta;
                if (includeThoughts && isNonEmptyString(text)) {
                    yield `\x00THOUGHT\x00${text}`;
                }
                continue;
            }

            if (part.type === 'text-delta') {
                const text = part.text ?? part.delta;
                if (isNonEmptyString(text)) yield text;
                continue;
            }

            if (part.type === 'tool-call') {
                yield `\x00TOOL_CALL\x00${JSON.stringify({
                    id: part.toolCallId,
                    name: part.toolName,
                    args: parseToolInput(part.input),
                })}\n`;
                continue;
            }

            if (part.type === 'finish') {
                if (['length', 'content-filter', 'error'].includes(part.finishReason)) throw new Error(`DeepSeek: respuesta incompleta (${part.finishReason}).`);
                yield `\x00USAGE\x00${JSON.stringify({
                    model: this.model,
                    usage: normalizeAiSdkUsage(part.totalUsage ?? {}),
                })}`;
                continue;
            }

            if (part.type === 'error') {
                throw part.error instanceof Error ? part.error : new Error(String(part.error));
            }
        }
    }

    async complete(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }
}

export const deepseekDefinition = {
    id: 'deepseek' as const,
    label: 'DeepSeek',
    extractConfig: (body: Record<string, unknown>) => ({
        apiKey: body.apiKey,
        deepseekModel: body.deepseekModel,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider =>
        new DeepSeekProvider(
            config.apiKey as string | undefined,
            config.deepseekModel as DeepSeekModelId | undefined,
        ),
};
