import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
    clearCodexAuthFileCredentials,
    configureCodexAuthFileCredentials,
    parseCodexCliCredentials,
    parseCodexJsonCredentials,
    type CodexCredentialResolution,
    type CodexOAuthCredentials,
} from './credentials';

export type CodexAuthStatus = {
    authenticated: boolean;
    source?: CodexCredentialResolution['source'];
    credentialPath?: string;
    accountIdPresent: boolean;
    refreshable: boolean;
};

type CodexAuthFile = {
    path: string;
    document: Record<string, unknown>;
    credentials: CodexOAuthCredentials;
};

function getCodexHome(): string {
    const configuredHome = process.env.CODEX_HOME?.trim();
    if (configuredHome) return configuredHome;

    const home = process.env.HOME?.trim() || process.env.USERPROFILE?.trim() || homedir();
    return join(home, '.codex');
}

function getCodexAuthFileCandidates(): string[] {
    const candidates = [
        process.env.CODEX_AUTH_FILE?.trim(),
        join(getCodexHome(), 'auth.json'),
    ].filter((value): value is string => Boolean(value));

    return Array.from(new Set(candidates));
}

function readCodexAuthFile(): CodexAuthFile | null {
    for (const path of getCodexAuthFileCandidates()) {
        try {
            const raw = readFileSync(path, 'utf8');
            const credentials = parseCodexJsonCredentials(raw);
            if (!credentials) continue;

            const document = JSON.parse(raw) as unknown;
            if (!document || typeof document !== 'object' || Array.isArray(document)) continue;

            return {
                path,
                document: document as Record<string, unknown>,
                credentials,
            };
        } catch {
            // El archivo puede no existir si el usuario aún no ha iniciado sesión.
        }
    }

    return null;
}

function persistRefreshedCodexAuthFile(authFile: CodexAuthFile, credentials: CodexOAuthCredentials): void {
    const nextDocument = { ...authFile.document };
    const tokenDocument = nextDocument.tokens && typeof nextDocument.tokens === 'object' && !Array.isArray(nextDocument.tokens)
        ? { ...(nextDocument.tokens as Record<string, unknown>) }
        : nextDocument;

    if ('access' in tokenDocument && !('access_token' in tokenDocument)) {
        tokenDocument.access = credentials.access;
    } else {
        tokenDocument.access_token = credentials.access;
    }

    if (credentials.refresh) {
        if ('refresh' in tokenDocument && !('refresh_token' in tokenDocument)) {
            tokenDocument.refresh = credentials.refresh;
        } else {
            tokenDocument.refresh_token = credentials.refresh;
        }
    }

    if (credentials.idToken) {
        tokenDocument.id_token = credentials.idToken;
    }

    if (credentials.accountId) {
        if ('accountId' in tokenDocument && !('account_id' in tokenDocument)) {
            tokenDocument.accountId = credentials.accountId;
        } else {
            tokenDocument.account_id = credentials.accountId;
        }
    }

    if (nextDocument.tokens && typeof nextDocument.tokens === 'object' && !Array.isArray(nextDocument.tokens)) {
        nextDocument.tokens = tokenDocument;
    }
    if ('last_refresh' in nextDocument) {
        nextDocument.last_refresh = new Date().toISOString();
    }

    writeFileSync(authFile.path, `${JSON.stringify(nextDocument, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}

/**
 * Lee la sesión persistida por Codex CLI en el límite server-only y la pone
 * a disposición del proveedor sin copiarla al navegador ni a localStorage.
 */
export function ensureCodexAuthFileCredentials(): void {
    const authFile = readCodexAuthFile();
    if (!authFile) {
        clearCodexAuthFileCredentials();
        return;
    }

    configureCodexAuthFileCredentials(authFile.credentials, credentials => {
        persistRefreshedCodexAuthFile(authFile, credentials);
    });
}

export function getCodexAuthStatus(): CodexAuthStatus {
    const envJson = parseCodexJsonCredentials(process.env.OPENAI_CODEX_CREDENTIALS_JSON);
    if (envJson) {
        return {
            authenticated: true,
            source: 'env-json',
            accountIdPresent: Boolean(envJson.accountId),
            refreshable: Boolean(envJson.refresh),
        };
    }

    const cliJson = parseCodexCliCredentials(process.env.CODEX_CLI_CREDENTIALS_JSON);
    if (cliJson) {
        return {
            authenticated: true,
            source: 'cli-json',
            accountIdPresent: Boolean(cliJson.accountId),
            refreshable: Boolean(cliJson.refresh),
        };
    }

    const authFile = readCodexAuthFile();
    if (authFile) {
        return {
            authenticated: true,
            source: 'auth-file',
            credentialPath: authFile.path,
            accountIdPresent: Boolean(authFile.credentials.accountId),
            refreshable: Boolean(authFile.credentials.refresh),
        };
    }

    const envToken = process.env.OPENAI_CODEX_TOKEN?.trim() || process.env.CODEX_OAUTH_TOKEN?.trim();
    return envToken
        ? {
            authenticated: true,
            source: 'env-token',
            accountIdPresent: Boolean(process.env.CODEX_ACCOUNT_ID?.trim()),
            refreshable: false,
        }
        : {
            authenticated: false,
            accountIdPresent: false,
            refreshable: false,
        };
}
