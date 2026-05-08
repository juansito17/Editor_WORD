import { info, warn } from '../../logger';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';

export type DeepSeekModelId =
    | 'deepseek-v4-flash'
    | 'deepseek-v4-pro'
    | 'deepseek-chat'
    | 'deepseek-reasoner';

export const DEEPSEEK_DEFAULT_MODEL: DeepSeekModelId = 'deepseek-v4-flash';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_CHAT_URL = `${DEEPSEEK_BASE_URL}/v1/chat/completions`;
const DEEPSEEK_DEFAULT_MAX_OUTPUT_TOKENS = 8192;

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
    'deepseek-v4-flash': {
        name: 'DeepSeek V4 Flash',
        apiModel: 'deepseek-v4-flash',
        reasoning: false,
        contextWindow: 1_000_000,
        maxOutput: 384000,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        costPerMillionTokens: { inputCacheHit: 0.028, inputCacheMiss: 0.14, output: 0.28 },
    },
    'deepseek-v4-pro': {
        name: 'DeepSeek V4 Pro',
        apiModel: 'deepseek-v4-pro',
        reasoning: false,
        contextWindow: 1_000_000,
        maxOutput: 384000,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        costPerMillionTokens: { inputCacheHit: 0.145, inputCacheMiss: 1.74, output: 3.48 },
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
        replacement: 'deepseek-v4-flash',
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
        replacement: 'deepseek-v4-flash',
        costPerMillionTokens: { inputCacheHit: 0.028, inputCacheMiss: 0.14, output: 0.28 },
    },
};

export const DEEPSEEK_MODEL_OPTIONS = Object.keys(DEEPSEEK_MODEL_CATALOG) as DeepSeekModelId[];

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

function extractDeepSeekErrorMessage(detail: string): string {
    try {
        const parsed = JSON.parse(detail) as {
            error?: { message?: string };
            message?: string;
        };
        return parsed.error?.message || parsed.message || detail;
    } catch {
        return detail;
    }
}

// ── OpenAI-format message building ────────────────────────────────────────────

interface OpenAIToolCall {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
}

/**
 * Converts Gemini-format parts (functionCall/functionResponse) to OpenAI-format
 * messages. Used when the loop sends native-mode messages with Gemini parts.
 *
 * Pattern from the loop (per round):
 *   1 assistant msg with N functionCall parts
 *   1 user msg with N functionResponse parts (same order)
 *
 * OpenAI needs:
 *   1 assistant msg with N tool_calls
 *   N tool msgs (one per functionResponse)
 */
function buildOpenAIMessages(
    messages: LLMMessage[],
    system: string,
    images?: { data: string; mimeType: string }[],
): Array<Record<string, unknown>> {
    const result: Array<Record<string, unknown>> = [];

    if (system.trim()) {
        result.push({ role: 'system', content: system.trim() });
    }

    // Find last user turn for image injection
    const lastUserIdx = images?.length
        ? messages.reduce((acc, m, i) => (m.role === 'user' ? i : acc), -1)
        : -1;

    // Track pending tool_call_ids from the most recent assistant message with functionCalls.
    // These are matched 1:1 with functionResponse parts in the next message.
    let pendingToolCallIds: string[] = [];

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const isLastUserTurn = i === lastUserIdx && msg.role === 'user';

        // ── Handle messages with Gemini parts ──
        if (msg.parts && msg.parts.length > 0) {
            const assistantToolCalls: OpenAIToolCall[] = [];
            const toolResults: Array<{ role: string; tool_call_id: string; content: string }> = [];

            for (let pi = 0; pi < msg.parts.length; pi++) {
                const part = msg.parts[pi] as any;
                if (part.functionCall) {
                    const toolCallId = `call_${result.length}_${assistantToolCalls.length}`;
                    assistantToolCalls.push({
                        id: toolCallId,
                        type: 'function',
                        function: {
                            name: part.functionCall.name,
                            arguments: JSON.stringify(part.functionCall.args ?? {}),
                        },
                    });
                } else if (part.functionResponse) {
                    // Match with pending tool_call_ids from previous assistant message.
                    // The functionResponse parts are in the same order as the functionCall parts.
                    const toolCallId = pendingToolCallIds.length > 0
                        ? pendingToolCallIds.shift()!
                        : `call_${result.length}_fallback`;
                    const responseContent = typeof part.functionResponse.response?.result === 'string'
                        ? part.functionResponse.response.result
                        : JSON.stringify(part.functionResponse.response?.result ?? '');
                    toolResults.push({
                        role: 'tool',
                        tool_call_id: toolCallId,
                        content: responseContent,
                    });
                }
                // Text parts are no longer mixed with functionResponse parts —
                // instructions arrive as separate plain-text messages.
            }

            if (assistantToolCalls.length > 0) {
                // Store tool call IDs for matching with subsequent functionResponse parts
                pendingToolCallIds = assistantToolCalls.map(tc => tc.id);

                const entry: Record<string, unknown> = {
                    role: 'assistant',
                    content: msg.content || null,
                    tool_calls: assistantToolCalls,
                    reasoning_content: '',
                };
                result.push(entry);

                // Push tool results as separate messages (OpenAI expects role: 'tool' after assistant)
                for (const tr of toolResults) {
                    result.push(tr);
                }
            } else if (toolResults.length > 0) {
                // Standalone tool results (from a user msg with functionResponse parts)
                for (const tr of toolResults) {
                    result.push(tr);
                }
            } else {
                // Parts without functionCall/functionResponse — treat as plain content
                const text = msg.content || '';
                if (text.trim() || msg.role === 'user') {
                    const entry: Record<string, unknown> = { role: msg.role, content: text };
                    if (msg.role === 'assistant') { entry.reasoning_content = ''; }
                    result.push(entry);
                }
            }
            continue;
        }

        // ── Handle 'tool' role messages (OpenAI format from previous rounds) ──
        if (msg.role === 'tool') {
            result.push({
                role: 'tool',
                tool_call_id: msg.tool_call_id || 'call_unknown',
                content: msg.content,
            });
            continue;
        }

        // ── Plain text messages ──
        const rawContent = String(msg.content ?? '');
        if (!rawContent.trim() && msg.role === 'assistant') continue;

        if (isLastUserTurn && images?.length) {
            const parts: Array<{ type: string; text?: string; image_url?: { url: string } }> = [
                ...images.map((img) => ({
                    type: 'image_url',
                    image_url: { url: `data:${img.mimeType};base64,${img.data}` },
                })),
            ];
            if (rawContent.trim()) {
                parts.push({ type: 'text', text: rawContent });
            }
            result.push({ role: msg.role, content: parts });
        } else {
            const entry: Record<string, unknown> = { role: msg.role, content: rawContent };
            if (msg.role === 'assistant') {
                entry.reasoning_content = '';
            }
            result.push(entry);
        }
    }

    return result;
}

// ── Tool format conversion ────────────────────────────────────────────────────

interface DeepSeekTool {
    type: 'function';
    function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
    };
}

function convertToolsToOpenAI(tools: unknown[]): DeepSeekTool[] {
    return tools.map((tool: any) => ({
        type: 'function' as const,
        function: {
            name: tool.name,
            description: tool.description ?? '',
            parameters: tool.parameters?.properties
                ? {
                    type: 'object',
                    properties: tool.parameters.properties,
                    ...(tool.parameters.required ? { required: tool.parameters.required } : {}),
                }
                : (tool.parameters ?? { type: 'object', properties: {} }),
        },
    }));
}

function convertToolChoice(toolChoice: unknown): string | Record<string, unknown> | undefined {
    if (toolChoice === undefined || toolChoice === null) return undefined;
    if (typeof toolChoice === 'string') return toolChoice;
    const tc = toolChoice as Record<string, unknown>;
    // Gemini format: { mode: 'AUTO' } → 'auto'
    if (tc.mode) {
        const mode = String(tc.mode).toLowerCase();
        if (mode === 'auto') return 'auto';
        if (mode === 'none') return 'none';
        if (mode === 'required') return 'required';
        if (mode === 'any') {
                        const names = tc.allowedFunctionNames as string[] | undefined;
                        return { type: 'function', function: { name: names?.[0] || '' } };
                    }
    }
    return tc as Record<string, unknown>;
}

/** Converts usage from OpenAI format (prompt_tokens, completion_tokens, total_tokens) to Gemini. */
function normalizeUsage(raw: Record<string, unknown>): Record<string, unknown> {
    const prompt = raw.prompt_tokens ?? raw.promptTokenCount ?? 0;
    const completion = raw.completion_tokens ?? raw.candidatesTokenCount ?? 0;
    const total = raw.total_tokens ?? raw.totalTokenCount ?? 0;
    return {
        promptTokenCount: Number(prompt),
        candidatesTokenCount: Number(completion),
        totalTokenCount: Number(total),
    };
}

// ── Provider ───────────────────────────────────────────────────────────────────

export class DeepSeekProvider implements LLMProvider {
    private readonly model: DeepSeekModelId;

    constructor(
        private readonly apiKey?: string,
        model?: DeepSeekModelId,
    ) {
        this.model = model && DEEPSEEK_MODEL_CATALOG[model] ? model : DEEPSEEK_DEFAULT_MODEL;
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
        const apiKey = this.apiKey?.trim() || process.env.DEEPSEEK_API_KEY;
        if (!apiKey) {
            throw new Error(
                'DEEPSEEK_API_KEY no configurada. Añade tu API key de DeepSeek en Configuración o .env.local.',
            );
        }

        const includeThoughts = options?.includeThoughts !== false;
        const modelInfo = DEEPSEEK_MODEL_CATALOG[this.model];
        const hasImages = Boolean(options?.images?.length);
        if (hasImages && !modelInfo.supportsImages) {
            throw new Error(`DeepSeek: el modelo ${this.model} no soporta entrada de imágenes en la API actual. Usa Gemini/Z.AI para tareas con imágenes o elimina los adjuntos.`);
        }
        if (modelInfo.deprecated) {
            warn(`DeepSeek: ${this.model} es un alias heredado y será deprecado${modelInfo.deprecationDate ? ` el ${modelInfo.deprecationDate}` : ''}. Usa ${modelInfo.replacement ?? DEEPSEEK_DEFAULT_MODEL}.`);
        }

        // Build OpenAI-format messages (converts Gemini parts to OpenAI tool_calls)
        const requestMessages = buildOpenAIMessages(
            messages,
            system,
            hasImages ? options!.images : undefined,
        );

        const requestBody: Record<string, unknown> = {
            model: modelInfo.apiModel,
            messages: requestMessages,
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: clampMaxOutputTokens(options?.maxOutputTokens, modelInfo),
        };

        if (typeof options?.thinkingBudget === 'number' && modelInfo.reasoning) {
            requestBody.reasoning_effort =
                options.thinkingBudget <= 0
                    ? 'none'
                    : options.thinkingBudget <= 1024
                      ? 'low'
                      : options.thinkingBudget <= 4096
                        ? 'medium'
                        : 'high';
        }

        // ── Native tool calling (OpenAI format) ──
        const tools = options?.tools;
        const hasTools = Array.isArray(tools) && tools.length > 0;
        info(`[deepseek] stream() model=${this.model} msgs=${requestMessages.length} hasTools=${hasTools} toolCount=${hasTools ? tools!.length : 0}`);
        if (hasTools && modelInfo.supportsTools) {
            requestBody.tools = convertToolsToOpenAI(tools!);
            const tc = convertToolChoice(options?.toolChoice);
            if (tc !== undefined) {
                requestBody.tool_choice = tc;
            }
            info(`[deepseek] tools sent: ${(requestBody.tools as any[]).map((t: any) => t.function.name).join(', ')}`);
        } else if (hasTools) {
            warn(`[deepseek] tools requested but ${this.model} does not advertise tool support; tools were omitted.`);
        }
        info(`[deepseek] requestBody keys: ${Object.keys(requestBody).join(', ')}`);

        const signal = options?.signal ?? AbortSignal.timeout(600_000);

        const res = await fetch(DEEPSEEK_CHAT_URL, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(requestBody),
            signal,
        });

        if (!res.ok || !res.body) {
            const detail = extractDeepSeekErrorMessage(await res.text().catch(() => ''));
            if (res.status === 401)
                throw new Error(
                    'DeepSeek: API key inválida o expirada. Verifica tu DEEPSEEK_API_KEY.',
                );
            if (res.status === 429)
                throw new Error(
                    'DeepSeek: Límite de tasa excedido. Intenta nuevamente en unos segundos.',
                );
            if (res.status === 403)
                throw new Error(
                    'DeepSeek: Permiso denegado. Verifica que tu API key tenga acceso.',
                );
            if (res.status === 400) {
                if (/maximum context length is \d+ tokens/i.test(detail)) {
                    throw new Error(
                        `DeepSeek: Ventana de contexto excedida (${this.model}). Reduce el texto de entrada o el historial.`,
                    );
                }
                throw new Error(`DeepSeek: Solicitud inválida. ${detail}`);
            }
            throw new Error(`DeepSeek API error ${res.status}: ${detail}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let lastUsage: unknown = null;

        // Accumulate streaming tool call deltas by index
        const pendingToolCalls = new Map<number, {
            id?: string;
            name?: string;
            argumentsChunks: string[];
        }>();
        let streamToolCallDeltaCount = 0;
        let streamContentDeltaCount = 0;

        function emitCompleteToolCall(index: number): string | null {
            const tc = pendingToolCalls.get(index);
            if (!tc || !tc.name) return null;
            // Try to parse accumulated arguments as JSON
            const argsStr = tc.argumentsChunks.join('');
            let args: unknown;
            try {
                args = JSON.parse(argsStr);
            } catch {
                // If it fails to parse at the end of the stream, it means the tool call was truncated (e.g. hit max_tokens limit).
                // Instead of failing silently, we inject a visible error so the LLM agent knows it was truncated.
                pendingToolCalls.delete(index);
                const snippet = argsStr.length > 50 ? argsStr.substring(0, 50) + '...' : argsStr;
                return `\n\n[SYSTEM ERROR: The tool call '${tc.name}' was truncated due to max_tokens limit. The JSON arguments could not be parsed: ${snippet} . Please try again, be more concise, or split your work into smaller steps.]\n`;
            }
            pendingToolCalls.delete(index);
            return `\x00TOOL_CALL\x00${JSON.stringify({ name: tc.name, args })}\n`;
        }

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() ?? '';

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed || !trimmed.startsWith('data: ')) continue;

                    const data = trimmed.slice(6);
                    if (data === '[DONE]') {
                        // Emit any incomplete tool calls before finishing
                        for (const [idx] of pendingToolCalls) {
                            const emitted = emitCompleteToolCall(idx);
                            if (emitted) yield emitted;
                        }
                        if (lastUsage) {
                            yield `\x00USAGE\x00${JSON.stringify({ model: this.model, usage: normalizeUsage(lastUsage as Record<string, unknown>) })}`;
                        }
                        return;
                    }

                    try {
                        const chunk = JSON.parse(data) as {
                            choices?: Array<{
                                delta?: {
                                    reasoning_content?: string;
                                    content?: string;
                                    tool_calls?: Array<{
                                        index?: number;
                                        id?: string;
                                        type?: string;
                                        function?: {
                                            name?: string;
                                            arguments?: string;
                                        };
                                    }>;
                                };
                                finish_reason?: string | null;
                            }>;
                            usage?: unknown;
                        };

                        const choice = chunk.choices?.[0];
                        if (!choice) continue;

                        const delta = choice.delta;
                        if (!delta) continue;

                        // Stream reasoning as thoughts
                        const reasoning = delta.reasoning_content;
                        if (includeThoughts && isNonEmptyString(reasoning)) {
                            yield `\x00THOUGHT\x00${reasoning}`;
                        }

                        // Accumulate streaming tool calls
                        if (Array.isArray(delta.tool_calls)) {
                            streamToolCallDeltaCount += delta.tool_calls.length;
                            for (const tcDelta of delta.tool_calls) {
                                const idx = tcDelta.index ?? 0;
                                let pending = pendingToolCalls.get(idx);
                                if (!pending) {
                                    pending = { argumentsChunks: [] };
                                    pendingToolCalls.set(idx, pending);
                                }
                                if (tcDelta.id) pending.id = tcDelta.id;
                                if (tcDelta.function?.name) pending.name = tcDelta.function.name;
                                if (tcDelta.function?.arguments) {
                                    pending.argumentsChunks.push(tcDelta.function.arguments);
                                }
                            }

                            // Check if any tool calls are complete
                            const finishReason = choice.finish_reason;
                            if (finishReason === 'tool_calls' || finishReason === 'stop') {
                                for (const [idx] of pendingToolCalls) {
                                    const emitted = emitCompleteToolCall(idx);
                                    if (emitted) yield emitted;
                                }
                            }
                        }

                        // Stream text content
                        const content = delta.content;
                        if (isNonEmptyString(content)) {
                            streamContentDeltaCount++;
                            yield content;
                        }

                        if (chunk.usage) {
                            lastUsage = chunk.usage;
                        }
                    } catch {
                        continue;
                    }
                }
            }

            info(`[deepseek] stream done — model=${this.model} contentDeltas=${streamContentDeltaCount} toolCallDeltas=${streamToolCallDeltaCount} pendingToolCalls=${pendingToolCalls.size} lastUsage=${Boolean(lastUsage)}`);

            // Emit any remaining tool calls at stream end
            for (const [idx] of pendingToolCalls) {
                const emitted = emitCompleteToolCall(idx);
                if (emitted) yield emitted;
            }

            if (lastUsage) {
                yield `\x00USAGE\x00${JSON.stringify({ model: this.model, usage: normalizeUsage(lastUsage as Record<string, unknown>) })}`;
            }
        } finally {
            reader.releaseLock();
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
