import { apiRoute } from '@/lib/auth/apiRoute';
import { json, readJson, withBillingUser } from '@/lib/billing/http';
import { BillingError } from '@/lib/billing/payments';
import { createNequiToken, getNequiToken, wompiConfig } from '@/lib/billing/wompi';

export const runtime = 'nodejs';

function requireConfig() {
    const config = wompiConfig();
    if (!config) throw new BillingError('Los pagos aún no están configurados en este servidor.', 503);
    return config;
}

/**
 * POST /api/billing/nequi { phone } — asks Nequi to authorize recurring charges: the customer
 * approves it in the Nequi app. GET /api/billing/nequi?id=… — the token's status (PENDING,
 * APPROVED or DECLINED); once APPROVED, its id goes to POST /api/billing/subscription.
 */
export const POST = apiRoute(async (request: Request) => withBillingUser(request, async () => {
    const body = await readJson(request);
    const phone = typeof body.phone === 'string' ? body.phone.replace(/\D/g, '') : '';
    if (!/^3\d{9}$/.test(phone)) throw new BillingError('Escribe el celular de Nequi: 10 dígitos que empiezan por 3.');
    return json(await createNequiToken(requireConfig(), phone));
}), { requiresAccount: true });

export const GET = apiRoute(async (request: Request) => withBillingUser(request, async () => {
    const id = new URL(request.url).searchParams.get('id')?.trim() ?? '';
    if (!/^[\w-]{1,80}$/.test(id)) throw new BillingError('Token inválido.');
    return json(await getNequiToken(requireConfig(), id));
}), { requiresAccount: true });
