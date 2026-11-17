import { apiRoute } from '@/lib/auth/apiRoute';
import { json, readJson, withBillingUser } from '@/lib/billing/http';
import { cancelSubscription, startSubscription } from '@/lib/billing/payments';
import { findPlan } from '@/lib/billing/plans';
import { recordCheckout } from '@/lib/marketing/conversions';

export const runtime = 'nodejs';

/**
 * POST /api/billing/subscription { planId, type: 'CARD' | 'NEQUI', token, acceptanceToken, personalAuthToken }
 * — saves the tokenized card or Nequi account at Wompi and charges the first period. The card
 * is tokenized by the browser directly with Wompi: its number never reaches this server.
 */
export const POST = apiRoute(async (request: Request) => withBillingUser(request, async user => {
    const body = await readJson(request);
    // Before the first charge, which Wompi may approve within this request.
    if (!user.isGuest) await recordCheckout(request, user.id, findPlan(body.planId), 'subscription');
    return json(await startSubscription(user, {
        planId: body.planId,
        type: body.type,
        token: body.token,
        acceptanceToken: body.acceptanceToken,
        personalAuthToken: body.personalAuthToken,
    }));
}), { requiresAccount: true });

/** DELETE /api/billing/subscription — stops renewals; the paid period keeps its credit. */
export const DELETE = apiRoute(async (request: Request) => withBillingUser(request, async user => {
    await cancelSubscription(user);
    return json({ ok: true });
}), { requiresAccount: true });
