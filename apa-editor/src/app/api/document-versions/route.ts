import { listVersions, restoreVersion } from '@/lib/documentVersionStore';
import { apiRoute } from '@/lib/auth/apiRoute';

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function isValidSessionId(value: unknown): value is string {
    return typeof value === 'string' && SESSION_ID_RE.test(value);
}

/**
 * GET /api/document-versions?sessionId=<id>
 * Lista las versiones guardadas para una sesión (sin bloques, solo metadata).
 */
async function handleGET(req: Request) {
    const { searchParams } = new URL(req.url);
    const sessionId = searchParams.get('sessionId');
    if (!sessionId) {
        return Response.json({ error: 'sessionId requerido' }, { status: 400 });
    }
    if (!isValidSessionId(sessionId)) {
        return Response.json({ error: 'sessionId inválido' }, { status: 400 });
    }
    try {
        const versions = await listVersions(sessionId);
        return Response.json({ versions });
    } catch {
        return Response.json({ error: 'Error interno' }, { status: 500 });
    }
}

/**
 * POST /api/document-versions
 * Body: { sessionId: string, versionId: string }
 * Retorna los bloques de la versión solicitada para restaurar el documento.
 */
async function handlePOST(req: Request) {
    try {
        const body = await req.json();
        const { sessionId, versionId } = body ?? {};
        if (!sessionId || !versionId) {
            return Response.json({ error: 'sessionId y versionId requeridos' }, { status: 400 });
        }
        if (!isValidSessionId(sessionId)) {
            return Response.json({ error: 'sessionId inválido' }, { status: 400 });
        }
        const blocks = await restoreVersion(sessionId, versionId);
        if (!blocks) {
            return Response.json({ error: 'Versión no encontrada' }, { status: 404 });
        }
        return Response.json({ blocks });
    } catch {
        return Response.json({ error: 'Error interno' }, { status: 500 });
    }
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
