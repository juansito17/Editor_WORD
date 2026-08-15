import { NextRequest, NextResponse } from 'next/server';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MAX_API_BODY_BYTES = 30 * 1024 * 1024;

export function isLoopbackHost(hostHeader: string | null): boolean {
    if (!hostHeader) return false;
    try {
        const hostname = new URL(`http://${hostHeader}`).hostname.toLowerCase();
        return LOOPBACK_HOSTS.has(hostname);
    } catch {
        return false;
    }
}

function hasValidApiToken(request: NextRequest): boolean {
    const configuredToken = process.env.APA_EDITOR_API_TOKEN?.trim();
    if (!configuredToken) return false;
    return request.headers.get('authorization') === `Bearer ${configuredToken}`;
}

function hasUnsafeCrossOrigin(request: NextRequest): boolean {
    if (SAFE_METHODS.has(request.method.toUpperCase())) return false;
    if (request.headers.get('sec-fetch-site') === 'cross-site') return true;
    const origin = request.headers.get('origin');
    if (!origin) return false;
    try {
        return new URL(origin).host !== request.headers.get('host');
    } catch {
        return true;
    }
}

export function proxy(request: NextRequest) {
    const tokenAuthorized = hasValidApiToken(request);
    if (!isLoopbackHost(request.headers.get('host')) && !tokenAuthorized) {
        return NextResponse.json(
            { error: 'API access requires APA_EDITOR_API_TOKEN outside loopback' },
            { status: 401 },
        );
    }
    if (!tokenAuthorized && hasUnsafeCrossOrigin(request)) {
        return NextResponse.json({ error: 'Cross-origin API request blocked' }, { status: 403 });
    }
    const declaredLength = Number(request.headers.get('content-length') ?? 0);
    if (declaredLength > MAX_API_BODY_BYTES) {
        return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
    }

    const response = NextResponse.next();
    response.headers.set('Cache-Control', 'no-store');
    return response;
}

export const config = { matcher: '/api/:path*' };
