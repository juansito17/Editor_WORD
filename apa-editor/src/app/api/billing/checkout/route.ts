import { apiRoute } from '@/lib/auth/apiRoute';
import { json, readJson, withBillingUser } from '@/lib/billing/http';
import { startCheckout } from '@/lib/billing/payments';
import { findPlan } from '@/lib/billing/plans';
import { recordCheckout } from '@/lib/marketing/conversions';

export const runtime = 'nodejs';

/** POST /api/billing/checkout { planId } — a one-time payment: returns the Wompi checkout URL to open. */
export const POST = apiRoute(async (request: Request) => withBillingUser(request, async user => {
    const body = await readJson(request);
    if (!user.isGuest) await recordCheckout(request, user.id, findPlan(body.planId), 'one_time');
    return json(await startCheckout(user, body.planId));
}), { requiresAccount: true });
