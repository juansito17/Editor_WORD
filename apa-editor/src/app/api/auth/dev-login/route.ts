import { apiRoute, isDevLoginEnabled } from '@/lib/auth/apiRoute';
import { createLoginSession, SESSION_TTL_MS, upsertUser } from '@/lib/auth/accounts';
import { finishGuestLogin } from '@/lib/auth/guests';
import { assertCommercialStorage, serializeCookie, sessionCookieName } from '@/lib/auth/session';
import { isCommercialEdition } from '@/lib/edition';
import { recordSignUp } from '@/lib/marketing/conversions';
import { isLoopbackHost } from '@/proxy';

export const runtime = 'nodejs';

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

/**
 * POST /api/auth/dev-login { email } — signs in as any address without Google, to try the
 * commercial edition locally. Only with AUTH_DEV_LOGIN=true, outside production, on loopback.
 */
export const POST = apiRoute(async (req: Request) => {
    if (!isCommercialEdition() || !isDevLoginEnabled() || !isLoopbackHost(req.headers.get('host'))) {
        return Response.json({ error: 'No disponible.' }, { status: 404 });
    }
    const body = await req.json().catch(() => null) as { email?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL_RE.test(email)) return Response.json({ error: 'Correo inválido.' }, { status: 400 });
    assertCommercialStorage();
    const user = await upsertUser({ subject: `dev:${email}`, email, name: email.split('@')[0] });
    const { token } = await createLoginSession(user.id);
    const clearGuest = await finishGuestLogin(req, user.id);
    if (user.created) await recordSignUp(req, user.id);
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    headers.append('Set-Cookie', serializeCookie(sessionCookieName(), token, SESSION_TTL_MS / 1000));
    if (clearGuest) headers.append('Set-Cookie', clearGuest);
    const { created: _created, ...account } = user;
    return Response.json({ user: account }, { headers });
}, { public: true });
