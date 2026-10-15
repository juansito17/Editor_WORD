import { NextRequest, NextResponse } from 'next/server';
import { isCommercialEdition } from '@/lib/edition';
import { GUEST_COOKIE_MAX_AGE_SECONDS, guestCookieName, isGuestToken, newGuestToken, readCookie, serializeCookie, sessionCookieName } from '@/lib/auth/cookies';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Also next.config.ts `proxyClientMaxBodySize`: Next buffers each proxied body up to that size. */
export const MAX_API_BODY_BYTES = 30 * 1024 * 1024;

export function isLoopbackHost(hostHeader: string | null): boolean {
    if (!hostHeader) return false;
    try {
        const hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
        return LOOPBACK_HOSTS.has(hostname);
    } catch {
        return false;
    }
}

function hasValidApiToken(request: Request): boolean {
    const configuredToken = process.env.APA_EDITOR_API_TOKEN?.trim();
    if (!configuredToken) return false;
    return request.headers.get('authorization') === `Bearer ${configuredToken}`;
}

/** Next.js builds `request.url` from the Host header; it is the fallback when the header is absent. */
function requestHost(request: Request): string | null {
    const header = request.headers.get('host');
    if (header) return header;
    try {
        return new URL(request.url).host;
    } catch {
        return null;
    }
}

function hasUnsafeCrossOrigin(request: Request): boolean {
    if (SAFE_METHODS.has(request.method.toUpperCase())) return false;
    if (request.headers.get('sec-fetch-site') === 'cross-site') return true;
    const origin = request.headers.get('origin');
    if (!origin) return false;
    try {
        return new URL(origin).host !== requestHost(request);
    } catch {
        return true;
    }
}

/** Login routes run before there is a session. */
function isAuthApiPath(pathname: string): boolean {
    return pathname === '/api/auth' || pathname.startsWith('/api/auth/');
}

/**
 * Access rules of every API route: no cross-site writes and a bounded declared body; then
 * - personal edition: loopback or bearer token (the app is meant for one machine);
 * - commercial edition: a session or guest cookie, except on the login routes. Cookies are only
 *   checked against the database by `apiRoute`, which every handler is wrapped in.
 * Returns the error response, or null when the request may go on. Routes the proxy does not
 * cover (see `config.matcher`) call it themselves.
 */
export function guardApiRequest(request: Request, maxBodyBytes = MAX_API_BODY_BYTES): Response | null {
    const tokenAuthorized = !isCommercialEdition() && hasValidApiToken(request);
    if (isCommercialEdition()) {
        const hasIdentity = Boolean(readCookie(request, sessionCookieName())) || isGuestToken(readCookie(request, guestCookieName()));
        if (!isAuthApiPath(new URL(request.url).pathname) && !hasIdentity) {
            return Response.json(
                { error: 'Inicia sesión para continuar.', login: '/login' },
                { status: 401, headers: { 'Cache-Control': 'no-store' } },
            );
        }
    } else if (!isLoopbackHost(requestHost(request)) && !tokenAuthorized) {
        return Response.json(
            { error: 'API access requires APA_EDITOR_API_TOKEN outside loopback' },
            { status: 401, headers: { 'Cache-Control': 'no-store' } },
        );
    }
    if (!tokenAuthorized && hasUnsafeCrossOrigin(request)) {
        return Response.json({ error: 'Cross-origin API request blocked' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    const declaredLength = Number(request.headers.get('content-length') ?? 0);
    if (declaredLength > maxBodyBytes) {
        return Response.json({ error: 'Request body too large' }, { status: 413, headers: { 'Cache-Control': 'no-store' } });
    }
    return null;
}

/**
 * Commercial edition: anyone can open the editor. A browser without a session gets a guest
 * cookie here, before the page's first API call, so those calls all share one guest (the row is
 * created lazily by `resolveGuest`; visitors that never call the API leave nothing behind).
 * Each visit renews the cookie, so an active guest keeps its work.
 */
function pageResponse(request: NextRequest): NextResponse {
    const response = NextResponse.next();
    if (!isCommercialEdition() || readCookie(request, sessionCookieName())) return response;
    const current = readCookie(request, guestCookieName());
    const token = isGuestToken(current) ? current : newGuestToken();
    response.headers.append('Set-Cookie', serializeCookie(guestCookieName(), token, GUEST_COOKIE_MAX_AGE_SECONDS));
    return response;
}

export function proxy(request: NextRequest) {
    if (!request.nextUrl.pathname.startsWith('/api/')) return pageResponse(request);

    const blocked = guardApiRequest(request);
    if (blocked) return blocked;

    const response = NextResponse.next();
    response.headers.set('Cache-Control', 'no-store');
    return response;
}

// /api/sessions is left out on purpose: a full session save can be hundreds of MB, and Next
// buffers every proxied body in memory. That route applies `guardApiRequest` itself and
// reads its body as a stream with its own limit. Static assets skip the proxy.
export const config = { matcher: ['/api/((?!sessions$).*)', '/((?!api/|_next/static|_next/image|favicon.ico).*)'] };
