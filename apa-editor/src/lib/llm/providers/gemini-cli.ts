import { GeminiCliClient } from '@/lib/gemini-cli';
import type { GeminiCliModelId } from '@/lib/gemini-cli/types';
import type { LLMMessage, LLMProvider, LLMStreamOptions, GeminiRestModelId } from '../types';
import { collectStream, DEFAULT_GEMINI_REST_FALLBACK_MODELS, DEFAULT_GEMINI_CLI_FALLBACK_MODELS } from '../types';
import { GeminiRestProvider, buildGeminiContents } from './gemini-rest';
import { normalizeFunctionTools } from '../toolPayloads';
import { warn } from '@/lib/logger';
import { hasGeminiApiKey } from '@/lib/geminiAuth';

export function buildGeminiCliOptions(fallbackModels: GeminiRestModelId[]): {
    apiModelId: GeminiCliModelId;
    fallbackModelIds: GeminiCliModelId[];
} {
    const cliSupported: GeminiCliModelId[] = (fallbackModels as string[]).filter(Boolean);
    const normalized: GeminiCliModelId[] =
        cliSupported.length > 0 ? cliSupported : [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
    return { apiModelId: normalized[0], fallbackModelIds: normalized.slice(1) };
}

export function canFallbackFromCliToApi(error: unknown, enabled: boolean, apiKey?: string): boolean {
    if (!enabled) return false;
    if (!hasGeminiApiKey(apiKey)) return false;
    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '').toLowerCase();
    const keywords = ['rate limit', 'resource_exhausted', 'unavailable', 'cooling down', 'enfriamiento'];
    return status === 429 || status === 503 || keywords.some(k => message.includes(k));
}

export class GeminiCliProvider implements LLMProvider {
    private readonly restFallback: GeminiRestProvider;

    constructor(
        private readonly fallbackModels: GeminiRestModelId[],
        private readonly apiKey?: string,
        private readonly cliFallbackToApiEnabled = false,
        private readonly thinkingBudgetOverride?: number,
    ) {
        this.restFallback = new GeminiRestProvider(apiKey, fallbackModels);
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const thinkingBudget = options?.thinkingBudget ?? this.thinkingBudgetOverride;
        const cliModels = buildGeminiCliOptions(this.fallbackModels);
        const client = new GeminiCliClient({
            apiModelId: cliModels.apiModelId,
            fallbackModelIds: cliModels.fallbackModelIds,
            thinkingBudget,
            maxOutputTokens: options?.maxOutputTokens,
            // Si hay fallback REST disponible, fallar rápido en rate limits
            // para evitar esperar el retry-after (ej: 52s) y cambiar a REST inmediatamente
            failFastOnRateLimit: this.cliFallbackToApiEnabled,
        });

        try {
            const cliMessages = buildGeminiContents(messages, options?.images).map(m => ({
                role: m.role === 'model' ? 'assistant' : 'user',
                // Keep text available to legacy consumers; the native client
                // uses parts directly, so it is not sent twice.
                content: m.parts.filter((part: { text?: string }) => typeof part.text === 'string').map((part: { text: string }) => part.text).join('\n'),
                parts: m.parts,
            }));

            const cliTools = Array.isArray(options?.tools) && options.tools.length > 0
                ? normalizeFunctionTools(options.tools)
                : undefined;

            if (typeof (client as any).createMessage === 'function') {
                for await (const chunk of (client as any).createMessage(system, cliMessages, cliTools, options?.signal)) {
                    if (chunk.type === 'reasoning' && chunk.reasoning && options?.includeThoughts !== false) {
                        yield `\x00THOUGHT\x00${chunk.reasoning}`;
                    } else if (chunk.type === 'text' && chunk.text) {
                        yield chunk.text;
                    } else if (chunk.type === 'tool_calls' && chunk.tool_call) {
                        const rawCall = chunk.tool_call;
                        const fn = rawCall?.function || rawCall;
                        const name = fn?.name || '';
                        let args: any = fn?.args ?? fn?.arguments ?? fn?.input ?? {};
                        if (typeof args === 'string') {
                            try { args = JSON.parse(args); } catch { args = {}; }
                        }
                        if (name) {
                            yield `\x00TOOL_CALL\x00${JSON.stringify({
                                name, args,
                                ...(rawCall.id ? { id: rawCall.id } : {}),
                                ...(chunk.signature ? { thoughtSignature: chunk.signature } : {}),
                            })}`;
                        }
                    }
                }
            } else if (typeof (client as any).generateContent === 'function') {
                const result = await (client as any).generateContent(system, cliMessages, cliTools, options?.signal);
                if (typeof result?.text === 'string') yield result.text;
            } else {
                throw new Error('Gemini CLI client does not expose createMessage or generateContent');
            }
        } catch (error) {
            if (!canFallbackFromCliToApi(error, this.cliFallbackToApiEnabled, this.apiKey)) {
                throw error;
            }
            warn('Gemini CLI exhausted during chat stream. Falling back to Gemini API.');
            yield* this.restFallback.stream(system, messages, options);
        }
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }
}

export const geminiCliDefinition = {
    id: 'gemini-cli' as const,
    label: 'Gemini CLI',
    extractConfig: (body: Record<string, unknown>) => ({
        apiKey: body.apiKey,
        fallbackModels: Array.isArray(body.fallbackModels) ? body.fallbackModels : undefined,
        cliFallbackToApiEnabled: Boolean(body.cliFallbackToApiEnabled),
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new GeminiCliProvider(
        Array.isArray(config.fallbackModels) ? config.fallbackModels as GeminiRestModelId[] : [...DEFAULT_GEMINI_REST_FALLBACK_MODELS],
        config.apiKey as string | undefined,
        Boolean(config.cliFallbackToApiEnabled),
    ),
};
