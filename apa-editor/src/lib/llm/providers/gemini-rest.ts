import { isServerKey, serverKeyEnvironment } from '@/lib/billing/meter';
import { isCommercialEdition } from '@/lib/edition';
import { buildGeminiThinkingConfig, isGemini3Model } from '../geminiThinking';
export { buildGeminiThinkingConfig } from '../geminiThinking';
import { collectGeminiApiKeys, parseGeminiAuth } from '@/lib/geminiAuth';
import { ensureGeminiPromptCache } from '@/lib/geminiPromptCache';
import type { LLMMessage, LLMProvider, LLMStreamOptions, GeminiRestModelId } from '../types';
import { DEFAULT_GEMINI_REST_FALLBACK_MODELS, collectStream } from '../types';
import { readSseData } from '../streaming';
import { normalizeFunctionTools } from '../toolPayloads';
import { GeminiInteractionsProvider } from './gemini-interactions';
import { warn } from '@/lib/logger';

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
                // A model turn's note precedes its calls, as the model wrote it.
                const text = normalizeGeminiText(message.content);
                if (text && message.role === 'assistant') parts.unshift({ text });
                else if (text) parts.push({ text });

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

/** 429 (rate or quota), 500/503 (overloaded) and 504 are worth retrying. */
const GEMINI_TRANSIENT_STATUSES = new Set([429, 500, 503, 504]);
const GEMINI_ATTEMPTS_PER_MODEL = 3;
const GEMINI_RETRY_BASE_MS = 1000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new Error('aborted')); }, { once: true });
    });
}

async function geminiResponseError(res: Response, model: string): Promise<Error> {
    const detail = await res.text().catch(() => '');
    let message = `Gemini API error ${res.status} (${model})`;
    try { message = JSON.parse(detail)?.error?.message ?? message; } catch { /* generic status message */ }
    const err: any = new Error(message);
    err.status = res.status;
    return err;
}

function* geminiPartChunks(part: any, includeThoughts: boolean): Generator<string> {
    if (part?.functionCall) {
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
        // The user's own key when given; otherwise the server's (billed: see src/lib/billing/meter.ts).
        const ownKeys = collectGeminiApiKeys(this.apiKey, {} as NodeJS.ProcessEnv).slice(0, 1);
        const apiKeys = ownKeys.length > 0 ? ownKeys : collectGeminiApiKeys(undefined, serverKeyEnvironment()).slice(0, 1);
        if (apiKeys.length === 0) {
            throw new Error('GEMINI_API_KEY/GOOGLE_API_KEY no configurada. Añade una API key en Configuración.');
        }

        const contents = this.buildContents(messages, options?.images);

        const authKey = apiKeys[0]!;
        const authHeaders = parseGeminiAuth(authKey).headers;
        const models = this.fallbackModels.length > 0 ? this.fallbackModels : [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
        let lastErr: any;

        // A saturated or rate-limited model is retried with backoff, then the
        // next configured fallback model is tried. Only before the response
        // starts streaming: a retry after that would duplicate output.
        for (const [modelIndex, model] of models.entries()) {
            for (let attempt = 0; attempt < GEMINI_ATTEMPTS_PER_MODEL; attempt++) {
                if (attempt > 0) await sleep(GEMINI_RETRY_BASE_MS * 2 ** (attempt - 1), options?.signal);
                const res = await this.request(model, authKey, authHeaders, system, contents, options);
                if (!res.ok || !res.body) {
                    if (res.ok && typeof (res as any).json === 'function') {
                        yield* this.readJsonResponse(await (res as any).json(), includeThoughts);
                        return;
                    }
                    lastErr = await geminiResponseError(res, model);
                    if (!GEMINI_TRANSIENT_STATUSES.has(res.status)) throw lastErr;
                    warn(`[gemini-api] ${model} respondió ${res.status} (intento ${attempt + 1}/${GEMINI_ATTEMPTS_PER_MODEL})`);
                    continue;
                }
                if (modelIndex > 0) warn(`[gemini-api] se usa el modelo de respaldo ${model}`);
                // An overload can also arrive as an error event inside the
                // stream; it is retried like a 503 while no answer text or
                // tool call was produced (thinking alone does not count).
                let yieldedOutput = false;
                try {
                    for await (const chunk of this.readStream(res.body, model, includeThoughts)) {
                        if (!chunk.startsWith('\x00THOUGHT\x00')) yieldedOutput = true;
                        yield chunk;
                    }
                    return;
                } catch (error: any) {
                    if (!GEMINI_TRANSIENT_STATUSES.has(Number(error?.status))) throw error;
                    if (yieldedOutput) {
                        const err: any = new Error('Gemini se saturó a mitad de la respuesta. Inténtalo de nuevo en unos minutos.');
                        err.status = error.status;
                        throw err;
                    }
                    lastErr = error;
                    warn(`[gemini-api] ${model} falló al empezar a responder (${error.status}) (intento ${attempt + 1}/${GEMINI_ATTEMPTS_PER_MODEL})`);
                }
            }
        }

        if (lastErr && GEMINI_TRANSIENT_STATUSES.has(lastErr.status)) {
            const err: any = new Error(`Gemini está saturado o limitado en este momento (${models.join(', ')}). Inténtalo de nuevo en unos minutos o elige otro modelo.`);
            err.status = lastErr.status;
            throw err;
        }
        throw lastErr ?? new Error('Todos los modelos de Gemini están no disponibles ahora mismo.');
    }

    private async request(
        model: string,
        authKey: string,
        authHeaders: Record<string, string>,
        system: string,
        contents: any[],
        options?: LLMStreamOptions,
    ): Promise<Response> {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`;
        const thinkingConfig = buildGeminiThinkingConfig(model, options?.thinkingBudget);
        const hasTools = Array.isArray(options?.tools) && options.tools.length > 0;
        // Tools and toolConfig must be part of the cache itself. Our
        // explicit cache contains only system instructions.
        // Explicit caches are billed per hour of storage, which credits do not cover: the server's
        // key in the commercial edition relies on Gemini's implicit caching instead.
        const cachedContent = hasTools || (isCommercialEdition() && isServerKey(authKey)) ? undefined : await ensureGeminiPromptCache({
            model,
            authKey,
            headers: authHeaders,
            system,
            signal: options?.signal,
        });
        const normalizedTools = hasTools ? normalizeFunctionTools(options?.tools) : undefined;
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
        return fetch(endpoint, {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify(requestBody),
            signal: options?.signal ?? AbortSignal.timeout(120_000),
        });
    }

    private *readJsonResponse(json: any, includeThoughts: boolean): Generator<string> {
        for (const part of json?.candidates?.[0]?.content?.parts ?? []) yield* geminiPartChunks(part, includeThoughts);
    }

    private async *readStream(body: ReadableStream<Uint8Array>, model: string, includeThoughts: boolean): AsyncGenerator<string> {
        let lastUsage: unknown = null;
        let finished = false;
        for await (const data of readSseData(body)) {
            if (data === '[DONE]') break;
            let chunk: any;
            try { chunk = JSON.parse(data); } catch { throw new Error('Gemini: evento de streaming inválido.'); }
            if (chunk.error) {
                const err: any = new Error(chunk.error.message ?? 'Gemini: error durante streaming');
                err.status = Number(chunk.error.code) || undefined;
                throw err;
            }
            const reason = chunk.candidates?.[0]?.finishReason;
            if (reason === 'MALFORMED_FUNCTION_CALL' || reason === 'UNEXPECTED_TOOL_CALL') {
                // The turn ends without a usable call; the agent asks the model to try again.
                warn(`[gemini-api] ${model} terminó con ${reason}`);
                finished = true;
            } else if (chunk.promptFeedback?.blockReason || reason && reason !== 'STOP') {
                throw new Error(`Gemini: respuesta rechazada o truncada (${reason || chunk.promptFeedback.blockReason}).`);
            }
            if (reason === 'STOP') finished = true;
            for (const part of chunk.candidates?.[0]?.content?.parts ?? []) yield* geminiPartChunks(part, includeThoughts);
            if (chunk.usageMetadata) lastUsage = chunk.usageMetadata;
        }
        if (!finished) throw new Error('Gemini: el stream terminó sin confirmar la finalización.');
        if (lastUsage) yield `\x00USAGE\x00${JSON.stringify({ model, usage: lastUsage })}`;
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
    instantiate: (config: Record<string, unknown>): LLMProvider => config.nativeWebSearchEnabled === true ? new GeminiInteractionsProvider(
        config.apiKey as string,
        (config.fallbackModels as string[] | undefined)?.[0] || 'gemini-3.8-flash',
        Array.isArray(config.fallbackModels) && config.fallbackModels.length > 0 ? config.fallbackModels as string[] : undefined,
    ) : new GeminiRestProvider(
        config.apiKey as string | undefined,
        Array.isArray(config.fallbackModels) ? config.fallbackModels as GeminiRestModelId[] : undefined,
    ),
};
