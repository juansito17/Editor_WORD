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
        name: 'DeepSeek Chat',
        reasoning: false,
        contextWindow: 128000,
        maxOutput: 8192,
    },
    'deepseek-reasoner': {
        name: 'DeepSeek Reasoner',
        reasoning: true,
        contextWindow: 128000,
        maxOutput: 32768, // 64K real, capped at 32K for safety
    },
    'deepseek-v4-pro': {
        name: 'DeepSeek v4 Pro',
        reasoning: false,
        contextWindow: 128000,
        maxOutput: 8192,
    },
};

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

/**
 * DeepSeek requiere que todos los mensajes assistant incluyan reasoning_content
 * al reenviarlos en conversaciones multi-turn. Si no lo tienen, se agrega vacío.
 */
function normalizeMessagesForDeepSeek(messages: LLMMessage[]): LLMMessage[] {
    return messages.map((msg) => {
        if (msg.role !== 'assistant') return msg;
        return { ...msg, reasoning_content: '' } as LLMMessage & { reasoning_content: string };
    });
}

/** Convierte usage de formato OpenAI (prompt_tokens, completion_tokens, total_tokens) a Gemini. */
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

        const normalizedMessages = normalizeMessagesForDeepSeek(messages);

        const requestMessages: Array<Record<string, unknown>> = [];

        if (system.trim()) {
            requestMessages.push({ role: 'system', content: system.trim() });
        }

        // Encontrar el último turno del usuario para inyectar imágenes
        const lastUserIndex = hasImages
            ? normalizedMessages.reduce(
                  (acc, m, i) => (m.role === 'user' ? i : acc),
                  -1,
              )
            : -1;

        for (let i = 0; i < normalizedMessages.length; i++) {
            const msg = normalizedMessages[i];
            const rawContent = String(msg.content ?? '');
            const isLastUserTurn = i === lastUserIndex && msg.role === 'user';

            if (!rawContent.trim() && !isLastUserTurn) continue;

            if (isLastUserTurn && hasImages) {
                const parts: Array<{ type: string; text?: string; image_url?: { url: string } }> = [
                    ...options!.images!.map((img) => ({
                        type: 'image_url',
                        image_url: { url: `data:${img.mimeType};base64,${img.data}` },
                    })),
                ];
                if (rawContent.trim()) {
                    parts.push({ type: 'text', text: rawContent });
                }
                requestMessages.push({ role: msg.role, content: parts });
            } else {
                const entry: Record<string, unknown> = { role: msg.role, content: rawContent };
                if (msg.role === 'assistant') {
                    entry.reasoning_content = '';
                }
                requestMessages.push(entry);
            }
        }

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

        const tools = options?.tools;
        const toolChoice = options?.toolChoice;
        if (Array.isArray(tools) && tools.length > 0) {
            requestBody.tools = tools;
            if (toolChoice !== undefined) {
                requestBody.tool_choice = toolChoice;
            }
        }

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
                                    tool_calls?: unknown[];
                                };
                                finish_reason?: string | null;
                            }>;
                            usage?: unknown;
                        };

                        const choice = chunk.choices?.[0];
                        if (!choice) continue;

                        const delta = choice.delta;
                        if (!delta) continue;

                        const reasoning = delta.reasoning_content;
                        if (includeThoughts && isNonEmptyString(reasoning)) {
                            yield `\x00THOUGHT\x00${reasoning}`;
                        }

                        const content = delta.content;
                        if (isNonEmptyString(content)) {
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
