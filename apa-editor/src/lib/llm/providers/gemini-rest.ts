import { collectGeminiApiKeys, parseGeminiAuth } from '@/lib/geminiAuth';
import { ensureGeminiPromptCache } from '@/lib/geminiPromptCache';
import type { LLMMessage, LLMProvider, LLMStreamOptions, GeminiRestModelId } from '../types';
import { DEFAULT_GEMINI_REST_FALLBACK_MODELS, collectStream } from '../types';

type GeminiInlineImage = { data: string; mimeType: string };

function normalizeGeminiText(value: string): string {
    return value.trim();
}

export function sanitizeGeminiMessages(
    messages: LLMMessage[],
    hasImages = false,
): LLMMessage[] {
    const merged: LLMMessage[] = [];

    for (const message of messages) {
        // Messages with parts carry function calling state — never merge or skip them
        if (message.parts && message.parts.length > 0) {
            merged.push({ role: message.role, content: message.content, parts: message.parts });
            continue;
        }

        const content = normalizeGeminiText(String(message.content ?? ''));
        if (!content) continue;

        const previous = merged[merged.length - 1];
        if (previous?.role === message.role && !previous.parts) {
            previous.content = `${previous.content}\n\n${content}`;
            continue;
        }

        merged.push({ role: message.role, content });
    }

    if (merged.length === 0) {
        return hasImages ? [{ role: 'user', content: '' }] : [];
    }

    if (merged[0]?.role === 'assistant') {
        merged[0] = { ...merged[0], role: 'user' };
    }

    if (hasImages && merged[merged.length - 1]?.role !== 'user') {
        merged.push({ role: 'user', content: '' });
    }

    return merged;
}

export function buildGeminiContents(
    messages: LLMMessage[],
    images?: GeminiInlineImage[],
): any[] {
    const sanitizedMessages = sanitizeGeminiMessages(messages, Boolean(images?.length));

    return sanitizedMessages
        .map((message, index) => {
            // If the message already carries Gemini-format parts (functionCall/functionResponse),
            // use them directly instead of wrapping content as text.
            if (message.parts && message.parts.length > 0) {
                const parts: any[] = [...message.parts];
                // Still append images if this is the last user message
                if (index === sanitizedMessages.length - 1 && message.role === 'user' && images?.length) {
                    for (const image of images) {
                        parts.push({ inlineData: { data: image.data, mimeType: image.mimeType } });
                    }
                }
                // Also include text content if present alongside parts
                const text = normalizeGeminiText(message.content);
                if (text) parts.push({ text });

                return {
                    role: message.role === 'assistant' ? 'model' : 'user',
                    parts,
                };
            }

            const parts: any[] = [];
            if (index === sanitizedMessages.length - 1 && message.role === 'user' && images?.length) {
                for (const image of images) {
                    parts.push({ inlineData: { data: image.data, mimeType: image.mimeType } });
                }
            }

            const text = normalizeGeminiText(message.content);
            if (text) parts.push({ text });

            return {
                role: message.role === 'assistant' ? 'model' : 'user',
                parts,
            };
        })
        .filter(content => Array.isArray(content.parts) && content.parts.length > 0);
}

/**
 * Detecta si un modelo es de la familia Gemini 3+ (usa thinkingLevel en vez de thinkingBudget).
 */
function isGemini3Model(model: string): boolean {
    return /^gemini-3/.test(model);
}

export function buildGeminiThinkingConfig(
    model: GeminiRestModelId,
    thinkingBudget?: number,
): Record<string, unknown> | undefined {
    if (!Number.isFinite(thinkingBudget)) return undefined;

    const budget = Math.max(0, Math.trunc(thinkingBudget ?? 0));
    if (budget <= 0) return undefined;

    if (model === 'gemma-4-31b-it') {
        return {
            thinkingLevel: budget <= 4096 ? 'MINIMAL' : 'HIGH',
        };
    }

    // Gemini 3+ usa thinkingLevel (string) en vez de thinkingBudget (numérico).
    // La guía dice: no usar ambos en la misma solicitud.
    // Mapeo: 0-4096 → LOW, 4097-8192 → MEDIUM, >8192 → HIGH
    if (isGemini3Model(model)) {
        let level: string;
        if (budget <= 4096) level = 'LOW';
        else if (budget <= 8192) level = 'MEDIUM';
        else level = 'HIGH';
        return {
            thinkingLevel: level,
            includeThoughts: true,
        };
    }

    return {
        thinkingBudget: budget,
        includeThoughts: true,
    };
}

export class GeminiRestProvider implements LLMProvider {
    constructor(
        private readonly apiKey?: string,
        private readonly fallbackModels: GeminiRestModelId[] = [...DEFAULT_GEMINI_REST_FALLBACK_MODELS],
    ) { }

    private buildContents(
        messages: LLMMessage[],
        images?: GeminiInlineImage[],
    ): any[] {
        return buildGeminiContents(messages, images);
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const includeThoughts = options?.includeThoughts !== false;
        const apiKeys = collectGeminiApiKeys(this.apiKey);
        if (apiKeys.length === 0) {
            throw new Error('GEMINI_API_KEY/GOOGLE_API_KEY no configurada. Añade una API key en Configuración.');
        }

        const contents = this.buildContents(messages, options?.images);

        let lastErr: any;
        for (let keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
            const authHeaders = parseGeminiAuth(apiKeys[keyIndex]!).headers;
            let retryCount = 0;

            for (const model of this.fallbackModels) {
                const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
                const thinkingConfig = buildGeminiThinkingConfig(model, options?.thinkingBudget);
                const cachedContent = await ensureGeminiPromptCache({
                    model,
                    authKey: apiKeys[keyIndex]!,
                    headers: authHeaders,
                    system,
                    signal: options?.signal,
                });

                const hasTools = Array.isArray(options?.tools) && options.tools.length > 0;
                const normalizedTools = hasTools
                    ? options!.tools!.map((tool: any) => ({
                        ...tool,
                        parameters: tool.parameters?.properties
                            ? {
                                type: 'object',
                                properties: tool.parameters.properties,
                                ...(tool.parameters.required ? { required: tool.parameters.required } : {}),
                            }
                            : tool.parameters,
                    }))
                    : undefined;

                const toolChoice: any = options?.toolChoice;
                const requestBody: Record<string, unknown> = {
                    contents,
                    ...(cachedContent
                        ? { cachedContent }
                        : { systemInstruction: { parts: [{ text: system }] } }),
                    generationConfig: {
                        // Gemini 3+ recommends temperature=1.0 (default) — sending lower values
                        // can cause loops or degraded performance per official docs.
                        ...(!isGemini3Model(model) ? { temperature: 0.3 } : {}),
                        maxOutputTokens: 32768,
                        ...(thinkingConfig ? { thinkingConfig } : {}),
                    },
                };

                if (normalizedTools) {
                    requestBody.tools = [{ functionDeclarations: normalizedTools }];
                    requestBody.toolConfig = toolChoice
                        ? { functionCallingConfig: toolChoice }
                        : { functionCallingConfig: { mode: 'AUTO' } };
                }

                const res = await fetch(endpoint, {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify(requestBody),
                    signal: options?.signal ?? AbortSignal.timeout(120_000),
                });

                if (res.ok && !res.body && typeof (res as any).json === 'function') {
                    const json = await (res as any).json();
                    const parts = json?.candidates?.[0]?.content?.parts;
                    if (Array.isArray(parts)) {
                        for (const part of parts) {
                            if (part.functionCall) {
                                yield `\x00TOOL_CALL\x00${JSON.stringify({
                                    name: part.functionCall.name,
                                    args: part.functionCall.args ?? {},
                                })}`;
                            } else if (typeof part?.text === 'string' && part.text) {
                                yield part.text;
                            }
                        }
                        return;
                    }
                }

                if (!res.ok || !res.body) {
                    const detail = await res.text().catch(() => '');
                    let errMsg = `Gemini API error ${res.status} (${model})`;
                    try {
                        const errJson = JSON.parse(detail);
                        errMsg = errJson?.error?.message ?? errMsg;
                    } catch {
                        // Use generic status message.
                    }
                    const err: any = new Error(errMsg);
                    err.status = res.status;
                    lastErr = err;

                    if ((res.status === 401 || res.status === 403 || res.status === 429) && keyIndex < apiKeys.length - 1) {
                        break;
                    }
                    if (res.status === 503 || res.status === 429) {
                        const backoffMs = Math.min(1000 * Math.pow(2, retryCount), 8000);
                        retryCount++;
                        await new Promise(resolve => setTimeout(resolve, backoffMs));
                        continue;
                    }
                    throw err;
                }

                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buf = '';
                let lastUsage: any = null;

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
                            if (json === '[DONE]') {
                                // Emitir usage metadata acumulado una sola vez al final del stream
                                if (lastUsage) yield `\x00USAGE\x00${JSON.stringify({ model, usage: lastUsage })}`;
                                return;
                            }
                            try {
                                const chunk = JSON.parse(json);
                                const chunkParts: any[] = chunk.candidates?.[0]?.content?.parts ?? [];
                                for (const part of chunkParts) {
                                    if (part.functionCall) {
                                        yield `\x00TOOL_CALL\x00${JSON.stringify({
                                            name: part.functionCall.name,
                                            args: part.functionCall.args ?? {},
                                        })}`;
                                    } else if (part.text) {
                                        if (part.thought) {
                                            if (includeThoughts) yield `\x00THOUGHT\x00${part.text}`;
                                        } else {
                                            yield part.text;
                                        }
                                    }
                                }
                                // Acumular usageMetadata — se emite al final del stream
                                if (chunk.usageMetadata) {
                                    lastUsage = chunk.usageMetadata;
                                }
                            } catch {
                                // Skip malformed chunk.
                            }
                        }
                    }
                    // Si el stream terminó sin [DONE], emitir usage aquí
                    if (lastUsage) yield `\x00USAGE\x00${JSON.stringify({ model, usage: lastUsage })}`;
                } finally {
                    reader.releaseLock();
                }
                return;
            }
        }

        throw lastErr ?? new Error('Todos los modelos de Gemini están no disponibles ahora mismo.');
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }
}

export const geminiRestDefinition = {
    id: 'gemini-api' as const,
    label: 'Gemini API',
    extractConfig: (body: Record<string, unknown>) => ({
        apiKey: body.apiKey,
        fallbackModels: Array.isArray(body.fallbackModels) ? body.fallbackModels : undefined,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new GeminiRestProvider(
        config.apiKey as string | undefined,
        Array.isArray(config.fallbackModels) ? config.fallbackModels as GeminiRestModelId[] : undefined,
    ),
};
