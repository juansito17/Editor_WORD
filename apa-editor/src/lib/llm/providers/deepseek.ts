import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';

export type DeepSeekModelId = 'deepseek-chat' | 'deepseek-reasoner' | 'deepseek-v4-pro';

export const DEEPSEEK_DEFAULT_MODEL: DeepSeekModelId = 'deepseek-chat';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_CHAT_URL = `${DEEPSEEK_BASE_URL}/v1/chat/completions`;

interface DeepSeekModelInfo {
    name: string;
    reasoning: boolean;
    contextWindow: number;
    maxOutput: number;
}

const DEEPSEEK_MODEL_CATALOG: Record<DeepSeekModelId, DeepSeekModelInfo> = {
    'deepseek-chat': {
        name: 'DeepSeek Chat (V4 Flash)',
        reasoning: false,
        contextWindow: 1_000_000,
        maxOutput: 32768,
    },
    'deepseek-reasoner': {
        name: 'DeepSeek Reasoner',
        reasoning: true,
        contextWindow: 128000,
        maxOutput: 32768,
    },
    'deepseek-v4-pro': {
        name: 'DeepSeek v4 Pro',
        reasoning: false,
        contextWindow: 1_000_000,
        maxOutput: 32768,
    },
};

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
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
            const textParts: string[] = [];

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
                } else if (part.text && typeof part.text === 'string' && part.text.trim()) {
                    // Collect text parts (wrap-up instructions, warnings, etc.) that accompany function responses
                    textParts.push(part.text.trim());
                }
            }

            // Prepend accumulated text parts (instructions/warnings) to the first tool result
            // so the LLM sees them alongside the tool output. Without this, critical
            // "usa edit_document AHORA" instructions are silently dropped.
            if (textParts.length > 0 && toolResults.length > 0) {
                const prefix = textParts.join('\n\n');
                toolResults[0] = {
                    ...toolResults[0],
                    content: prefix + '\n\n' + toolResults[0].content,
                };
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

        // Build OpenAI-format messages (converts Gemini parts to OpenAI tool_calls)
        const requestMessages = buildOpenAIMessages(
            messages,
            system,
            hasImages ? options!.images : undefined,
        );

        const requestBody: Record<string, unknown> = {
            model: this.model,
            messages: requestMessages,
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: modelInfo.maxOutput,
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
        console.log(`[deepseek] stream() model=${this.model} msgs=${requestMessages.length} hasTools=${hasTools} toolCount=${hasTools ? tools!.length : 0}`);
        if (hasTools) {
            requestBody.tools = convertToolsToOpenAI(tools!);
            const tc = convertToolChoice(options?.toolChoice);
            if (tc !== undefined) {
                requestBody.tool_choice = tc;
            }
            console.log(`[deepseek] tools sent: ${(requestBody.tools as any[]).map((t: any) => t.function.name).join(', ')}`);
        }
        console.log(`[deepseek] requestBody keys: ${Object.keys(requestBody).join(', ')}`);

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
            const detail = await res.text().catch(() => '');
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
                // Arguments may not be complete yet — keep accumulating
                return null;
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

            console.log(`[deepseek] stream done — model=${this.model} contentDeltas=${streamContentDeltaCount} toolCallDeltas=${streamToolCallDeltaCount} pendingToolCalls=${pendingToolCalls.size} lastUsage=${Boolean(lastUsage)}`);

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
