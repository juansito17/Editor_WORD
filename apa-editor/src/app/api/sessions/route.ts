import {
  deltaSessionStore,
  InvalidSessionIdError,
  parseSessionDelta,
  SESSION_ID_RE,
  SessionOwnedByAnotherUserError,
  SessionRevisionMismatchError,
  sessionStore,
  type StoredSession,
} from '@/lib/storage/sessionStore';
import { readJsonBodyWithLimit, RequestBodyTooLargeError } from '@/lib/requestLimits';
import { guardApiRequest, MAX_API_BODY_BYTES } from '@/proxy';
import { apiRoute } from '@/lib/auth/apiRoute';

/**
 * This route is outside src/proxy.ts (Next would buffer whole session saves in memory), so it
 * applies the same access rules itself and reads bodies as streams with their own limit.
 * A full PATCH carries the whole session, checkpoints included; kept below V8's ~512 MB string limit.
 */
const MAX_SESSION_PATCH_BODY_BYTES = 400 * 1024 * 1024;

function guarded(maxBodyBytes: number, handler: (req: Request) => Promise<Response>) {
  const owned = apiRoute(handler);
  return async (req: Request): Promise<Response> => {
    const blocked = guardApiRequest(req, maxBodyBytes);
    if (blocked) return blocked;
    const response = await owned(req, undefined);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };
}

/** Another owner's session id answers like a missing one: ids must not reveal other accounts' chats. */
function notFound() {
  return Response.json({ error: 'Not found' }, { status: 404 });
}

async function readJson<T>(req: Request, maxBytes: number): Promise<T | Response> {
  try {
    return await readJsonBodyWithLimit<T>(req, maxBytes);
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) return Response.json({ error: 'Request body too large' }, { status: 413 });
    if (err instanceof SyntaxError) return Response.json({ error: 'Invalid JSON' }, { status: 400 });
    throw err;
  }
}

async function handleGet(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');
  const rebuild = searchParams.get('rebuild') === 'true';

  if (id) {
    if (!SESSION_ID_RE.test(id)) return Response.json({ error: 'Invalid id' }, { status: 400 });
    try {
      const session = await sessionStore().read(id);
      if (!session) return Response.json({ error: 'Not found' }, { status: 404 });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (session.size !== undefined) headers['Content-Length'] = session.size.toString();
      if ('revision' in session && session.revision !== undefined) headers['X-Session-Revision'] = String(session.revision);
      return new Response(session.body, { headers });
    } catch (err) {
      if (err instanceof InvalidSessionIdError) return Response.json({ error: 'Invalid id' }, { status: 400 });
      return Response.json({ error: String(err) }, { status: 500 });
    }
  }
  try {
    return Response.json(await sessionStore().list(rebuild));
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

async function handlePut(req: Request) {
  try {
    const sessions = await readJson<unknown>(req, MAX_API_BODY_BYTES);
    if (sessions instanceof Response) return sessions;
    if (!Array.isArray(sessions)) return Response.json({ error: 'Expected array' }, { status: 400 });
    const validSessions = sessions.filter((s): s is StoredSession => {
      const id = (s as StoredSession | null)?.id;
      return typeof id === 'string' && SESSION_ID_RE.test(id);
    });
    if (validSessions.length !== sessions.length) {
      return Response.json({ error: 'Invalid session id' }, { status: 400 });
    }
    await sessionStore().putMany(validSessions);
    return Response.json({ ok: true });
  } catch (err) {
    if (err instanceof SessionOwnedByAnotherUserError) return notFound();
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

/**
 * PATCH merges top-level fields into the session and answers its new `revision` (Postgres only).
 * With `__delta: { baseRevision, collections }` it only carries what changed since that revision:
 * 409 means the client must send the full session instead.
 */
async function handlePatch(req: Request) {
  try {
    const body = await readJson<StoredSession & { __delta?: unknown }>(req, MAX_SESSION_PATCH_BODY_BYTES);
    if (body instanceof Response) return body;
    if (!body || typeof body !== 'object') return Response.json({ error: 'Missing id' }, { status: 400 });
    const { __delta: rawDelta, ...session } = body;
    if (!session?.id) return Response.json({ error: 'Missing id' }, { status: 400 });
    if (!SESSION_ID_RE.test(session.id)) return Response.json({ error: 'Invalid id' }, { status: 400 });
    if (rawDelta !== undefined) {
      const store = deltaSessionStore();
      if (!store) return Response.json({ error: 'Delta saves unsupported' }, { status: 409 });
      const delta = parseSessionDelta(rawDelta);
      if (!delta) return Response.json({ error: 'Invalid delta' }, { status: 400 });
      try {
        return Response.json({ ok: true, revision: await store.patchDelta(session as StoredSession, delta) });
      } catch (err) {
        if (err instanceof SessionRevisionMismatchError) return Response.json({ error: 'Stale revision' }, { status: 409 });
        throw err;
      }
    }
    const revision = await sessionStore().patch(session as StoredSession);
    return Response.json({ ok: true, revision });
  } catch (err) {
    if (err instanceof SessionOwnedByAnotherUserError) return notFound();
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

async function handleDelete(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    if (!id) return Response.json({ error: 'Missing id' }, { status: 400 });
    if (!SESSION_ID_RE.test(id)) return Response.json({ error: 'Invalid id' }, { status: 400 });
    await sessionStore().remove(id);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export const GET = guarded(MAX_API_BODY_BYTES, handleGet);
export const PUT = guarded(MAX_API_BODY_BYTES, handlePut);
export const PATCH = guarded(MAX_SESSION_PATCH_BODY_BYTES, handlePatch);
export const DELETE = guarded(MAX_API_BODY_BYTES, handleDelete);
