import { serverApiKey } from '@/lib/billing/meter';
import { NextResponse } from 'next/server';
import { GEMINI_REST_MODEL_OPTIONS } from '@/lib/llm/modelCatalog';
import { apiRoute } from '@/lib/auth/apiRoute';

export const runtime = 'nodejs';

type GeminiModelRecord = { name?: string; supportedGenerationMethods?: string[] };

function isChatModel(item: GeminiModelRecord): boolean {
    const id = item.name?.replace(/^models\//, '') ?? '';
    return item.supportedGenerationMethods?.includes('generateContent') === true
        && /^(gemini-|gemma-)/.test(id)
        && !/(embedding|image|tts|audio|live|transcribe|robotics)/.test(id);
}

async function handlePOST(req: Request) {
    try {
        const body = await req.json().catch(() => ({})) as { apiKey?: string };
        const apiKey = (body.apiKey?.trim() || serverApiKey('GEMINI_API_KEY', { free: true }) || '').trim();
        if (!apiKey) return NextResponse.json({ models: [...GEMINI_REST_MODEL_OPTIONS] });

        const discovered = new Set<string>();
        const visitedTokens = new Set<string>();
        let pageToken: string | undefined;
        do {
            const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
            url.searchParams.set('pageSize', '100');
            if (pageToken) url.searchParams.set('pageToken', pageToken);
            const res = await fetch(url.toString(), {
                headers: { 'x-goog-api-key': apiKey },
                cache: 'no-store',
                signal: AbortSignal.timeout(10_000),
            });
            if (!res.ok) throw new Error(`Error HTTP ${res.status} al consultar modelos de Gemini`);
            const data = await res.json() as { models?: GeminiModelRecord[]; nextPageToken?: string };
            for (const item of data.models ?? []) {
                if (isChatModel(item)) discovered.add(item.name!.replace(/^models\//, ''));
            }
            pageToken = data.nextPageToken;
            if (pageToken && visitedTokens.has(pageToken)) throw new Error('Paginación repetida en el catálogo de Gemini');
            if (pageToken) visitedTokens.add(pageToken);
        } while (pageToken);

        // El catálogo autenticado tiene prioridad: no volver a añadir modelos
        // estáticos que la cuenta no puede utilizar.
        return NextResponse.json({ models: discovered.size ? [...discovered] : [...GEMINI_REST_MODEL_OPTIONS] });
    } catch (error) {
        return NextResponse.json({
            models: [...GEMINI_REST_MODEL_OPTIONS],
            warning: error instanceof Error ? error.message : String(error),
        });
    }
}

export const POST = apiRoute(handlePOST);
