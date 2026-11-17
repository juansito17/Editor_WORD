import { timingSafeEqual } from 'node:crypto';
import { apiRoute } from '@/lib/auth/apiRoute';
import { isCommercialEdition } from '@/lib/edition';
import { processDueRenewals } from '@/lib/billing/payments';
import { retryAdsEvents } from '@/lib/marketing/conversions';

export const runtime = 'nodejs';

function authorized(request: Request): boolean {
    const secret = process.env.BILLING_CRON_SECRET?.trim();
    if (!secret) return false;
    const expected = Buffer.from(`Bearer ${secret}`);
    const received = Buffer.from(request.headers.get('authorization') ?? '');
    return expected.length === received.length && timingSafeEqual(expected, received);
}

/**
 * POST /api/billing/cron — charges the subscriptions due for renewal and retries the conversions
 * the ChatGPT ads API did not take yet. Call it every hour from a scheduler (cron, the host's
 * scheduled jobs) with `Authorization: Bearer <BILLING_CRON_SECRET>`.
 */
export const POST = apiRoute(async (request: Request) => {
    if (!isCommercialEdition() || !authorized(request)) {
        return Response.json({ error: 'No autorizado.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    }
    const result = await processDueRenewals();
    const ads = await retryAdsEvents();
    return Response.json({ ...result, ads }, { headers: { 'Cache-Control': 'no-store' } });
}, { public: true });
