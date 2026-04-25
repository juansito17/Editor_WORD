import { warn } from '@/lib/logger';

export type CodexOAuthCredentials = {
    access: string;
    refresh?: string;
    expires?: number;
    accountId?: string;
};

export type CodexCredentialResolution = {
    accessToken: string;
    accountId?: string;
    source: 'override' | 'override-json' | 'refreshed-override-json' | 'env-token' | 'env-json' | 'refreshed-json' | 'cli-json' | 'refreshed-cli-json';
    refreshedCredentials?: CodexOAuthCredentials;
};

const REFRESH_SKEW_MS = 120_000;
const DEFAULT_CODEX_OAUTH_TOKEN_URL = 'https://auth.openai.com/oauth/token';

export function parseCodexJsonCredentials(value: string | undefined): CodexOAuthCredentials | null {
    if (!value?.trim()) return null;
    try {
        const parsed = JSON.parse(value) as Record<string, unknown>;
        const nestedTokens = parsed.tokens && typeof parsed.tokens === 'object'
            ? parsed.tokens as Record<string, unknown>
            : undefined;
        const access = typeof parsed.access === 'string'
            ? parsed.access
            : typeof parsed.access_token === 'string'
                ? parsed.access_token
                : typeof nestedTokens?.access === 'string'
                    ? nestedTokens.access
                    : typeof nestedTokens?.access_token === 'string'
                        ? nestedTokens.access_token
                        : undefined;
        if (!access?.trim()) return null;
        const refresh = typeof parsed.refresh === 'string'
            ? parsed.refresh
            : typeof parsed.refresh_token === 'string'
                ? parsed.refresh_token
                : typeof nestedTokens?.refresh === 'string'
                    ? nestedTokens.refresh
                    : typeof nestedTokens?.refresh_token === 'string'
                        ? nestedTokens.refresh_token
                        : undefined;
        const expiresRaw = parsed.expires ?? parsed.expires_at ?? parsed.expiry ?? nestedTokens?.expires ?? nestedTokens?.expires_at ?? nestedTokens?.expiry;
        const expires = typeof expiresRaw === 'number'
            ? expiresRaw
            : typeof expiresRaw === 'string' && expiresRaw.trim()
                ? Number(expiresRaw)
                : undefined;
        const accountId = typeof parsed.accountId === 'string'
            ? parsed.accountId
            : typeof parsed.account_id === 'string'
                ? parsed.account_id
                : typeof nestedTokens?.accountId === 'string'
                    ? nestedTokens.accountId
                    : typeof nestedTokens?.account_id === 'string'
                        ? nestedTokens.account_id
                        : undefined;
        return {
            access: access.trim(),
            refresh: refresh?.trim() || undefined,
            expires: Number.isFinite(expires) ? Number(expires) : undefined,
            accountId: accountId?.trim() || undefined,
        };
    } catch {
        return null;
    }
}

function isNearExpiry(credentials: CodexOAuthCredentials): boolean {
    return typeof credentials.expires === 'number' && credentials.expires <= Date.now() + REFRESH_SKEW_MS;
}

function normalizeExpires(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
        // OAuth token endpoints usually return seconds in expires_in.
        return value > 10_000_000_000 ? value : Date.now() + value * 1000;
    }
    if (typeof value === 'string') {
        const numeric = Number(value);
        if (Number.isFinite(numeric)) return normalizeExpires(numeric);
    }
    return undefined;
}

export async function refreshCodexOAuthCredentials(
    credentials: CodexOAuthCredentials,
    options?: { fetchImpl?: typeof fetch; tokenUrl?: string; clientId?: string },
): Promise<CodexOAuthCredentials | null> {
    if (!credentials.refresh?.trim()) return null;
    const fetchImpl = options?.fetchImpl ?? fetch;
    const tokenUrl = options?.tokenUrl ?? process.env.OPENAI_CODEX_OAUTH_TOKEN_URL ?? DEFAULT_CODEX_OAUTH_TOKEN_URL;
    const clientId = options?.clientId ?? process.env.OPENAI_CODEX_CLIENT_ID ?? 'codex-cli';

    const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: credentials.refresh.trim(),
        client_id: clientId,
    });

    const res = await fetchImpl(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) {
        throw new Error(`Codex OAuth refresh failed [${res.status}]: ${text || '(no body)'}`);
    }

    let parsed: Record<string, unknown>;
    try {
        parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
        throw new Error('Codex OAuth refresh failed: invalid JSON response');
    }

    const access = typeof parsed.access_token === 'string'
        ? parsed.access_token
        : typeof parsed.access === 'string'
            ? parsed.access
            : undefined;
    if (!access?.trim()) {
        throw new Error('Codex OAuth refresh failed: response did not include access token');
    }

    return {
        access: access.trim(),
        refresh: typeof parsed.refresh_token === 'string' && parsed.refresh_token.trim()
            ? parsed.refresh_token.trim()
            : credentials.refresh,
        expires: normalizeExpires(parsed.expires_in ?? parsed.expires_at ?? parsed.expires) ?? credentials.expires,
        accountId: typeof parsed.account_id === 'string' && parsed.account_id.trim()
            ? parsed.account_id.trim()
            : credentials.accountId,
    };
}

export function parseCodexCliCredentials(value: string | undefined): CodexOAuthCredentials | null {
    return parseCodexJsonCredentials(value);
}

export async function resolveCodexCredential(
    tokenOverride?: string,
    options?: { fetchImpl?: typeof fetch },
): Promise<CodexCredentialResolution | null> {
    if (tokenOverride?.trim()) {
        const overrideCredentials = parseCodexJsonCredentials(tokenOverride);
        if (overrideCredentials) {
            if (isNearExpiry(overrideCredentials) && overrideCredentials.refresh) {
                try {
                    const refreshed = await refreshCodexOAuthCredentials(overrideCredentials, options);
                    if (refreshed) {
                        return {
                            accessToken: refreshed.access,
                            accountId: refreshed.accountId,
                            source: 'refreshed-override-json',
                            refreshedCredentials: refreshed,
                        };
                    }
                } catch (error) {
                    warn('[Codex credentials] OAuth refresh failed for override JSON; using cached access token:', error);
                }
            }
            return {
                accessToken: overrideCredentials.access,
                accountId: overrideCredentials.accountId,
                source: 'override-json',
            };
        }
        return { accessToken: tokenOverride.trim(), source: 'override' };
    }

    const jsonCredentials = parseCodexJsonCredentials(process.env.OPENAI_CODEX_CREDENTIALS_JSON);
    if (jsonCredentials) {
        if (isNearExpiry(jsonCredentials) && jsonCredentials.refresh) {
            try {
                const refreshed = await refreshCodexOAuthCredentials(jsonCredentials, options);
                if (refreshed) {
                    return {
                        accessToken: refreshed.access,
                        accountId: refreshed.accountId,
                        source: 'refreshed-json',
                        refreshedCredentials: refreshed,
                    };
                }
            } catch (error) {
                warn('[Codex credentials] OAuth refresh failed for OPENAI_CODEX_CREDENTIALS_JSON; using cached access token:', error);
            }
        }
        return {
            accessToken: jsonCredentials.access,
            accountId: jsonCredentials.accountId,
            source: 'env-json',
        };
    }

    const cliCredentials = parseCodexCliCredentials(process.env.CODEX_CLI_CREDENTIALS_JSON);
    if (cliCredentials) {
        if (isNearExpiry(cliCredentials) && cliCredentials.refresh) {
            try {
                const refreshed = await refreshCodexOAuthCredentials(cliCredentials, options);
                if (refreshed) {
                    return {
                        accessToken: refreshed.access,
                        accountId: refreshed.accountId,
                        source: 'refreshed-cli-json',
                        refreshedCredentials: refreshed,
                    };
                }
            } catch (error) {
                warn('[Codex credentials] OAuth refresh failed for CODEX_CLI_CREDENTIALS_JSON; using cached access token:', error);
            }
        }
        return {
            accessToken: cliCredentials.access,
            accountId: cliCredentials.accountId,
            source: 'cli-json',
        };
    }

    const token = process.env.OPENAI_CODEX_TOKEN?.trim() || process.env.CODEX_OAUTH_TOKEN?.trim();
    if (token) {
        return {
            accessToken: token,
            accountId: process.env.CODEX_ACCOUNT_ID?.trim() || undefined,
            source: 'env-token',
        };
    }

    return null;
}
