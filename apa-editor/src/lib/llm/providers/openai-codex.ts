/**
 * openai-codex.ts — Proveedor LLM para GPT Codex (ChatGPT backend API).
 *
 * Basado en el análisis del proveedor openai-codex de OpenClaw:
 *  - Endpoint: https://chatgpt.com/backend-api
 *  - API: openai-codex-responses (compatible con OpenAI Responses API)
 *  - Auth: OAuth Bearer token (no API key estándar)
 *  - Transport: SSE idéntico a la Responses API de OpenAI
 *
 * Referencia: src/agents/provider-attribution.ts (OpenClaw)
 */

// Removed OpenAI import to avoid SDK side-effects
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { warn } from '@/lib/logger';

export const OPENAI_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';

/** Modelos soportados actualmente por el backend de ChatGPT (abril 2026). */
export type OpenAICodexModelId =
    | 'gpt-5.4'              // Flagship actual
    | 'gpt-5.4-mini'         // Versión eficiente
    | 'gpt-5.3-codex'        // Especializado en coding
    | 'gpt-5.3-codex-spark'  // Iteración ultra-rápida
    | 'gpt-5.3'              // Versión base
    | 'gpt-5.2-codex'        // Histórico codex v5.2
    | 'gpt-5.2'              // Histórico base v5.2
    | 'gpt-5.1-codex-max'    // Versión max v5.1
    | 'gpt-5.1-codex-mini'   // Versión mini v5.1
    | 'o3'                   // Reasoning puro
    | string;

export type OpenAICodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type OpenAICodexTextVerbosity = 'low' | 'medium' | 'high';
export type OpenAICodexNativeSearchMode = 'cached' | 'live';
export type OpenAICodexNativeSearchContextSize = 'low' | 'medium' | 'high';

export const DEFAULT_CODEX_MODEL: OpenAICodexModelId = 'gpt-5.4';
export const DEFAULT_CODEX_REASONING_EFFORT: OpenAICodexReasoningEffort = 'medium';
export const DEFAULT_CODEX_TEXT_VERBOSITY: OpenAICodexTextVerbosity = 'medium';
export const DEFAULT_CODEX_NATIVE_SEARCH_MODE: OpenAICodexNativeSearchMode = 'cached';

export type CodexFailureKind =
    | 'network'
    | 'timeout'
    | 'rate_limit'
    | 'auth'
    | 'billing'
    | 'context_overflow'
    | 'server_error'
    | 'unknown';

export type CodexFailureInfo = {
    kind: CodexFailureKind;
    retryable: boolean;
    status?: number;
    message: string;
};

const CONTROL_CHUNK_PREFIX = '\x00';
const THOUGHT_CHUNK_PREFIX = '\x00THOUGHT\x00';

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function buildCodexErrorSearchText(error: unknown): string {
    if (!error || typeof error !== 'object') {
        return String(error ?? '');
    }

    const err = error as {
        message?: string;
        name?: string;
        code?: string;
        cause?: { message?: string; code?: string; name?: string };
    };

    return [
        err.name,
        err.code,
        err.message,
        err.cause?.name,
        err.cause?.code,
        err.cause?.message,
    ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
}

function classifyCodexFailureKind(message: string, status?: number): CodexFailureKind {
    const text = String(message ?? '').toLowerCase();

    if (
        text.includes('fetch failed') ||
        text.includes('network error') ||
        text.includes('network request failed') ||
        text.includes('econnreset') ||
        text.includes('socket hang up') ||
        text.includes('econnrefused') ||
        text.includes('enotfound') ||
        text.includes('eai_again') ||
        text.includes('temporary failure in name resolution') ||
        text.includes('connection reset') ||
        text.includes('connection refused')
    ) {
        return 'network';
    }
    if (status === 408 || text.includes('timeout') || text.includes('timed out') || text.includes('aborted')) {
        return 'timeout';
    }
    if (status === 429 || text.includes('rate limit') || text.includes('resource_exhausted') || text.includes('quota')) {
        return 'rate_limit';
    }
    if (status === 401 || status === 403 || text.includes('unauthorized') || text.includes('invalid api key') || text.includes('permission_denied')) {
        return 'auth';
    }
    if (status === 402 || text.includes('billing') || text.includes('insufficient quota') || text.includes('payment required')) {
        return 'billing';
    }
    if (text.includes('context window') || text.includes('context length') || text.includes('maximum context') || text.includes('too many tokens')) {
        return 'context_overflow';
    }
    if (status !== undefined && status >= 500) {
        return 'server_error';
    }
    if (text.includes('server_error') || text.includes('internal server error') || text.includes('temporarily unavailable') || text.includes('overloaded')) {
        return 'server_error';
    }
    return 'unknown';
}

function isRetryableCodexFailure(kind: CodexFailureKind): boolean {
    return kind === 'network' || kind === 'timeout' || kind === 'rate_limit' || kind === 'server_error';
}

export function getCodexFailureInfo(error: unknown): CodexFailureInfo {
    const err = error as { message?: string; status?: number };
    const message = String(err?.message ?? error ?? 'Unknown Codex error');
    const status = typeof err?.status === 'number' ? err.status : undefined;
    const kind = classifyCodexFailureKind(buildCodexErrorSearchText(error) || message, status);
    return {
        kind,
        retryable: isRetryableCodexFailure(kind),
        status,
        message,
    };
}

function buildCodexError(message: string, status?: number): Error {
    const error = new Error(message);
    if (typeof status === 'number') {
        (error as any).status = status;
    }
    const failure = getCodexFailureInfo(error);
    (error as any).codexFailureKind = failure.kind;
    (error as any).retryable = failure.retryable;
    return error;
}

export function normalizeCodexReasoningEffort(value?: string): OpenAICodexReasoningEffort {
    switch (value) {
        case 'low':
        case 'medium':
        case 'high':
        case 'xhigh':
            return value;
        case 'very_high':
            return 'xhigh';
        default:
            return DEFAULT_CODEX_REASONING_EFFORT;
    }
}

function normalizeCodexNativeSearchMode(value?: string): OpenAICodexNativeSearchMode {
    return value === 'live' ? 'live' : DEFAULT_CODEX_NATIVE_SEARCH_MODE;
}

function normalizeCodexTextVerbosity(value?: string): OpenAICodexTextVerbosity {
    return value === 'low' || value === 'high' ? value : DEFAULT_CODEX_TEXT_VERBOSITY;
}

function isAbortLikeCodexError(error: unknown): boolean {
    const text = buildCodexErrorSearchText(error);
    return text.includes('aborterror') || text.includes('aborted');
}

function isExternallyAbortedCodexRequest(error: unknown, signal?: AbortSignal): boolean {
    return Boolean(signal?.aborted) && isAbortLikeCodexError(error);
}

function isCodexControlChunk(chunk: string): boolean {
    return chunk.startsWith(CONTROL_CHUNK_PREFIX);
}

function isInvalidCodexReplayError(_errorText: string): boolean {
    return false;
}

async function collectCodexStream(gen: AsyncGenerator<string>): Promise<string> {
    const parts: string[] = [];
    for await (const chunk of gen) {
        if (!isCodexControlChunk(chunk)) {
            parts.push(chunk);
        }
    }
    return parts.join('');
}

function extractCodexResponseId(event: unknown): string | undefined {
    if (!event || typeof event !== 'object') return undefined;

    const responseId = (event as any)?.response?.id;
    if (isNonEmptyString(responseId)) {
        return responseId.trim();
    }

    const directResponseId = (event as any)?.response_id;
    if (isNonEmptyString(directResponseId)) {
        return directResponseId.trim();
    }

    return undefined;
}

export function resolveCodexTokens(tokenOverride?: string): string[] {
    const candidates = [
        tokenOverride,
        typeof process !== 'undefined' ? process.env.OPENAI_CODEX_TOKENS : undefined,
        typeof process !== 'undefined' ? process.env.OPENAI_CODEX_TOKEN : undefined,
        typeof process !== 'undefined' ? process.env.CODEX_OAUTH_TOKEN : undefined,
    ];
    const tokens: string[] = [];
    for (const candidate of candidates) {
        if (!candidate || !candidate.trim()) continue;
        const parts = candidate.split(',').map(t => t.trim()).filter(Boolean);
        for (const part of parts) {
            if (!tokens.includes(part)) tokens.push(part);
        }
    }
    return tokens;
}

/**
 * Resuelve un solo token (hacia atrás compatibilidad)
 */
export function resolveCodexToken(tokenOverride?: string): string | undefined {
    return resolveCodexTokens(tokenOverride)[0];
}

/**
 * Construye los headers de atribución requeridos por el backend de Codex.
 * OpenClaw usa originator + version + User-Agent (igual que OpenAI native).
 * Referencia: buildOpenAICodexAttributionPolicy() en provider-attribution.ts
 */
function buildCodexAttributionHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
        originator: 'apa-editor',
        version: '1.0.0',
        'User-Agent': 'apa-editor/1.0.0',
    };

    // Propagar el account ID si está en el entorno (necesario para sesiones multi-cuenta en ChatGPT)
    const accountId = typeof process !== 'undefined' ? process.env.CODEX_ACCOUNT_ID : undefined;
    if (accountId?.trim()) {
        headers['ChatGPT-Account-Id'] = accountId.trim();
    }

    return headers;
}

/**
 * Convierte el historial de mensajes al formato ResponseInput de la Responses API.
 * El proveedor Codex usa el mismo formato que openai-responses.
 * Las imágenes (options.images) se adjuntan al último mensaje de usuario.
 */
function buildCodexInput(
    messages: LLMMessage[],
    images?: { data: string; mimeType: string }[],
): unknown[] {
    const input: unknown[] = [];
    const lastUserIndex = messages.reduce((acc, m, i) => m.role === 'user' ? i : acc, -1);

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const isAssistant = msg.role === 'assistant';
        
        let toolId = (msg as any).toolCallId;
        if (toolId && typeof toolId === 'string' && !toolId.startsWith('fc_')) {
            toolId = 'fc_' + toolId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
            (msg as any).toolCallId = toolId;
        }

        const content: unknown[] = [{ type: isAssistant ? 'output_text' : 'input_text', text: msg.content }];

        // Adjuntar imágenes al último mensaje de usuario (formato OpenAI Responses API)
        if (!isAssistant && i === lastUserIndex && images?.length) {
            for (const img of images) {
                content.push({
                    type: 'input_image',
                    image_url: `data:${img.mimeType};base64,${img.data}`,
                });
            }
        }

        input.push({ role: isAssistant ? 'assistant' : 'user', content });
    }

    return input;
}

export class OpenAICodexProvider implements LLMProvider {
    private readonly model: OpenAICodexModelId;
    private readonly tokens: string[];
    private readonly reasoningEffort: OpenAICodexReasoningEffort;
    private readonly textVerbosity: OpenAICodexTextVerbosity;
    private readonly nativeWebSearchEnabled: boolean;
    private readonly nativeWebSearchMode: OpenAICodexNativeSearchMode;
    private readonly nativeWebSearchAllowedDomains?: string[];
    private readonly nativeWebSearchContextSize?: OpenAICodexNativeSearchContextSize;

    constructor(
        tokenOverride?: string,
        model: OpenAICodexModelId = DEFAULT_CODEX_MODEL,
        reasoningEffort: OpenAICodexReasoningEffort = DEFAULT_CODEX_REASONING_EFFORT,
        textVerbosity: OpenAICodexTextVerbosity = DEFAULT_CODEX_TEXT_VERBOSITY,
        nativeWebSearchEnabled: boolean = false,
        nativeWebSearchMode: OpenAICodexNativeSearchMode = DEFAULT_CODEX_NATIVE_SEARCH_MODE,
        nativeWebSearchAllowedDomains?: string[],
        nativeWebSearchContextSize?: OpenAICodexNativeSearchContextSize,
    ) {
        this.tokens = resolveCodexTokens(tokenOverride);
        this.model = model;
        this.reasoningEffort = normalizeCodexReasoningEffort(reasoningEffort);
        this.textVerbosity = normalizeCodexTextVerbosity(textVerbosity);
        this.nativeWebSearchEnabled = nativeWebSearchEnabled;
        this.nativeWebSearchMode = normalizeCodexNativeSearchMode(nativeWebSearchMode);
        this.nativeWebSearchAllowedDomains = nativeWebSearchAllowedDomains;
        this.nativeWebSearchContextSize = nativeWebSearchContextSize;
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        _options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const includeThoughts = _options?.includeThoughts !== false;
        if (this.tokens.length === 0) {
            throw new Error(
                'OpenAI Codex: no OAuth token disponible. ' +
                'Configura OPENAI_CODEX_TOKEN en las variables de entorno o en la configuración del proveedor.',
            );
        }

        let currentTokenIndex = 0;
        const url = `${OPENAI_CODEX_BASE_URL}/responses`;
        const turnId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2);
        const requestSessionId = (_options as any)?.sessionId ?? turnId;
        
        const headers: Record<string, string> = {
            ...buildCodexAttributionHeaders(),
            'Content-Type': 'application/json',
            'Accept': 'text/event-stream',
            'x-client-request-id': turnId,
            'x-apa-session-id': requestSessionId,
            'x-apa-turn-id': turnId,
            'OpenAI-Beta': 'responses=experimental',
        };

        const body: Record<string, unknown> = {
            model: this.model as string,
            instructions: system?.trim() || 'You are a helpful assistant.',
            input: buildCodexInput(messages, _options?.images),
            reasoning: { effort: this.reasoningEffort, summary: 'auto' },
            text: { verbosity: normalizeCodexTextVerbosity((_options as any)?.codexTextVerbosity ?? this.textVerbosity) },
            stream: true,
            store: false, // Requerido explícitamente por el shim de Codex
            prompt_cache_key: requestSessionId,
            include: ["reasoning.encrypted_content"],
        };
        const fullInput = body.input;
        let usePreviousResponseId = false;
        let resumeFallbackApplied = false;
        let finalTools: unknown[] = [];
        if (Array.isArray((_options as any)?.tools)) {
            finalTools = (_options as any).tools.map((t: any) => {
                 if (t.type === 'function' && t.function?.parameters) {
                     return {
                         ...t,
                         function: {
                             ...t.function,
                             strict: true,
                             parameters: {
                                 ...t.function.parameters,
                                 additionalProperties: false
                             }
                         }
                     };
                 }
                 return t;
            });
        }

        if (this.nativeWebSearchEnabled) {
            const tool: any = {
                type: 'web_search',
                external_web_access: this.nativeWebSearchMode === 'live',
            };
            if (this.nativeWebSearchAllowedDomains && this.nativeWebSearchAllowedDomains.length > 0) {
                tool.filters = { allowed_domains: this.nativeWebSearchAllowedDomains };
            }
            if (this.nativeWebSearchContextSize) {
                tool.search_context_size = this.nativeWebSearchContextSize;
            }
            finalTools.push(tool);
        }

        if (finalTools.length > 0) {
            body.tools = finalTools;
            body.tool_choice = "auto";
            body.parallel_tool_calls = true;
        }

        let response: Response | null = null;
        let lastError: Error | null = null;
        const maxRetries = 3;
        const baseDelayMs = 1500;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                const currentToken = this.tokens[currentTokenIndex];
                headers['Authorization'] = `Bearer ${currentToken}`;
                headers['x-apa-turn-attempt'] = attempt.toString();
                response = await fetch(url, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(body),
                    signal: _options?.signal ?? AbortSignal.timeout(600_000),
                });

                if (response.ok) {
                    break;
                }

                const errorText = await response.text();
                if (
                    (response.status === 400 || response.status === 404 || response.status === 422) &&
                    usePreviousResponseId &&
                    !resumeFallbackApplied &&
                    isInvalidCodexReplayError(errorText)
                ) {
                    warn('[Codex Provider] previous_response_id inválido/expirado; reintentando sin continuidad y con contexto completo');
                    body.input = fullInput;
                    delete body.previous_response_id;
                    usePreviousResponseId = false;
                    resumeFallbackApplied = true;
                    continue;
                }
                
                let friendlyMessage: string | undefined;
                try {
                    const parsed = JSON.parse(errorText);
                    const code = parsed?.error?.code || parsed?.error?.type;
                    if (response.status === 429 || (code && /usage_limit_reached|usage_not_included|rate_limit_exceeded/i.test(code))) {
                        const plan = parsed?.error?.plan_type ? ` (plan ${parsed.error.plan_type.toLowerCase()})` : "";
                        const mins = parsed?.error?.resets_at ? Math.max(0, Math.round((parsed.error.resets_at * 1000 - Date.now()) / 60000)) : undefined;
                        const when = mins !== undefined ? ` Inténtalo de nuevo en ~${mins} min.` : "";
                        friendlyMessage = `Límite de uso de ChatGPT alcanzado${plan}.${when}`.trim();
                    }
                } catch { /* ignorar */ }

                const err = buildCodexError(friendlyMessage || `Codex API error [${response.status}]: ${errorText || '(no body)'}`, response.status);
                
                const kind = (err as any).codexFailureKind;
                if ((kind === 'rate_limit' || kind === 'auth') && this.tokens.length > 1) {
                    warn(`[Codex Provider] Token rechazado (${kind}), index ${currentTokenIndex}, rotando auth para reintento...`);
                     currentTokenIndex = (currentTokenIndex + 1) % this.tokens.length;
                     (err as any).retryable = true; // Forzar el retry tras rotar!
                }

                if (!(err as any).retryable || attempt === maxRetries) {
                    throw err;
                }
                lastError = err;
            } catch (e: any) {
                if (isExternallyAbortedCodexRequest(e, _options?.signal)) {
                    throw e;
                }

                const failure = getCodexFailureInfo(e);
                if (!failure.retryable) {
                    throw e;
                }
                lastError = e;
                if (attempt === maxRetries) break;
            }

            warn(`[Codex Provider] Fallo de conexión o rate limit (intento ${attempt + 1}/${maxRetries}), reintentando con backoff preventivo...`);
            await new Promise((res) => setTimeout(res, baseDelayMs * Math.pow(2, attempt)));
        }

        if (!response || !response.ok) {
            throw lastError ?? new Error('Codex API error: fallaron todos los reintentos');
        }

        const reader = response.body?.getReader();
        if (!reader) {
            throw new Error('Codex: response body no disponible para streaming');
        }

        const decoder = new TextDecoder();
        let buffer = '';
        let shouldTerminateStream = false;
        let emittedSessionId: string | undefined;

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() ?? '';

                for (const line of lines) {
                    const trimmedLine = line.trim();
                    if (!trimmedLine || !trimmedLine.startsWith('data: ')) continue;

                    const data = trimmedLine.slice(6);
                    if (data === '[DONE]') {
                        shouldTerminateStream = true;
                        break;
                    }

                    let event: any;
                    try {
                        event = JSON.parse(data);
                    } catch (e) {
                        warn(`Error al parsear evento SSE de Codex: ${e instanceof Error ? e.message : String(e)}`);
                        continue;
                    }

                    const type = typeof event.type === 'string' ? event.type : '';
                    const responseId = extractCodexResponseId(event);
                    if (responseId && responseId !== emittedSessionId) {
                        emittedSessionId = responseId;
                        _options?.onSessionId?.(responseId);
                    }

                    if (type === 'response.output_text.delta') {
                        const delta = event.delta;
                        if (typeof delta === 'string' && delta) {
                            yield delta;
                        }
                    } else if (type === 'response.refusal.delta') {
                        const delta = event.delta;
                        if (typeof delta === 'string' && delta) {
                            yield delta;
                        }
                    } else if (type === 'response.reasoning_summary_text.delta') {
                        const delta = event.delta;
                        if (includeThoughts && typeof delta === 'string' && delta) {
                            yield `${THOUGHT_CHUNK_PREFIX}${delta}`;
                        }
                    } else if (type === 'response.completed') {
                        const usage = event.response?.usage;
                        if (usage) {
                            const cached = usage.input_tokens_details?.cached_tokens || 0;
                            const input = (usage.input_tokens || 0) - cached;
                            (_options as any)?.onUsage?.({
                                inputTokens: input,
                                outputTokens: usage.output_tokens || 0,
                                cachedTokens: cached,
                                totalTokens: usage.total_tokens || 0
                            });
                        }
                    } else if (type === 'error') {
                        const code = event.code ?? 'unknown';
                        const msg = event.message ?? 'Unknown error';
                        throw buildCodexError(`Codex API error [${code}]: ${msg}`);
                    } else if (type === 'response.failed') {
                        const responseObj = event.response;
                        const errMsg = responseObj?.error
                            ? `${responseObj.error.code ?? 'unknown'}: ${responseObj.error.message ?? 'no message'}`
                            : responseObj?.incomplete_details?.reason
                                ? `incomplete: ${responseObj.incomplete_details.reason}`
                                : 'Unknown Codex error';
                        throw buildCodexError(`Codex stream failed: ${errMsg}`);
                    }
                }
                if (shouldTerminateStream) break;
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
        return collectCodexStream(this.stream(system, messages, options));
    }
}

/**
 * Verifica si hay un token Codex disponible en el entorno.
 * Útil para el frontend al determinar si el proveedor está disponible.
 */
export function hasCodexToken(tokenOverride?: string): boolean {
    return Boolean(resolveCodexToken(tokenOverride));
}

/**
 * Describe el estado del proveedor Codex para logging/debug.
 */
export function describeCodexProvider(model: OpenAICodexModelId, hasToken: boolean): string {
    const tokenStatus = hasToken ? 'token disponible' : 'sin token OAuth';
    return `openai-codex (${model}) @ ${OPENAI_CODEX_BASE_URL} — ${tokenStatus}`;
}

export const openaiCodexDefinition = {
    id: 'openai-codex' as const,
    label: 'GPT Codex',
    extractConfig: (body: Record<string, unknown>) => ({
        codexToken: body.codexToken,
        codexModel: body.codexModel,
        codexReasoningEffort: normalizeCodexReasoningEffort(
            typeof body.codexReasoningEffort === 'string' ? body.codexReasoningEffort : undefined,
        ),
        codexTextVerbosity: normalizeCodexTextVerbosity(
            typeof body.codexTextVerbosity === 'string' ? body.codexTextVerbosity : undefined,
        ),
        codexNativeWebSearchEnabled: body.codexNativeWebSearchEnabled === true,
        codexNativeWebSearchMode: normalizeCodexNativeSearchMode(
            typeof body.codexNativeWebSearchMode === 'string' ? body.codexNativeWebSearchMode : undefined,
        ),
        codexNativeWebSearchAllowedDomains: Array.isArray(body.codexNativeWebSearchAllowedDomains) ? body.codexNativeWebSearchAllowedDomains.filter(i => typeof i === 'string') : undefined,
        codexNativeWebSearchContextSize: (body.codexNativeWebSearchContextSize === 'low' || body.codexNativeWebSearchContextSize === 'medium' || body.codexNativeWebSearchContextSize === 'high') ? body.codexNativeWebSearchContextSize : undefined,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new OpenAICodexProvider(
        config.codexToken as string | undefined,
        config.codexModel as OpenAICodexModelId | undefined,
        config.codexReasoningEffort as OpenAICodexReasoningEffort | undefined,
        config.codexTextVerbosity as OpenAICodexTextVerbosity | undefined,
        config.codexNativeWebSearchEnabled === true,
        config.codexNativeWebSearchMode as OpenAICodexNativeSearchMode | undefined,
        config.codexNativeWebSearchAllowedDomains as string[] | undefined,
        config.codexNativeWebSearchContextSize as OpenAICodexNativeSearchContextSize | undefined,
    ),
};
