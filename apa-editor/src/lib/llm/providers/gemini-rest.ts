import { buildGeminiThinkingConfig, isGemini3Model } from '../geminiThinking';
export { buildGeminiThinkingConfig } from '../geminiThinking';
import { collectGeminiApiKeys, parseGeminiAuth } from '@/lib/geminiAuth';
import { ensureGeminiPromptCache } from '@/lib/geminiPromptCache';
import type { LLMMessage, LLMProvider, LLMStreamOptions, GeminiRestModelId } from '../types';
import { DEFAULT_GEMINI_REST_FALLBACK_MODELS, collectStream } from '../types';
import { readSseData } from '../streaming';
import { normalizeFunctionTools } from '../toolPayloads';
import { GeminiInteractionsProvider } from './gemini-interactions';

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
        if (message.parts?.length || message.attachments?.length) {
            merged.push({ ...message });
            continue;
        }

        const content = normalizeGeminiText(String(message.content ?? ''));
        if (!content) continue;

        const previous = merged[merged.length - 1];
        if (previous?.role === message.role && !previous.parts && !previous.attachments?.length) {
            previous.content = `${previous.content}\n\n${content}`;
            continue;
        }

        merged.push({ role: message.role, content });
    }

    if (merged.length === 0) {
        return hasImages ? [{ role: 'user', content: '' }] : [];
    }

    if (merged[0]?.role === 'assistant' && !merged[0].parts?.length) {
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
    const imageUserIndex = sanitizedMessages.findLastIndex(message => message.role === 'user'
        && !message.parts?.some((part: any) => part.functionResponse));

    return sanitizedMessages
        .map((message, index) => {
            // If the message already carries Gemini-format parts (functionCall/functionResponse),
            // use them directly instead of wrapping content as text.
            if (message.parts && message.parts.length > 0) {
                const parts: any[] = message.parts.filter((part: any) => !('reasoningContent' in part));
                parts.push(...(message.attachments ?? []).map(item => ({ inlineData: { data: item.data, mimeType: item.mimeType } })));
                // Still append images if this is the last user message
                if (index === imageUserIndex && images?.length) {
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
            parts.push(...(message.attachments ?? []).map(item => ({ inlineData: { data: item.data, mimeType: item.mimeType } })));
            if (index === imageUserIndex && images?.length) {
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
        const apiKeys = collectGeminiApiKeys(this.apiKey).slice(0, 1);
        if (apiKeys.length === 0) {
            throw new Error('GEMINI_API_KEY/GOOGLE_API_KEY no configurada. Añade una API key en Configuración.');
        }

        const contents = this.buildContents(messages, options?.images);

        let lastErr: any;
        for (let keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
            const authHeaders = parseGeminiAuth(apiKeys[keyIndex]!).headers;
            let retryCount = 0;

            for (const model of this.fallbackModels.slice(0, 1)) {
                const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
                const thinkingConfig = buildGeminiThinkingConfig(model, options?.thinkingBudget);
                const hasTools = Array.isArray(options?.tools) && options.tools.length > 0;
                // Tools and toolConfig must be part of the cache itself. Our
                // explicit cache contains only system instructions.
                const cachedContent = hasTools ? undefined : await ensureGeminiPromptCache({
                    model,
                    authKey: apiKeys[keyIndex]!,
                    headers: authHeaders,
                    system,
                    signal: options?.signal,
                });

                const normalizedTools = hasTools
                    ? normalizeFunctionTools(options?.tools)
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
                        maxOutputTokens: Number.isFinite(options?.maxOutputTokens)
                            ? Math.max(1, Math.min(Math.trunc(options!.maxOutputTokens!), 65536)) : 32768,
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
                                    ...(part.functionCall.id ? { id: part.functionCall.id } : {}),
                                    ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
                                })}`;
                            } else if (typeof part?.text === 'string' && part.text) {
                                if (!part.thought) yield part.text;
                                else if (includeThoughts) yield `\x00THOUGHT\x00${part.text}`;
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

                let lastUsage: unknown = null;
                let finished = false;
                for await (const data of readSseData(res.body)) {
                    if (data === '[DONE]') break;
                    let chunk: any;
                    try { chunk = JSON.parse(data); } catch { throw new Error('Gemini: evento de streaming inválido.'); }
                    if (chunk.error) throw new Error(chunk.error.message ?? 'Gemini: error durante streaming');
                    const reason = chunk.candidates?.[0]?.finishReason;
                    if (chunk.promptFeedback?.blockReason || reason && reason !== 'STOP') throw new Error(`Gemini: respuesta rechazada o truncada (${reason || chunk.promptFeedback.blockReason}).`);
                    if (reason === 'STOP') finished = true;
                    for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
                        if (part.functionCall) {
                            yield `\x00TOOL_CALL\x00${JSON.stringify({
                                name: part.functionCall.name,
                                args: part.functionCall.args ?? {},
                                ...(part.functionCall.id ? { id: part.functionCall.id } : {}),
                                ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
                            })}`;
                        } else if (part.text) {
                            if (!part.thought) yield part.text;
                            else if (includeThoughts) yield `\x00THOUGHT\x00${part.text}`;
                        }
                    }
                    if (chunk.usageMetadata) lastUsage = chunk.usageMetadata;
                }
                if (!finished) throw new Error('Gemini: el stream terminó sin confirmar la finalización.');
                if (lastUsage) yield `\x00USAGE\x00${JSON.stringify({ model, usage: lastUsage })}`;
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
        nativeWebSearchEnabled: body.nativeWebSearchEnabled,
        fallbackModels: Array.isArray(body.fallbackModels) ? body.fallbackModels : undefined,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => config.nativeWebSearchEnabled === true ? new GeminiInteractionsProvider(config.apiKey as string, (config.fallbackModels as string[] | undefined)?.[0] || 'gemini-3.8-flash') : new GeminiRestProvider(
        config.apiKey as string | undefined,
        Array.isArray(config.fallbackModels) ? config.fallbackModels as GeminiRestModelId[] : undefined,
    ),
};
