import { NextRequest, NextResponse } from 'next/server';

export async function GET(req: NextRequest) {
    const url = req.nextUrl.searchParams.get('url');
    if (!url) return NextResponse.json({ error: 'missing url' }, { status: 400 });

    try {
        const res = await fetch(url, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            redirect: 'follow',
        });
        if (!res.ok) return NextResponse.json({ error: 'fetch failed' }, { status: 502 });

        const contentType = res.headers.get('content-type') ?? 'image/png';
        if (!contentType.startsWith('image/')) {
            return NextResponse.json({ error: 'not an image' }, { status: 415 });
        }

        const buffer = await res.arrayBuffer();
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
