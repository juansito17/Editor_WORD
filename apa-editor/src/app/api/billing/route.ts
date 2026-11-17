import { apiRoute } from '@/lib/auth/apiRoute';
import { json, withBillingUser } from '@/lib/billing/http';
import { billingStatus } from '@/lib/billing/payments';

export const runtime = 'nodejs';

/** GET /api/billing — plans, AI credit left, subscription and recent payments of whoever is using the editor. */
export const GET = apiRoute(async (request: Request) => withBillingUser(request, async user => json(await billingStatus(user))));
