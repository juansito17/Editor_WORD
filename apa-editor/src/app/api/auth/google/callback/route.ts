import { apiRoute } from '@/lib/auth/apiRoute';
import { createLoginSession, SESSION_TTL_MS, upsertUser } from '@/lib/auth/accounts';
import { completeGoogleLogin, LoginRejectedError, parsePendingLogin } from '@/lib/auth/google';
import { finishGuestLogin } from '@/lib/auth/guests';
import { appBaseUrl, assertCommercialStorage, clearCookie, oauthCookieName, readCookie, serializeCookie, sessionCookieName } from '@/lib/auth/session';
import { isCommercialEdition } from '@/lib/edition';
import { recordSignUp } from '@/lib/marketing/conversions';
import { warn } from '@/lib/logger';

export const runtime = 'nodejs';

function redirect(location: string, cookies: string[]): Response {
    const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
    for (const cookie of cookies) headers.append('Set-Cookie', cookie);
    return new Response(null, { status: 302, headers });
}

function loginError(message: string): Response {
    return redirect(`${appBaseUrl()}/login?error=${encodeURIComponent(message)}`, [clearCookie(oauthCookieName())]);
}

/** GET /api/auth/google/callback — Google sends the browser back here with `code` and `state`. */
export const GET = apiRoute(async (req: Request) => {
    if (!isCommercialEdition()) return Response.json({ error: 'No disponible en esta edición.' }, { status: 404 });
    const params = new URL(req.url).searchParams;
    const pending = parsePendingLogin(readCookie(req, oauthCookieName()));
    const code = params.get('code');
    if (params.get('error')) return loginError('Cancelaste el inicio de sesión.');
    // The state ties this callback to the login this browser started (no login CSRF).
    if (!pending || !code || params.get('state') !== pending.state) return loginError('El inicio de sesión expiró. Inténtalo de nuevo.');
    try {
        assertCommercialStorage();
        const identity = await completeGoogleLogin(code, pending);
        const user = await upsertUser(identity);
        const { token } = await createLoginSession(user.id);
        const clearGuest = await finishGuestLogin(req, user.id);
        if (user.created) await recordSignUp(req, user.id);
        return redirect(`${appBaseUrl()}${pending.returnTo}`, [
            clearCookie(oauthCookieName()),
            serializeCookie(sessionCookieName(), token, SESSION_TTL_MS / 1000),
            ...(clearGuest ? [clearGuest] : []),
        ]);
    } catch (error) {
        if (error instanceof LoginRejectedError) return loginError(error.message);
        warn(`[auth] Google login failed: ${error instanceof Error ? error.message : String(error)}`);
        return loginError('No se pudo completar el inicio de sesión.');
    }
}, { public: true });
