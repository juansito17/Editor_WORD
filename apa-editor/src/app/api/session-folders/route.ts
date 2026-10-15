import { parseSessionFolders, sessionFolderStore } from '@/lib/storage/sessionFolderStore';
import { apiRoute } from '@/lib/auth/apiRoute';

/** GET /api/session-folders: the sidebar folders, in display order. */
async function handleGET() {
  try {
    return Response.json(await sessionFolderStore().list(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

/**
 * PUT /api/session-folders
 * Body: the whole folder list, in display order. Which chat lives in which folder is
 * the `folderId` of each session, saved through /api/sessions.
 */
async function handlePUT(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  }
  const folders = parseSessionFolders(body);
  if (!folders) return Response.json({ error: 'Invalid folders' }, { status: 400 });
  try {
    await sessionFolderStore().replace(folders);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export const GET = apiRoute(handleGET);
export const PUT = apiRoute(handlePUT);
