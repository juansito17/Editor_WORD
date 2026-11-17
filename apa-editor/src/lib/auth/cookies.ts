import { editorPath, isCommercialEdition } from '@/lib/edition';

/**
 * Login cookies of the commercial edition. Over HTTPS they use the `__Host-` prefix, which the
 * browser only accepts from this exact host, with `Secure` and `Path=/`, so a sibling subdomain
 * cannot plant a session or an OAuth state.
 */

/** Public origin of the app, e.g. https://editor.example.com. Google redirects back to it. */
export function appBaseUrl(): string {
    const configured = process.env.APP_BASE_URL?.trim().replace(/\/+$/, '');
    if (configured) return configured;
    if (isCommercialEdition() && process.env.NODE_ENV === 'production') throw new Error('APP_BASE_URL es obligatoria en la edición comercial.');
    return 'http://127.0.0.1:3000';
}

export function usesSecureCookies(): boolean {
    return appBaseUrl().startsWith('https://');
}

export function sessionCookieName(): string {
    return usesSecureCookies() ? '__Host-apa_session' : 'apa_session';
}

/** A guest's token: who is trying the editor without an account. */
export function guestCookieName(): string {
    return usesSecureCookies() ? '__Host-apa_guest' : 'apa_guest';
}

export const GUEST_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** A new guest token (Web Crypto, so the proxy can create it too). */
export function newGuestToken(): string {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export function isGuestToken(value: string | null): value is string {
    return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

/**
 * The client address, for per-IP limits on guests. Behind a proxy set TRUST_PROXY_HEADERS=true
 * so the first X-Forwarded-For entry is used; otherwise the header could be forged.
 */
export function clientIp(request: Request): string {
    if (process.env.TRUST_PROXY_HEADERS?.trim().toLowerCase() === 'true') {
        const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
        if (forwarded) return forwarded.slice(0, 64);
        const real = request.headers.get('x-real-ip')?.trim();
        if (real) return real.slice(0, 64);
    }
    return 'unknown';
}

export function oauthCookieName(): string {
    return usesSecureCookies() ? '__Host-apa_oauth' : 'apa_oauth';
}

export function readCookie(request: Request, name: string): string | null {
    const header = request.headers.get('cookie');
    if (!header) return null;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index < 0) continue;
        if (part.slice(0, index).trim() !== name) continue;
        try { return decodeURIComponent(part.slice(index + 1).trim()); }
        catch { return null; }
    }
    return null;
}

export function serializeCookie(name: string, value: string, maxAgeSeconds: number): string {
    const attributes = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`];
    if (usesSecureCookies()) attributes.push('Secure');
    return attributes.join('; ');
}

export function clearCookie(name: string): string {
    return serializeCookie(name, '', 0);
}

/**
 * Only relative paths of this app, so a crafted `next` cannot send the user to another site (or
 * back to /login). Anything else returns to the editor (`/editor` in the commercial edition).
 */
export function safeReturnPath(value: string | null | undefined): string {
    const fallback = editorPath();
    if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return fallback;
    if (/^\/login(?:[/?#]|$)/.test(value)) return fallback;
    return value.length > 500 ? fallback : value;
}
