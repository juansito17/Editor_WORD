import { apiRoute } from '@/lib/auth/apiRoute';
import { json, withBillingUser } from '@/lib/billing/http';
import { paymentForTransaction } from '@/lib/billing/payments';

export const runtime = 'nodejs';

/**
 * GET /api/billing/payments?id=<Wompi transaction id> — the return page after paying. Looks the
 * transaction up at Wompi and settles it, so the credit arrives even if the webhook is late.
 */
export const GET = apiRoute(async (request: Request) => withBillingUser(request, async user => {
    const id = new URL(request.url).searchParams.get('id')?.trim() ?? '';
    if (!/^[\w-]{1,80}$/.test(id)) return json({ error: 'Transacción inválida.' }, 400);
    const payment = await paymentForTransaction(user, id);
    if (!payment) return json({ error: 'No encontramos ese pago.' }, 404);
    return json({ payment });
}), { requiresAccount: true });
