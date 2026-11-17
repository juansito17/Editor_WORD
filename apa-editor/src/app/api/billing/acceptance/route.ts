import { apiRoute } from '@/lib/auth/apiRoute';
import { json, withBillingUser } from '@/lib/billing/http';
import { BillingError } from '@/lib/billing/payments';
import { acceptanceContracts, wompiConfig, type AcceptanceContracts } from '@/lib/billing/wompi';

export const runtime = 'nodejs';

const CACHE_MS = 10 * 60 * 1000;
let cached: { at: number; key: string; value: AcceptanceContracts } | null = null;

/**
 * GET /api/billing/acceptance — Wompi's terms (with their links) that the customer accepts
 * before saving a card or Nequi account for the subscription.
 */
export const GET = apiRoute(async (request: Request) => withBillingUser(request, async () => {
    const config = wompiConfig();
    if (!config) throw new BillingError('Los pagos aún no están configurados en este servidor.', 503);
    if (!cached || cached.key !== config.publicKey || Date.now() - cached.at > CACHE_MS) {
        cached = { at: Date.now(), key: config.publicKey, value: await acceptanceContracts(config) };
    }
    return json(cached.value);
}), { requiresAccount: true });
