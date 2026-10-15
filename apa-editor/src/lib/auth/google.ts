import { randomBytes } from 'node:crypto';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { appBaseUrl } from './session';
import type { VerifiedIdentity } from './accounts';

/**
 * "Sign in with Google" (OpenID Connect, authorization code flow with PKCE).
 * Configure an OAuth client of type "Web application" in Google Cloud and add
 * `<APP_BASE_URL>/api/auth/google/callback` as an authorized redirect URI.
 */

export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

export interface PendingLogin {
    state: string;
    nonce: string;
    codeVerifier: string;
    returnTo: string;
}

export class LoginRejectedError extends Error {}

export function isGoogleLoginConfigured(): boolean {
    return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
}

function client(): OAuth2Client {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) throw new Error('Configura GOOGLE_CLIENT_ID y GOOGLE_CLIENT_SECRET para iniciar sesión con Google.');
    return new OAuth2Client({ clientId, clientSecret, redirectUri: `${appBaseUrl()}/api/auth/google/callback` });
}

/** The Google URL to send the browser to, and what the callback must find again in the cookie. */
export async function startGoogleLogin(returnTo: string): Promise<{ url: string; pending: PendingLogin }> {
    const oauth = client();
    const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
    const pending: PendingLogin = {
        state: randomBytes(24).toString('base64url'),
        nonce: randomBytes(24).toString('base64url'),
        codeVerifier,
        returnTo,
    };
    const url = oauth.generateAuthUrl({
        scope: ['openid', 'email', 'profile'],
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: codeChallenge,
        code_challenge_method: CodeChallengeMethod.S256,
        prompt: 'select_account',
    } as Parameters<OAuth2Client['generateAuthUrl']>[0]);
    return { url, pending };
}

export function parsePendingLogin(value: string | null): PendingLogin | null {
    if (!value) return null;
    try {
        const parsed = JSON.parse(value) as Partial<PendingLogin>;
        if (typeof parsed.state !== 'string' || typeof parsed.nonce !== 'string' || typeof parsed.codeVerifier !== 'string' || typeof parsed.returnTo !== 'string') return null;
        return parsed as PendingLogin;
    } catch {
        return null;
    }
}

/** Optional pilot allowlist: `AUTH_ALLOWED_EMAILS` (exact addresses) and `AUTH_ALLOWED_DOMAINS`. */
export function isEmailAllowed(email: string, env: NodeJS.ProcessEnv = process.env): boolean {
    const list = (value?: string) => (value ?? '').split(/[\s,;]+/).map(item => item.trim().toLowerCase()).filter(Boolean);
    const emails = list(env.AUTH_ALLOWED_EMAILS);
    const domains = list(env.AUTH_ALLOWED_DOMAINS).map(domain => domain.replace(/^@/, ''));
    if (emails.length === 0 && domains.length === 0) return true;
    const normalized = email.toLowerCase();
    return emails.includes(normalized) || domains.some(domain => normalized.endsWith(`@${domain}`));
}

/** Exchanges the code and verifies the ID token (signature, audience, expiry, nonce, verified email). */
export async function completeGoogleLogin(code: string, pending: PendingLogin): Promise<VerifiedIdentity> {
    const oauth = client();
    const { tokens } = await oauth.getToken({ code, codeVerifier: pending.codeVerifier });
    if (!tokens.id_token) throw new LoginRejectedError('Google no devolvió un ID token.');
    const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: process.env.GOOGLE_CLIENT_ID!.trim() });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email) throw new LoginRejectedError('La cuenta de Google no tiene correo.');
    if (payload.nonce !== pending.nonce) throw new LoginRejectedError('La respuesta de Google no corresponde a este inicio de sesión.');
    if (payload.email_verified !== true) throw new LoginRejectedError('El correo de la cuenta de Google no está verificado.');
    if (!isEmailAllowed(payload.email)) throw new LoginRejectedError('Esta cuenta no tiene acceso todavía.');
    return { subject: payload.sub, email: payload.email, name: payload.name ?? null, picture: payload.picture ?? null };
}
