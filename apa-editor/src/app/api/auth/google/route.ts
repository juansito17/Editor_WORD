import { apiRoute } from '@/lib/auth/apiRoute';
import { OAUTH_STATE_TTL_SECONDS, startGoogleLogin } from '@/lib/auth/google';
import { oauthCookieName, safeReturnPath, serializeCookie } from '@/lib/auth/session';
import { isCommercialEdition } from '@/lib/edition';

export const runtime = 'nodejs';

/** GET /api/auth/google?next=/ — starts "Sign in with Google". */
export const GET = apiRoute(async (req: Request) => {
    if (!isCommercialEdition()) return Response.json({ error: 'No disponible en esta edición.' }, { status: 404 });
    const returnTo = safeReturnPath(new URL(req.url).searchParams.get('next'));
    try {
        const { url, pending } = await startGoogleLogin(returnTo);
        return new Response(null, {
            status: 302,
            headers: { Location: url, 'Set-Cookie': serializeCookie(oauthCookieName(), JSON.stringify(pending), OAUTH_STATE_TTL_SECONDS), 'Cache-Control': 'no-store' },
        });
    } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : 'No se pudo iniciar sesión.' }, { status: 503 });
    }
}, { public: true });
