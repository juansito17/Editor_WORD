import { authenticate } from '@/lib/auth/session';
import type { AccountUser } from '@/lib/auth/accounts';
import { isCommercialEdition } from '@/lib/edition';
import { warn } from '@/lib/logger';
import { BillingError } from './payments';
import { WompiError } from './wompi';

/** Shared by the /api/billing routes (all wrapped in `apiRoute`, which already checked the session). */

const NO_STORE = { 'Cache-Control': 'no-store' };

export function json(body: unknown, status = 200): Response {
    return Response.json(body, { status, headers: NO_STORE });
}

/** Runs a billing handler for the signed-in user (or guest); 404 outside the commercial edition. */
export async function withBillingUser(request: Request, handler: (user: AccountUser) => Promise<Response>): Promise<Response> {
    if (!isCommercialEdition()) return json({ error: 'No disponible en esta edición.' }, 404);
    const user = await authenticate(request);
    if (!user) return json({ error: 'Inicia sesión para continuar.', login: '/login' }, 401);
    try {
        return await handler(user);
    } catch (error) {
        if (error instanceof BillingError) return json({ error: error.message }, error.status);
        if (error instanceof WompiError) {
            warn(`[billing] ${error.message}`);
            return json({ error: 'Wompi no respondió como se esperaba. Inténtalo de nuevo en unos minutos.' }, 502);
        }
        throw error;
    }
}

export async function readJson(request: Request, maxBytes = 16 * 1024): Promise<Record<string, unknown>> {
    const text = await request.text();
    if (text.length > maxBytes) throw new BillingError('Solicitud demasiado grande.', 413);
    try {
        const parsed = text ? JSON.parse(text) : {};
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        throw new BillingError('JSON inválido.');
    }
}
