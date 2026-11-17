import { apiRoute } from '@/lib/auth/apiRoute';
import { GuestLimitError } from '@/lib/auth/guests';
import { authenticate } from '@/lib/auth/session';
import { remainingAiRequests } from '@/lib/auth/usage';
import { creditSummary, creditsFromMicros } from '@/lib/billing/credits';
import { getEdition, isCommercialEdition } from '@/lib/edition';

export const runtime = 'nodejs';

/**
 * GET /api/auth/me — the edition and, in the commercial one, who is using the editor: an
 * account, a guest (`isGuest`), or null; today's AI requests left (null = no limit) and the AI
 * credits left (`credits`, null without a user).
 */
export const GET = apiRoute(async (req: Request) => {
    if (!isCommercialEdition()) return Response.json({ edition: getEdition(), user: null, aiRemaining: null, credits: null }, { headers: { 'Cache-Control': 'no-store' } });
    const user = await authenticate(req).catch(error => {
        if (error instanceof GuestLimitError) return null;
        throw error;
    });
    const aiRemaining = user ? await remainingAiRequests(user) : null;
    const summary = user ? await creditSummary(user) : null;
    const credits = summary ? { remaining: creditsFromMicros(summary.remainingMicros), total: creditsFromMicros(summary.totalMicros) } : null;
    return Response.json({ edition: getEdition(), user, aiRemaining, credits }, { headers: { 'Cache-Control': 'no-store' } });
}, { public: true });
