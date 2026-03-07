const GITHUB_DEVICE_CLIENT_ID = 'Iv1.b507a08c87ecfe98';
const GITHUB_DEVICE_CODE_URL = 'https://github.com/login/device/code';
const GITHUB_ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';

export type GitHubDeviceCodeResponse = {
    device_code: string;
    user_code: string;
    verification_uri: string;
    expires_in: number;
    interval: number;
};

type GitHubDeviceTokenSuccess = {
    access_token: string;
    token_type: string;
    scope?: string;
};

type GitHubDeviceTokenPending = {
    error: 'authorization_pending' | 'slow_down' | 'expired_token' | 'access_denied' | string;
    error_description?: string;
    error_uri?: string;
};

type GitHubDeviceTokenResponse = GitHubDeviceTokenSuccess | GitHubDeviceTokenPending;

function parseJsonResponse<T>(value: unknown): T {
    if (!value || typeof value !== 'object') {
        throw new Error('Respuesta inesperada de GitHub.');
    }
    return value as T;
}

export async function requestGitHubCopilotDeviceCode(scope = 'read:user'): Promise<GitHubDeviceCodeResponse> {
    const body = new URLSearchParams({
        client_id: GITHUB_DEVICE_CLIENT_ID,
        scope,
    });

    const res = await fetch(GITHUB_DEVICE_CODE_URL, {
        method: 'POST',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
    });

    if (!res.ok) {
        throw new Error(`GitHub device code failed: HTTP ${res.status}`);
    }

    const json = parseJsonResponse<GitHubDeviceCodeResponse>(await res.json());
    if (!json.device_code || !json.user_code || !json.verification_uri) {
        throw new Error('La respuesta de GitHub no incluyó los campos del device flow.');
    }

    return json;
}

export async function pollGitHubCopilotAccessToken(deviceCode: string): Promise<
    | { status: 'authorized'; accessToken: string; tokenType: string; scope?: string }
    | { status: 'pending'; retryAfterMs: number }
    | { status: 'expired' }
    | { status: 'denied' }
> {
    const body = new URLSearchParams({
        client_id: GITHUB_DEVICE_CLIENT_ID,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });

    const res = await fetch(GITHUB_ACCESS_TOKEN_URL, {
        method: 'POST',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
    });

    if (!res.ok) {
        throw new Error(`GitHub device token failed: HTTP ${res.status}`);
    }

    const json = parseJsonResponse<GitHubDeviceTokenResponse>(await res.json());
    if ('access_token' in json && typeof json.access_token === 'string') {
        return {
            status: 'authorized',
            accessToken: json.access_token,
            tokenType: json.token_type,
            scope: json.scope,
        };
    }

    const err = 'error' in json ? json.error : 'unknown';
    if (err === 'authorization_pending') {
        return { status: 'pending', retryAfterMs: 5000 };
    }
    if (err === 'slow_down') {
        return { status: 'pending', retryAfterMs: 8000 };
    }
    if (err === 'expired_token') {
        return { status: 'expired' };
    }
    if (err === 'access_denied') {
        return { status: 'denied' };
    }

    throw new Error(`GitHub device flow error: ${err}`);
}
