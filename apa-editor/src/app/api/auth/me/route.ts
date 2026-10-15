import { apiRoute } from '@/lib/auth/apiRoute';
import { GuestLimitError } from '@/lib/auth/guests';
import { authenticate } from '@/lib/auth/session';
import { remainingAiRequests } from '@/lib/auth/usage';
import { getEdition, isCommercialEdition } from '@/lib/edition';

export const runtime = 'nodejs';

/**
 * GET /api/auth/me — the edition and, in the commercial one, who is using the editor: an
 * account, a guest (`isGuest`), or null; plus today's AI requests left (null = no limit).
 */
export const GET = apiRoute(async (req: Request) => {
    if (!isCommercialEdition()) return Response.json({ edition: getEdition(), user: null, aiRemaining: null }, { headers: { 'Cache-Control': 'no-store' } });
    const user = await authenticate(req).catch(error => {
        if (error instanceof GuestLimitError) return null;
        throw error;
    });
    const aiRemaining = user ? await remainingAiRequests(user) : null;
    return Response.json({ edition: getEdition(), user, aiRemaining }, { headers: { 'Cache-Control': 'no-store' } });
}, { public: true });
