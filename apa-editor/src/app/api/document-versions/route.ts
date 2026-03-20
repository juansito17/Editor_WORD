import { listVersions, restoreVersion } from '@/lib/documentVersionStore';

/**
 * GET /api/document-versions?sessionId=<id>
 * Lista las versiones guardadas para una sesión (sin bloques, solo metadata).
 */
export async function GET(req: Request) {
    const { searchParams } = new URL(req.url);
    const sessionId = searchParams.get('sessionId');
    if (!sessionId) {
        return Response.json({ error: 'sessionId requerido' }, { status: 400 });
    }
    const versions = listVersions(sessionId);
    return Response.json({ versions });
}

/**
 * POST /api/document-versions
 * Body: { sessionId: string, versionId: string }
 * Retorna los bloques de la versión solicitada para restaurar el documento.
 */
export async function POST(req: Request) {
    try {
        const body = await req.json();
        const { sessionId, versionId } = body ?? {};
        if (!sessionId || !versionId) {
            return Response.json({ error: 'sessionId y versionId requeridos' }, { status: 400 });
        }
        const blocks = restoreVersion(sessionId, versionId);
        if (!blocks) {
            return Response.json({ error: 'Versión no encontrada' }, { status: 404 });
        }
        return Response.json({ blocks });
    } catch {
        return Response.json({ error: 'Error interno' }, { status: 500 });
    }
}
