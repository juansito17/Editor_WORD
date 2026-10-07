import { buildResponsesInput } from '../responsesInput';
import { attachLegacyImages } from '@/lib/media/messageImages';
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
import { info, warn } from '@/lib/logger';
import { readSseData } from '../streaming';
import {
    CODEX_REASONING_ITEM_CHUNK_PREFIX,
    CodexAgentToolAccumulator,
    encodeCodexToolCallChunk,
    extractCodexReasoningItem,
    parseCodexNativeWebSearchEvents,
} from './codex/agent-transport';
import { resolveCodexCredential } from './codex/credentials';
import {
    CODEX_CLIENT_ORIGINATOR,
    CODEX_CLIENT_VERSION,
    DEFAULT_CODEX_MODEL_ID,
    discoverCodexModels,
    normalizeCodexModelId,
} from './codex/models';
import {
    applyCodexPayloadPolicy,
    isInvalidCodexReplayError,
    normalizeCodexNativeWebSearchUserLocation,
    normalizeCodexServiceTier,
    type CodexNativeWebSearchUserLocation,
} from './codex/payload-policy';

export const OPENAI_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';

/** Modelos conocidos; el catálogo autenticado del backend tiene prioridad. */
export type OpenAICodexModelId =
    | 'gpt-6.1-sol'
    | 'gpt-6-sol'
    | 'gpt-6-astra'
    | 'gpt-6-luna'
    | 'gpt-5.6'
    | 'gpt-5.6-sol'
    | 'gpt-5.6-terra'
    | 'gpt-5.6-luna'
    | 'gpt-5.5'
    | 'gpt-5.4'
    | 'gpt-5.4-mini'
    | 'gpt-5.3-codex'
    | 'gpt-5.2-codex'
    | 'gpt-5.2'
    | 'gpt-5.1'
    | 'o3'
    | string;

export type OpenAICodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type OpenAICodexTextVerbosity = 'low' | 'medium' | 'high';
export type OpenAICodexNativeSearchMode = 'cached' | 'live';
export type OpenAICodexNativeSearchContextSize = 'low' | 'medium' | 'high';

export const DEFAULT_CODEX_MODEL: OpenAICodexModelId = DEFAULT_CODEX_MODEL_ID;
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

function describeCodexTools(tools: unknown): { count: number; names: string[] } {
    if (!Array.isArray(tools)) return { count: 0, names: [] };
    const names = tools
        .map(tool => {
            if (!tool || typeof tool !== 'object') return undefined;
            const record = tool as Record<string, any>;
            if (record.type === 'function') return String(record.name ?? record.function?.name ?? '').trim();
            if (record.type) return String(record.type);
            return undefined;
        })
        .filter((name): name is string => Boolean(name));
    return { count: tools.length, names: names.slice(0, 12) };
}

function isCodexExpiredTokenResponse(errorText: string, status: number): boolean {
    return status === 401 && /token_expired|authentication token is expired|expired/i.test(errorText);
}

function isCodexControlChunk(chunk: string): boolean {
    return chunk.startsWith(CONTROL_CHUNK_PREFIX);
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

async function resolveCodexAuthHeaders(tokenOverride?: string, options?: LLMStreamOptions, forceRefresh = false): Promise<{
    tokens: string[];
    accountId?: string;
    source?: string;
}> {
    const credential = await resolveCodexCredential(tokenOverride, { forceRefresh });
    if (credential?.refreshedCredentials) {
        info(`[openai-codex] credentials refreshed source=${credential.source} accountId=${credential.refreshedCredentials.accountId ? 'present' : 'none'}`);
        options?.onCodexCredentialsRefreshed?.(credential.refreshedCredentials);
    }
    if (credential?.accessToken) {
        return {
            tokens: [credential.accessToken],
            accountId: credential.accountId,
            source: credential.source,
        };
    }
    return {
        tokens: resolveCodexTokens(tokenOverride),
        accountId: typeof process !== 'undefined' ? process.env.CODEX_ACCOUNT_ID?.trim() || undefined : undefined,
    };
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
        originator: CODEX_CLIENT_ORIGINATOR,
        version: CODEX_CLIENT_VERSION,
        'User-Agent': `${CODEX_CLIENT_ORIGINATOR}/${CODEX_CLIENT_VERSION}`,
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
function buildCodexInput(messages: LLMMessage[], images?: { data: string; mimeType: string }[]): unknown[] {
    return buildResponsesInput('', attachLegacyImages(messages, images));
}

/**
 * The model to request: the configured one when the account offers it,
 * otherwise the account's first listed model. A ChatGPT plan only serves the
 * models of its catalog, and any other model fails the whole request.
 */
export async function resolveAvailableCodexModel(model: string, token: string | undefined, accountId?: string): Promise<string> {
    const catalog = { source: 'static' as 'static' | 'authenticated' };
    const available = await discoverCodexModels({ token, accountId, onSource: value => { catalog.source = value; } });
    if (catalog.source !== 'authenticated' || available.length === 0 || available.some(item => item.id === model)) return model;
    warn(`[openai-codex] el modelo ${model} no está disponible para esta cuenta; se usa ${available[0].id}`);
    codexModelSubstitutions.set(`${accountId ?? ''}:${model}`, available[0].id);
    return available[0].id;
}

/** Models a ChatGPT account rejected, with the model used instead, so later requests skip the failed attempt. */
const codexModelSubstitutions = new Map<string, string>();

export class OpenAICodexProvider implements LLMProvider {
    private readonly model: OpenAICodexModelId;
    private readonly tokenOverride?: string;
    private readonly tokens: string[];
    private readonly reasoningEffort: OpenAICodexReasoningEffort;
    private readonly textVerbosity: OpenAICodexTextVerbosity;
    private readonly nativeWebSearchEnabled: boolean;
    private readonly nativeWebSearchMode: OpenAICodexNativeSearchMode;
    private readonly nativeWebSearchAllowedDomains?: string[];
    private readonly nativeWebSearchContextSize?: OpenAICodexNativeSearchContextSize;
    private readonly nativeWebSearchUserLocation?: CodexNativeWebSearchUserLocation;
    private readonly serviceTier?: 'auto' | 'default' | 'flex' | 'priority';

    constructor(
        tokenOverride?: string,
        model: OpenAICodexModelId = DEFAULT_CODEX_MODEL,
        reasoningEffort: OpenAICodexReasoningEffort = DEFAULT_CODEX_REASONING_EFFORT,
        textVerbosity: OpenAICodexTextVerbosity = DEFAULT_CODEX_TEXT_VERBOSITY,
        nativeWebSearchEnabled: boolean = false,
        nativeWebSearchMode: OpenAICodexNativeSearchMode = DEFAULT_CODEX_NATIVE_SEARCH_MODE,
        nativeWebSearchAllowedDomains?: string[],
        nativeWebSearchContextSize?: OpenAICodexNativeSearchContextSize,
        nativeWebSearchUserLocation?: CodexNativeWebSearchUserLocation | 'auto' | 'default' | 'flex' | 'priority',
        serviceTier?: 'auto' | 'default' | 'flex' | 'priority',
    ) {
        this.tokenOverride = tokenOverride;
        this.tokens = resolveCodexTokens(tokenOverride);
        this.model = normalizeCodexModelId(model) as OpenAICodexModelId;
        this.reasoningEffort = normalizeCodexReasoningEffort(reasoningEffort);
        this.textVerbosity = normalizeCodexTextVerbosity(textVerbosity);
        this.nativeWebSearchEnabled = nativeWebSearchEnabled;
        this.nativeWebSearchMode = normalizeCodexNativeSearchMode(nativeWebSearchMode);
        this.nativeWebSearchAllowedDomains = nativeWebSearchAllowedDomains;
        this.nativeWebSearchContextSize = nativeWebSearchContextSize;
        this.nativeWebSearchUserLocation = typeof nativeWebSearchUserLocation === 'string'
            ? undefined
            : nativeWebSearchUserLocation;
        this.serviceTier = typeof nativeWebSearchUserLocation === 'string'
            ? nativeWebSearchUserLocation
            : serviceTier;
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        _options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const includeThoughts = _options?.includeThoughts !== false;
        const effectiveTokenOverride = (_options as any)?.codexToken ?? this.tokenOverride;
        let auth = await resolveCodexAuthHeaders(effectiveTokenOverride, _options);
        let tokens = auth.tokens.length > 0 ? auth.tokens : this.tokens;
        if (tokens.length === 0) {
            throw new Error(
                'OpenAI Codex: no hay una sesión disponible. ' +
                'Ejecuta `codex login` una vez o configura OPENAI_CODEX_TOKEN para un override manual.',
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
            session_id: requestSessionId,
            'x-apa-session-id': requestSessionId,
            'x-apa-turn-id': turnId,
            'OpenAI-Beta': 'responses=experimental',
        };
        if (auth.accountId) {
            headers['ChatGPT-Account-Id'] = auth.accountId;
        }

        const body: Record<string, unknown> = {
            model: codexModelSubstitutions.get(`${auth.accountId ?? ''}:${this.model}`) ?? this.model,
            instructions: system?.trim() || 'You are a helpful assistant.',
            input: Array.isArray(_options?.codexInputItems)
                ? _options.codexInputItems
                : buildCodexInput(messages, _options?.images),
            store: false, // Requerido explícitamente por el shim de Codex
        };
        const fullInput = body.input;
        let usePreviousResponseId = Boolean(_options?.resumeSessionId?.trim());
        let resumeFallbackApplied = false;
        applyCodexPayloadPolicy(body, {
            reasoningEffort: this.reasoningEffort,
            textVerbosity: normalizeCodexTextVerbosity((_options as any)?.codexTextVerbosity ?? this.textVerbosity),
            serviceTier: normalizeCodexServiceTier((_options as any)?.codexServiceTier) ?? this.serviceTier,
            promptCacheKey: requestSessionId,
            previousResponseId: _options?.resumeSessionId,
            nativeWebSearchEnabled: this.nativeWebSearchEnabled,
            nativeWebSearchMode: this.nativeWebSearchMode,
            nativeWebSearchAllowedDomains: this.nativeWebSearchAllowedDomains,
            nativeWebSearchContextSize: this.nativeWebSearchContextSize,
            nativeWebSearchUserLocation: normalizeCodexNativeWebSearchUserLocation((_options as any)?.codexNativeWebSearchUserLocation)
                ?? this.nativeWebSearchUserLocation,
            requestedTools: Array.isArray((_options as any)?.tools) ? (_options as any).tools : undefined,
        });
        if (usePreviousResponseId && !Array.isArray(_options?.codexInputItems) && Array.isArray(body.input) && body.input.length > 0) {
            body.input = [body.input[body.input.length - 1]];
        }
        const toolSummary = describeCodexTools(body.tools);
        info(
            `[openai-codex] request model=${body.model} authSource=${auth.source ?? 'legacy'} ` +
            `tokens=${tokens.length} accountId=${auth.accountId ? 'present' : 'none'} ` +
            `replay=${usePreviousResponseId ? 'previous_response_id' : 'full_context'} ` +
            `inputItems=${Array.isArray(body.input) ? body.input.length : 1} ` +
            `tools=${toolSummary.count}${toolSummary.names.length ? ` [${toolSummary.names.join(', ')}${toolSummary.count > toolSummary.names.length ? ', ...' : ''}]` : ''} ` +
            `nativeWeb=${this.nativeWebSearchEnabled ? this.nativeWebSearchMode : 'off'} ` +
            `serviceTier=${String((body as any).service_tier ?? this.serviceTier ?? 'default')}`,
        );

        let response: Response | null = null;
        let lastError: Error | null = null;
        let expiredOverrideFallbackApplied = false;
        let authFileRefreshAttempted = false;
        let modelFallbackApplied = false;
        const maxRetries = 3;
        const baseDelayMs = 1500;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                const currentToken = tokens[currentTokenIndex];
                const requestHeaders = {
                    ...headers,
                    Authorization: `Bearer ${currentToken}`,
                    'x-apa-turn-attempt': attempt.toString(),
                };
                response = await fetch(url, {
                    method: 'POST',
                    headers: requestHeaders,
                    body: JSON.stringify(body),
                    signal: _options?.signal ?? AbortSignal.timeout(600_000),
                });

                if (response.ok) {
                    break;
                }

                const errorText = await response.text();
                if (
                    (response.status === 401 || response.status === 403) &&
                    !authFileRefreshAttempted &&
                    auth.source === 'auth-file'
                ) {
                    const refreshedAuth = await resolveCodexAuthHeaders(undefined, _options, true);
                    authFileRefreshAttempted = true;
                    if (refreshedAuth.tokens.length > 0 && refreshedAuth.tokens[0] !== tokens[currentTokenIndex]) {
                        warn('[Codex Provider] sesión local rechazada; renovando credenciales de Codex y reintentando.');
                        info(`[openai-codex] auth refresh source=${auth.source} -> ${refreshedAuth.source ?? 'legacy'}`);
                        auth = refreshedAuth;
                        tokens = refreshedAuth.tokens;
                        currentTokenIndex = 0;
                        if (auth.accountId) {
                            headers['ChatGPT-Account-Id'] = auth.accountId;
                        }
                        continue;
                    }
                }
                if (
                    isCodexExpiredTokenResponse(errorText, response.status) &&
                    !expiredOverrideFallbackApplied &&
                    (auth.source === 'override' || auth.source === 'override-json')
                ) {
                    const fallbackAuth = await resolveCodexAuthHeaders(undefined, _options);
                    if (fallbackAuth.tokens.length > 0 && fallbackAuth.tokens[0] !== tokens[currentTokenIndex]) {
                        warn('[Codex Provider] token override expirado; reintentando con credenciales de entorno/CLI.');
                        info(`[openai-codex] auth fallback source=${auth.source ?? 'unknown'} -> ${fallbackAuth.source ?? 'legacy'} tokens=${fallbackAuth.tokens.length}`);
                        auth = fallbackAuth;
                        tokens = fallbackAuth.tokens;
                        currentTokenIndex = 0;
                        if (auth.accountId) {
                            headers['ChatGPT-Account-Id'] = auth.accountId;
                        }
                        expiredOverrideFallbackApplied = true;
                        continue;
                    }
                }
                if (response.status === 400 && !modelFallbackApplied && /model.{0,80}not supported|unsupported model|model_not_found/i.test(errorText)) {
                    modelFallbackApplied = true;
                    const fallbackModel = await resolveAvailableCodexModel(String(body.model), tokens[currentTokenIndex], auth.accountId);
                    if (fallbackModel !== body.model) {
                        body.model = fallbackModel;
                        continue;
                    }
                }
                if (
                    (response.status === 400 || response.status === 404 || response.status === 422) &&
                    usePreviousResponseId &&
                    !resumeFallbackApplied &&
                    isInvalidCodexReplayError(errorText)
                ) {
                    warn('[Codex Provider] previous_response_id inválido/expirado; reintentando sin continuidad y con contexto completo');
                    info('[openai-codex] replay fallback previous_response_id -> full_context');
                    body.input = fullInput;
                    delete body.previous_response_id;
                    usePreviousResponseId = false;
                    resumeFallbackApplied = true;
                    continue;
                }
                
                let friendlyMessage: string | undefined;
                let usageLimitResetSeconds: number | undefined;
                try {
                    const parsed = JSON.parse(errorText);
                    const code = parsed?.error?.code || parsed?.error?.type;
                    if (response.status === 401 || response.status === 403) {
                        friendlyMessage = 'La sesión de Codex no es válida o caducó. Ejecuta `codex login` una vez para renovarla; no necesitas pegar el token en el editor.';
                    } else if (response.status === 429 || (code && /usage_limit_reached|usage_not_included|rate_limit_exceeded/i.test(code))) {
                        const plan = parsed?.error?.plan_type ? ` (plan ${parsed.error.plan_type.toLowerCase()})` : "";
                        const mins = parsed?.error?.resets_at ? Math.max(0, Math.round((parsed.error.resets_at * 1000 - Date.now()) / 60000)) : undefined;
                        const when = mins !== undefined ? ` Inténtalo de nuevo en ~${mins} min.` : "";
                        friendlyMessage = `Límite de uso de ChatGPT alcanzado${plan}.${when}`.trim();
                        if (code && /usage_limit_reached|usage_not_included/i.test(code)) {
                            usageLimitResetSeconds = parsed?.error?.resets_at
                                ? Math.max(0, Math.round(parsed.error.resets_at - Date.now() / 1000))
                                : 0;
                        }
                    }
                } catch { /* ignorar */ }

                const err = buildCodexError(friendlyMessage || `Codex API error [${response.status}]: ${errorText || '(no body)'}`, response.status);
                if (usageLimitResetSeconds !== undefined) {
                    // The plan's usage window is exhausted: retrying before it resets only spends calls.
                    (err as any).usageLimit = true;
                    (err as any).retryAfter = usageLimitResetSeconds;
                    (err as any).retryable = false;
                }

                const kind = (err as any).codexFailureKind;
                if ((kind === 'rate_limit' || kind === 'auth') && tokens.length > 1) {
                    warn(`[Codex Provider] Token rechazado (${kind}), index ${currentTokenIndex}, rotando auth para reintento...`);
                     currentTokenIndex = (currentTokenIndex + 1) % tokens.length;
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
                if (!failure.retryable || e?.retryable === false) {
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

        if (!response.body) throw new Error('Codex: response body no disponible para streaming');
        let emittedSessionId: string | undefined;
        let emittedThought = false;
        let finished = false;
        const toolAccumulator = new CodexAgentToolAccumulator({ emitDrafts: _options?.emitToolDrafts });
        for await (const data of readSseData(response.body)) {
            if (data === '[DONE]') { finished = true; break; }
            let event: any;
            try { event = JSON.parse(data); } catch { throw new Error('Codex: evento de streaming inválido.'); }
            const type = typeof event.type === 'string' ? event.type : '';
            for (const webSearchEvent of parseCodexNativeWebSearchEvents(event)) {
                try {
                    await _options?.onCodexWebSearchEvent?.(webSearchEvent);
                } catch (error) {
                    warn(`[openai-codex] no se pudo publicar evento web_search: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
            if (_options?.emitReasoningItems) {
                const reasoningItem = extractCodexReasoningItem(event);
                if (reasoningItem) yield `${CODEX_REASONING_ITEM_CHUNK_PREFIX}${JSON.stringify(reasoningItem)}`;
            }
            const toolCall = toolAccumulator.ingest(event);
            if (toolCall) {
                info(`[openai-codex] tool_call name=${toolCall.name} id=${toolCall.id}`);
                await _options?.onToolCall?.(toolCall);
                yield encodeCodexToolCallChunk(toolCall);
            }
            yield* toolAccumulator.takeDrafts();
            const responseId = extractCodexResponseId(event);
            if (responseId && responseId !== emittedSessionId) {
                emittedSessionId = responseId;
                info(`[openai-codex] response_id=${responseId}`);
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
                    emittedThought = true;
                    yield `${THOUGHT_CHUNK_PREFIX}${delta}`;
                }
            } else if (type === 'response.reasoning_summary_part.added') {
                // Each summary part is its own paragraph (every reasoning item
                // restarts its part index); without a break their titles run together.
                if (includeThoughts && emittedThought) yield `${THOUGHT_CHUNK_PREFIX}\n\n`;
            } else if (type === 'response.completed') {
                finished = true;
                const usage = event.response?.usage;
                if (usage) {
                    yield `\x00USAGE\x00${JSON.stringify({ model: body.model, usage })}`;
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
            } else if (type === 'response.failed' || type === 'response.incomplete') {
                const responseObj = event.response;
                const errMsg = responseObj?.error
                    ? `${responseObj.error.code ?? 'unknown'}: ${responseObj.error.message ?? 'no message'}`
                    : responseObj?.incomplete_details?.reason
                        ? `incomplete: ${responseObj.incomplete_details.reason}`
                        : 'Unknown Codex error';
                throw buildCodexError(`Codex stream failed: ${errMsg}`);
            }
        }
        if (!finished) throw new Error('Codex: stream incompleto.');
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
        codexServiceTier: normalizeCodexServiceTier(body.codexServiceTier) ?? normalizeCodexServiceTier(process.env.OPENAI_CODEX_SERVICE_TIER),
        codexNativeWebSearchEnabled: body.codexNativeWebSearchEnabled === true,
        codexNativeWebSearchMode: normalizeCodexNativeSearchMode(
            typeof body.codexNativeWebSearchMode === 'string' ? body.codexNativeWebSearchMode : undefined,
        ),
        codexNativeWebSearchAllowedDomains: Array.isArray(body.codexNativeWebSearchAllowedDomains) ? body.codexNativeWebSearchAllowedDomains.filter(i => typeof i === 'string') : undefined,
        codexNativeWebSearchContextSize: (body.codexNativeWebSearchContextSize === 'low' || body.codexNativeWebSearchContextSize === 'medium' || body.codexNativeWebSearchContextSize === 'high') ? body.codexNativeWebSearchContextSize : undefined,
        codexNativeWebSearchUserLocation: normalizeCodexNativeWebSearchUserLocation(body.codexNativeWebSearchUserLocation),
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
        config.codexNativeWebSearchUserLocation as CodexNativeWebSearchUserLocation | undefined,
        config.codexServiceTier as 'auto' | 'default' | 'flex' | 'priority' | undefined,
    ),
};

export { discoverCodexModels, normalizeCodexModelId };
