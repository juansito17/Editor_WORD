import { assertPersonalEdition } from '@/lib/edition';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readSseData } from './llm/streaming';
import { FunctionCallAccumulator, type CompatibleMessage } from './llm/toolPayloads';
import {
    DEFAULT_GITHUB_COPILOT_MODEL,
    type GitHubCopilotReasoningEffort,
    normalizeGitHubCopilotReasoningEffort,
    normalizeGitHubCopilotModel,
} from './githubCopilotModels';

const COPILOT_TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token';
export const DEFAULT_COPILOT_API_BASE_URL = 'https://api.individual.githubcopilot.com';
const DEFAULT_COPILOT_EDITOR_VERSION = 'vscode/1.99.3';
const DEFAULT_COPILOT_PLUGIN_VERSION = 'github.copilot-chat/0.38.2';
const DEFAULT_COPILOT_USER_AGENT = 'GitHubCopilotChat/0.38.2';

type CachedCopilotToken = {
    token: string;
    expiresAt: number;
    updatedAt: number;
    accountHash?: string;
};

type ResolvedGitHubToken = {
    token: string;
    source: string;
};

type CopilotChatMessage = CompatibleMessage;

type CopilotFunctionTool = {
    type: 'function';
    function: {
        name: string;
        description?: string;
        parameters?: Record<string, unknown>;
    };
};

type CopilotToolChoice = 'auto' | 'none' | { type: 'function'; function: { name: string } };

type CreateCopilotChatCompletionOptions = {
    githubToken?: string;
    model?: string;
    reasoningEffort?: GitHubCopilotReasoningEffort;
    messages: CopilotChatMessage[];
    temperature?: number;
    maxTokens?: number;
    tools?: CopilotFunctionTool[];
    toolChoice?: CopilotToolChoice;
    signal?: AbortSignal;
};

type CopilotRequestInitResult = {
    urls: string[];
    init: RequestInit;
};

type CopilotError = Error & {
    code?: string;
};

type CopilotToolCallPayload = {
    function?: {
        name?: unknown;
        arguments?: unknown;
    };
};

type CopilotCompletionPayload = {
    choices?: Array<{
        message?: {
            content?: unknown;
            tool_calls?: unknown;
        };
        delta?: {
            content?: unknown;
        };
    }>;
};

function resolveCopilotTokenCachePath(env: NodeJS.ProcessEnv = process.env): string {
    const home = env.APA_EDITOR_HOME || os.homedir();
    const stateDir = env.APA_EDITOR_STATE_DIR || path.join(home, '.apa-editor');
    return path.join(stateDir, 'credentials', 'github-copilot.token.json');
}

async function loadCachedToken(cachePath: string): Promise<CachedCopilotToken | null> {
    try {
        const raw = await fs.readFile(cachePath, 'utf8');
        const parsed = JSON.parse(raw) as CachedCopilotToken;
        if (typeof parsed?.token !== 'string' || typeof parsed?.expiresAt !== 'number') {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

async function saveCachedToken(cachePath: string, value: CachedCopilotToken): Promise<void> {
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, JSON.stringify(value, null, 2), 'utf8');
}

export function resolveGitHubTokenFromSources(params: {
    githubToken?: string;
    env?: NodeJS.ProcessEnv;
}): ResolvedGitHubToken | null {
    const env = params.env ?? process.env;
    const explicitToken = params.githubToken?.trim();
    if (explicitToken) {
        return {
            token: explicitToken,
            source: 'request:githubToken',
        };
    }

    const envCandidates: Array<[string, string | undefined]> = [
        ['env:COPILOT_GITHUB_TOKEN', env.COPILOT_GITHUB_TOKEN],
        ['env:GH_TOKEN', env.GH_TOKEN],
        ['env:GITHUB_TOKEN', env.GITHUB_TOKEN],
        ['env:GITHUB_PAT', env.GITHUB_PAT],
    ];

    for (const [source, value] of envCandidates) {
        const token = value?.trim();
        if (token) {
            return { token, source };
        }
    }

    return null;
}

function isTokenUsable(cache: CachedCopilotToken, now = Date.now()): boolean {
    return cache.expiresAt - now > 5 * 60 * 1000;
}

function parseCopilotTokenResponse(value: unknown): { token: string; expiresAt: number } {
    if (!value || typeof value !== 'object') {
        throw new Error('Respuesta inesperada del endpoint de GitHub Copilot.');
    }

    const record = value as Record<string, unknown>;
    const token = record.token;
    const expiresAt = record.expires_at;

    if (typeof token !== 'string' || !token.trim()) {
        throw new Error('La respuesta de Copilot no incluyó un token válido.');
    }

    let expiresAtMs: number;
    if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
        expiresAtMs = expiresAt > 10_000_000_000 ? expiresAt : expiresAt * 1000;
    } else if (typeof expiresAt === 'string' && expiresAt.trim()) {
        const parsed = Number.parseInt(expiresAt, 10);
        if (!Number.isFinite(parsed)) {
            throw new Error('La respuesta de Copilot incluyó un expires_at inválido.');
        }
        expiresAtMs = parsed > 10_000_000_000 ? parsed : parsed * 1000;
    } else {
        throw new Error('La respuesta de Copilot no incluyó expires_at.');
    }

    return { token, expiresAt: expiresAtMs };
}

function buildCopilotTokenExchangeError(status: number, detail: string, source: string): Error {
    const trimmedDetail = detail.trim();

    if (status === 404) {
        return new Error(
            'GitHub rechazó el exchange de Copilot con HTTP 404. Eso suele pasar cuando usas un PAT clásico o fine-grained en lugar de un token OAuth de GitHub/Copilot válido para copilot_internal. La implementación actual necesita un token compatible con ese endpoint o un token interno de Copilot ya cacheado.',
        );
    }

    if (status === 401 || status === 403) {
        return new Error(
            `GitHub rechazó el token usado para Copilot (${source}) con HTTP ${status}. Verifica que la cuenta tenga GitHub Copilot activo y que el token sea válido para ese flujo.`,
        );
    }

    return new Error(`Copilot token exchange failed: HTTP ${status}${trimmedDetail ? ` ${trimmedDetail.slice(0, 200)}` : ''}`);
}

function buildCopilotCompletionError(status: number, detail: string, triedUrls: string[]): Error {
    const trimmedDetail = detail.trim();

    if (status === 404) {
        return new Error(`GitHub Copilot devolvió 404 en completions. Se probaron estas rutas: ${triedUrls.join(', ')}.`);
    }

    const err: CopilotError = new Error(`GitHub Copilot error ${status}: ${trimmedDetail || 'sin detalle'}`);
    if (trimmedDetail.includes('model_max_prompt_tokens_exceeded') || trimmedDetail.includes('exceeds the limit')) {
        err.code = 'model_max_prompt_tokens_exceeded';
    }
    return err;
}

export function buildCopilotIdeHeaders(): Record<string, string> {
    return {
        Accept: 'application/json',
        'Editor-Version': DEFAULT_COPILOT_EDITOR_VERSION,
        'Editor-Plugin-Version': DEFAULT_COPILOT_PLUGIN_VERSION,
        'User-Agent': DEFAULT_COPILOT_USER_AGENT,
        'OpenAI-Intent': 'conversation-panel',
        'Copilot-Integration-Id': 'vscode-chat',
    };
}

export function resolveCopilotChatCompletionUrls(baseUrl: string): string[] {
    const trimmedBaseUrl = baseUrl.replace(/\/+$/, '');
    return Array.from(new Set([
        `${trimmedBaseUrl}/chat/completions`,
        `${trimmedBaseUrl}/v1/chat/completions`,
    ]));
}

async function fetchCopilotCompletionResponse(urls: string[], init: RequestInit): Promise<Response> {
    let lastStatus = 0;
    let lastDetail = '';

    for (const url of urls) {
        const response = await fetch(url, init);
        if (response.ok) {
            return response;
        }

        lastStatus = response.status;
        lastDetail = await response.text().catch(() => '');

        if (response.status !== 404) {
            throw buildCopilotCompletionError(response.status, lastDetail, urls);
        }
    }

    throw buildCopilotCompletionError(lastStatus, lastDetail, urls);
}

export function deriveCopilotApiBaseUrlFromToken(token: string): string | null {
    const trimmed = token.trim();
    if (!trimmed) return null;

    const match = trimmed.match(/(?:^|;)\s*proxy-ep=([^;\s]+)/i);
    const proxyEndpoint = match?.[1]?.trim();
    if (!proxyEndpoint) return null;

    const host = proxyEndpoint.replace(/^https?:\/\//, '').replace(/^proxy\./i, 'api.');
    return host ? `https://${host}` : null;
}

export async function resolveCopilotApiToken(params: {
    githubToken?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    cachePath?: string;
}): Promise<{ token: string; expiresAt: number; source: string; baseUrl: string }> {
    // Copilot tokens come from a personal GitHub subscription: personal edition only.
    assertPersonalEdition('GitHub Copilot');
    const env = params.env ?? process.env;
    const githubAuth = resolveGitHubTokenFromSources({ githubToken: params.githubToken, env });
    const accountHash = githubAuth ? createHash('sha256').update(githubAuth.token).digest('hex') : undefined;
    const defaultCachePath = resolveCopilotTokenCachePath(env);
    const cachePath = params.cachePath?.trim() || (accountHash ? defaultCachePath.replace(/\.json$/, `.${accountHash}.json`) : defaultCachePath);
    const cached = await loadCachedToken(cachePath);

    if (cached && isTokenUsable(cached) && (!accountHash || cached.accountHash === accountHash)) {
        return {
            token: cached.token,
            expiresAt: cached.expiresAt,
            source: `cache:${cachePath}`,
            baseUrl: deriveCopilotApiBaseUrlFromToken(cached.token) ?? DEFAULT_COPILOT_API_BASE_URL,
        };
    }

    if (!githubAuth) {
        throw new Error('GitHub Copilot requiere un GITHUB_TOKEN o GH_TOKEN para obtener un token nuevo cuando no hay uno válido en cache.');
    }

    const res = await (params.fetchImpl ?? fetch)(COPILOT_TOKEN_URL, {
        method: 'GET',
        headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${githubAuth.token}`,
        },
    });

    if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw buildCopilotTokenExchangeError(res.status, detail, githubAuth.source);
    }

    const parsed = parseCopilotTokenResponse(await res.json());
    const payload: CachedCopilotToken = {
        token: parsed.token,
        expiresAt: parsed.expiresAt,
        updatedAt: Date.now(),
        accountHash,
    };
    await saveCachedToken(cachePath, payload);

    return {
        token: payload.token,
        expiresAt: payload.expiresAt,
        source: `fetched:${COPILOT_TOKEN_URL}:${githubAuth.source}`,
        baseUrl: deriveCopilotApiBaseUrlFromToken(payload.token) ?? DEFAULT_COPILOT_API_BASE_URL,
    };
}

function extractTextPart(part: unknown): string {
    if (typeof part === 'string') return part;
    if (!part || typeof part !== 'object') return '';
    const record = part as Record<string, unknown>;
    if (typeof record.text === 'string') return record.text;
    if (typeof record.content === 'string') return record.content;
    return '';
}

export function extractCopilotTextFromCompletion(payload: CopilotCompletionPayload): string {
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(extractTextPart).join('');
    return '';
}

export function extractCopilotToolCalls(payload: CopilotCompletionPayload): Array<{ name: string; args: Record<string, unknown> }> {
    const toolCalls = payload?.choices?.[0]?.message?.tool_calls;
    if (!Array.isArray(toolCalls)) return [];

    return toolCalls
        .map((toolCall) => {
            const call = toolCall as CopilotToolCallPayload;
            const name = String(call.function?.name ?? '').trim();
            if (!name) return null;

            let args: Record<string, unknown> = {};
            const rawArgs = call.function?.arguments;
            if (typeof rawArgs === 'string' && rawArgs.trim()) {
                try {
                    args = JSON.parse(rawArgs) as Record<string, unknown>;
                } catch {
                    args = {};
                }
            }

            return { name, args };
        })
        .filter((value): value is { name: string; args: Record<string, unknown> } => Boolean(value));
}

async function createCopilotRequestInit(options: CreateCopilotChatCompletionOptions, stream: boolean): Promise<CopilotRequestInitResult> {
    const auth = await resolveCopilotApiToken({ githubToken: options.githubToken });
    const model = normalizeGitHubCopilotModel(options.model);
    const reasoningEffort = normalizeGitHubCopilotReasoningEffort(model, options.reasoningEffort);

    return {
        urls: resolveCopilotChatCompletionUrls(auth.baseUrl),
        init: {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${auth.token}`,
                ...buildCopilotIdeHeaders(),
            },
            body: JSON.stringify({
                ...(model && model !== 'auto' ? { model } : {}),
                ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
                messages: options.messages,
                ...(!reasoningEffort ? { temperature: options.temperature ?? 0.2 } : {}),
                max_tokens: options.maxTokens ?? 8192,
                ...(options.tools?.length ? { tools: options.tools } : {}),
                ...(options.toolChoice ? { tool_choice: options.toolChoice } : {}),
                stream,
            }),
            signal: options.signal,
        },
    };
}

export async function createCopilotChatCompletion(options: CreateCopilotChatCompletionOptions): Promise<CopilotCompletionPayload> {
    const { urls, init } = await createCopilotRequestInit(options, false);

    try {
        const response = await fetchCopilotCompletionResponse(urls, init);
        return await response.json() as CopilotCompletionPayload;
    } catch (error: unknown) {
        const copilotError = error as CopilotError;
        if (copilotError.code === 'model_max_prompt_tokens_exceeded' && normalizeGitHubCopilotModel(options.model) !== DEFAULT_GITHUB_COPILOT_MODEL) {
            const fallbackOptions = { ...options, model: DEFAULT_GITHUB_COPILOT_MODEL };
            const fallback = await createCopilotRequestInit(fallbackOptions, false);
            const fallbackResponse = await fetchCopilotCompletionResponse(fallback.urls, fallback.init);
            return await fallbackResponse.json() as CopilotCompletionPayload;
        }
        throw copilotError;
    }
}

export async function invokeCopilotTextCompletion(options: {
    githubToken?: string;
    model?: string;
    reasoningEffort?: GitHubCopilotReasoningEffort;
    systemPrompt: string;
    prompt: string;
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
}): Promise<string> {
    const payload = await createCopilotChatCompletion({
        githubToken: options.githubToken,
        model: options.model ?? DEFAULT_GITHUB_COPILOT_MODEL,
        reasoningEffort: options.reasoningEffort,
        messages: [
            { role: 'system', content: options.systemPrompt },
            { role: 'user', content: options.prompt },
        ],
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        signal: options.signal,
    });

    const text = extractCopilotTextFromCompletion(payload).trim();
    if (!text) {
        throw new Error('GitHub Copilot no devolvió contenido.');
    }
    return text;
}

export async function* streamCopilotTextCompletion(options: {
    githubToken?: string;
    model?: string;
    reasoningEffort?: GitHubCopilotReasoningEffort;
    systemPrompt: string;
    prompt: string;
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
}): AsyncGenerator<string> {
    const baseOptions = {
        githubToken: options.githubToken,
        model: options.model,
        reasoningEffort: options.reasoningEffort,
        messages: [
            { role: 'system' as const, content: options.systemPrompt },
            { role: 'user' as const, content: options.prompt },
        ],
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        signal: options.signal,
    };

    const { urls, init } = await createCopilotRequestInit(baseOptions, true);

    let response: Response;
    try {
        response = await fetchCopilotCompletionResponse(urls, init);
    } catch (error: unknown) {
        const copilotError = error as CopilotError;
        if (copilotError.code === 'model_max_prompt_tokens_exceeded' && normalizeGitHubCopilotModel(options.model) !== DEFAULT_GITHUB_COPILOT_MODEL) {
            const fallbackOptions = { ...baseOptions, model: DEFAULT_GITHUB_COPILOT_MODEL };
            const fallback = await createCopilotRequestInit(fallbackOptions, true);
            response = await fetchCopilotCompletionResponse(fallback.urls, fallback.init);
        } else {
            throw error;
        }
    }

    if (!response.body) {
        throw new Error('GitHub Copilot no devolvió un cuerpo de streaming.');
    }

    for await (const data of readSseData(response.body)) {
        if (data === '[DONE]') return;
        let json: CopilotCompletionPayload & { error?: { message?: string } };
        try { json = JSON.parse(data); } catch { continue; }
        if (json.error) throw new Error(`GitHub Copilot: ${json.error.message ?? 'Error durante streaming'}`);
        const delta = json.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta) yield delta;
        else if (Array.isArray(delta)) {
            const text = delta.map(extractTextPart).join('');
            if (text) yield text;
        }
    }
}

/** Native stream used by the editor: retains messages and tool-call IDs. */
export async function* streamCopilotMessages(options: CreateCopilotChatCompletionOptions): AsyncGenerator<string> {
    const { urls, init } = await createCopilotRequestInit(options, true);
    const response = await fetchCopilotCompletionResponse(urls, init);
    if (!response.body) throw new Error('Copilot no devolvió un stream.');
    const calls = new FunctionCallAccumulator();
    let finished = false;
    for await (const data of readSseData(response.body)) {
        if (data === '[DONE]') { finished = true; break; }
        const event = JSON.parse(data);
        if (event.error) throw new Error(`Copilot: ${event.error.message || 'Error de streaming'}`);
        const choice = event.choices?.[0];
        if (typeof choice?.delta?.content === 'string') yield choice.delta.content;
        if (choice?.delta?.tool_calls) calls.add(choice.delta.tool_calls);
        if (choice?.finish_reason) {
            if (['length', 'content_filter'].includes(choice.finish_reason)) throw new Error(`Copilot: ${choice.finish_reason}`);
            finished = true;
        }
        if (event.usage) yield `\x00USAGE\x00${JSON.stringify(event.usage)}`;
    }
    if (!finished) throw new Error('Copilot: stream incompleto.');
    yield* calls.drain();
}
