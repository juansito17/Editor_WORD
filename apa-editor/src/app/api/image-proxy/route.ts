import { NextRequest, NextResponse } from 'next/server';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Agent } from 'undici';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;

type SafeHttpUrl = {
    url: URL;
    address: string;
    family: 4 | 6;
};

function isPrivateIp(address: string): boolean {
    if (net.isIPv4(address)) {
        const parts = address.split('.').map(Number);
        const [a, b] = parts;
        return a === 10
            || a === 127
            || (a === 169 && b === 254)
            || (a === 172 && b >= 16 && b <= 31)
            || (a === 192 && b === 168)
            || a === 0;
    }

    if (net.isIPv6(address)) {
        const normalized = address.toLowerCase();
        return normalized === '::1'
            || normalized === '::'
            || normalized.startsWith('fc')
            || normalized.startsWith('fd')
            || normalized.startsWith('fe80:');
    }

    return false;
}

async function assertPublicHttpUrl(rawUrl: string): Promise<SafeHttpUrl> {
    const parsed = new URL(rawUrl);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error('invalid protocol');
    }

    const hostname = parsed.hostname;
    if (['localhost', 'localhost.'].includes(hostname.toLowerCase())) {
        throw new Error('blocked host');
    }

    if (net.isIP(hostname)) {
        if (isPrivateIp(hostname)) throw new Error('blocked host');
        return { url: parsed, address: hostname, family: net.isIPv6(hostname) ? 6 : 4 };
    }

    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (records.length === 0 || records.some(record => isPrivateIp(record.address))) {
        throw new Error('blocked host');
    }

    const record = records[0];
    return { url: parsed, address: record.address, family: record.family as 4 | 6 };
}

async function fetchPublicImage(safe: SafeHttpUrl, redirects = 0): Promise<Response> {
    const dispatcher = new Agent({
        connect: {
            lookup: (_hostname, _options, callback) => {
                callback(null, safe.address, safe.family);
            },
        },
    });

    const res = await fetch(safe.url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        redirect: 'manual',
        dispatcher,
    } as RequestInit & { dispatcher: Agent });

    if ([301, 302, 303, 307, 308].includes(res.status)) {
        if (redirects >= MAX_REDIRECTS) throw new Error('too many redirects');
        const location = res.headers.get('location');
        if (!location) throw new Error('missing redirect location');
        const nextUrl = await assertPublicHttpUrl(new URL(location, safe.url).toString());
        return fetchPublicImage(nextUrl, redirects + 1);
    }

    return res;
}

export async function GET(req: NextRequest) {
    const url = req.nextUrl.searchParams.get('url');
    if (!url) return NextResponse.json({ error: 'missing url' }, { status: 400 });

    try {
        const safeUrl = await assertPublicHttpUrl(url);
        const res = await fetchPublicImage(safeUrl);
        if (!res.ok) return NextResponse.json({ error: 'fetch failed' }, { status: 502 });

        const contentType = res.headers.get('content-type') ?? 'image/png';
        if (!contentType.startsWith('image/')) {
            return NextResponse.json({ error: 'not an image' }, { status: 415 });
        }

        const contentLength = Number(res.headers.get('content-length') ?? 0);
        if (contentLength > MAX_IMAGE_BYTES) {
            return NextResponse.json({ error: 'image too large' }, { status: 413 });
        }

        const buffer = await res.arrayBuffer();
        if (buffer.byteLength > MAX_IMAGE_BYTES) {
            return NextResponse.json({ error: 'image too large' }, { status: 413 });
        }

        return new NextResponse(buffer, {
            headers: {
                'Content-Type': contentType,
                'Cache-Control': 'public, max-age=3600',
            },
        });
    } catch {
        return NextResponse.json({ error: 'proxy error' }, { status: 500 });
    }
}
