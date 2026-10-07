import { NextRequest, NextResponse } from 'next/server';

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

/**
 * Access rules of every API route: loopback or bearer token, no cross-site writes, bounded
 * declared body. Returns the error response, or null when the request may go on. Routes the
 * proxy does not cover (see `config.matcher`) call it themselves.
 */
export function guardApiRequest(request: Request, maxBodyBytes = MAX_API_BODY_BYTES): Response | null {
    const tokenAuthorized = hasValidApiToken(request);
    if (!isLoopbackHost(requestHost(request)) && !tokenAuthorized) {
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

export function proxy(request: NextRequest) {
    const blocked = guardApiRequest(request);
    if (blocked) return blocked;

    const response = NextResponse.next();
    response.headers.set('Cache-Control', 'no-store');
    return response;
}

// /api/sessions is left out on purpose: a full session save can be hundreds of MB, and Next
// buffers every proxied body in memory. That route applies `guardApiRequest` itself and
// reads its body as a stream with its own limit.
export const config = { matcher: '/api/((?!sessions$).*)' };
