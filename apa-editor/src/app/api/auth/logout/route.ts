import { apiRoute } from '@/lib/auth/apiRoute';
import { deleteLoginSession } from '@/lib/auth/accounts';
import { clearCookie, readCookie, sessionCookieName } from '@/lib/auth/session';
import { isCommercialEdition } from '@/lib/edition';

export const runtime = 'nodejs';

/** POST /api/auth/logout — ends this browser's session. */
export const POST = apiRoute(async (req: Request) => {
    if (!isCommercialEdition()) return Response.json({ ok: true });
    const token = readCookie(req, sessionCookieName());
    if (token) await deleteLoginSession(token);
    return Response.json({ ok: true }, { headers: { 'Set-Cookie': clearCookie(sessionCookieName()), 'Cache-Control': 'no-store' } });
}, { public: true });
