import { discoverModelCatalog } from '@/lib/llm/catalogDiscovery';
export const runtime = 'nodejs';
export async function POST(req: Request) {
    try {
        const body = await req.json();
        return Response.json(await discoverModelCatalog(body.provider, body), { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Catálogo no disponible.' }, { status: 400 }); }
}
