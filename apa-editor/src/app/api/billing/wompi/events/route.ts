import { apiRoute } from '@/lib/auth/apiRoute';
import { isCommercialEdition } from '@/lib/edition';
import { warn } from '@/lib/logger';
import { settleTransactionById } from '@/lib/billing/payments';
import { verifyEventChecksum, wompiConfig, type WompiEvent } from '@/lib/billing/wompi';

export const runtime = 'nodejs';

const MAX_EVENT_BYTES = 64 * 1024;

function reply(status: number, body: Record<string, unknown> = {}): Response {
    return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * POST /api/billing/wompi/events — Wompi's events URL (configure it in the Wompi dashboard as
 * `<APP_BASE_URL>/api/billing/wompi/events`, one for sandbox and one for production).
 *
 * The event must carry a valid checksum (WOMPI_EVENTS_SECRET). Even then the server looks the
 * transaction up at Wompi and settles what Wompi answers. Anything but 200 makes Wompi retry
 * (up to 3 times in 24 h), so a failure to settle answers 500.
 */
export const POST = apiRoute(async (request: Request) => {
    const config = wompiConfig();
    if (!isCommercialEdition() || !config) return reply(404, { error: 'Pagos no configurados.' });
    const text = await request.text();
    if (text.length > MAX_EVENT_BYTES) return reply(413);
    let event: WompiEvent;
    try {
        event = JSON.parse(text);
    } catch {
        return reply(400, { error: 'JSON inválido.' });
    }
    if (!verifyEventChecksum(event, config.eventsSecret, request.headers.get('x-event-checksum'))) {
        warn('[billing] evento de Wompi con firma inválida; se ignora');
        return reply(401, { error: 'Firma inválida.' });
    }
    const expectedEnvironment = config.sandbox ? 'test' : 'prod';
    if (event.environment && event.environment !== expectedEnvironment) return reply(200, { ignored: 'environment' });
    if (event.event !== 'transaction.updated') return reply(200, { ignored: event.event });

    const id = event.data?.transaction?.id;
    if (typeof id !== 'string' || !id) return reply(200, { ignored: 'no transaction' });
    try {
        const settled = await settleTransactionById(id);
        return reply(200, { result: settled?.result ?? 'not found' });
    } catch (error) {
        warn(`[billing] no se pudo procesar el evento de la transacción ${id}: ${String(error)}`);
        return reply(500, { error: 'No se pudo procesar; Wompi reintentará.' });
    }
}, { public: true });
