import { NextRequest, NextResponse } from 'next/server';
import { fetchPublicResource, ResponseSizeLimitError } from '@/lib/networkSecurity';
import { apiRoute } from '@/lib/auth/apiRoute';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

async function handleGET(req: NextRequest) {
    const url = req.nextUrl.searchParams.get('url');
    if (!url) return NextResponse.json({ error: 'missing url' }, { status: 400 });

    try {
        const res = await fetchPublicResource(url, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            maxBytes: MAX_IMAGE_BYTES,
            timeoutMs: 15_000,
        });
        if (res.status < 200 || res.status >= 300) return NextResponse.json({ error: 'fetch failed' }, { status: 502 });

        const contentType = res.headers.get('content-type') ?? '';
        if (!contentType.startsWith('image/')) {
            return NextResponse.json({ error: 'not an image' }, { status: 415 });
        }

        return new NextResponse(Uint8Array.from(res.bytes).buffer, {
            headers: {
                'Content-Type': contentType,
                'Cache-Control': 'public, max-age=3600',
            },
        });
    } catch (error) {
        if (error instanceof ResponseSizeLimitError) {
            return NextResponse.json({ error: 'image too large' }, { status: 413 });
        }
        return NextResponse.json({ error: 'proxy error' }, { status: 500 });
    }
}

export const GET = apiRoute(handleGET);
