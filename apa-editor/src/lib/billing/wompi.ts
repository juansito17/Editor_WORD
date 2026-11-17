import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Wompi (Bancolombia), the payment gateway of the commercial edition. Docs: https://docs.wompi.co
 *
 * - One-time payments go through Web Checkout: the browser is sent to checkout.wompi.co with a
 *   signed amount, and the customer pays with PSE, Nequi, card or Bancolombia.
 * - Subscriptions use a payment source (a tokenized card or Nequi account) that the server
 *   charges each period.
 * - Wompi reports each transaction's outcome to the events URL; the server also looks the
 *   transaction up itself (`getTransaction`), which is what it trusts.
 *
 * Keys: WOMPI_PUBLIC_KEY, WOMPI_PRIVATE_KEY, WOMPI_INTEGRITY_SECRET, WOMPI_EVENTS_SECRET. Test
 * keys (`pub_test_…`) talk to the sandbox, production keys (`pub_prod_…`) to production.
 */

export type WompiTransactionStatus = 'PENDING' | 'APPROVED' | 'DECLINED' | 'VOIDED' | 'ERROR';
export const FINAL_STATUSES: readonly WompiTransactionStatus[] = ['APPROVED', 'DECLINED', 'VOIDED', 'ERROR'];

export interface WompiConfig {
    publicKey: string;
    privateKey: string;
    integritySecret: string;
    eventsSecret: string;
    sandbox: boolean;
    apiUrl: string;
}

export interface WompiTransaction {
    id: string;
    reference: string;
    status: WompiTransactionStatus;
    amount_in_cents: number;
    currency: string;
    payment_method_type?: string | null;
    payment_source_id?: number | string | null;
    status_message?: string | null;
}

export interface WompiPaymentSource {
    id: number | string;
    status: string;
    type: string;
    public_data?: Record<string, unknown>;
}

export class WompiError extends Error {
    constructor(message: string, readonly status?: number) {
        super(message);
        this.name = 'WompiError';
    }
}

export function wompiConfig(): WompiConfig | null {
    const publicKey = process.env.WOMPI_PUBLIC_KEY?.trim();
    const privateKey = process.env.WOMPI_PRIVATE_KEY?.trim();
    const integritySecret = process.env.WOMPI_INTEGRITY_SECRET?.trim();
    const eventsSecret = process.env.WOMPI_EVENTS_SECRET?.trim();
    if (!publicKey || !privateKey || !integritySecret || !eventsSecret) return null;
    const sandbox = !publicKey.startsWith('pub_prod_');
    const apiUrl = (process.env.WOMPI_API_URL?.trim() || (sandbox ? 'https://sandbox.wompi.co/v1' : 'https://production.wompi.co/v1')).replace(/\/+$/, '');
    return { publicKey, privateKey, integritySecret, eventsSecret, sandbox, apiUrl };
}

function sha256Hex(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** `signature:integrity`: SHA-256 of reference + amount in cents + currency [+ expiration] + integrity secret. */
export function integritySignature(reference: string, amountInCents: number, currency: string, secret: string, expirationTime?: string): string {
    return sha256Hex(`${reference}${amountInCents}${currency}${expirationTime ?? ''}${secret}`);
}

export interface WompiEvent {
    event: string;
    data: Record<string, any>;
    environment?: string;
    signature?: { properties?: string[]; checksum?: string };
    timestamp?: number;
    sent_at?: string;
}

function valueAt(data: Record<string, any>, path: string): unknown {
    return path.split('.').reduce<any>((value, key) => value?.[key], data);
}

/**
 * An event is genuine when its checksum is the SHA-256 of the values named in
 * `signature.properties` (read inside `data`, in that order), then the timestamp, then the
 * events secret. The list of properties comes with each event and may change.
 */
export function verifyEventChecksum(event: WompiEvent, secret: string, headerChecksum?: string | null): boolean {
    const properties = event.signature?.properties;
    const received = (headerChecksum || event.signature?.checksum || '').trim().toLowerCase();
    if (!Array.isArray(properties) || properties.length === 0 || !received || typeof event.timestamp !== 'number') return false;
    const values = properties.map(path => valueAt(event.data ?? {}, path));
    if (values.some(value => value === undefined || value === null || typeof value === 'object')) return false;
    const expected = sha256Hex(`${values.join('')}${event.timestamp}${secret}`);
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(received, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
}

export interface CheckoutParams {
    reference: string;
    amountInCents: number;
    currency: string;
    redirectUrl: string;
    customerEmail?: string;
    customerName?: string | null;
    /** ISO 8601: Wompi refuses the link after this moment. */
    expirationTime?: string;
}

export function checkoutUrl(config: WompiConfig, params: CheckoutParams): string {
    const url = new URL('https://checkout.wompi.co/p/');
    url.searchParams.set('public-key', config.publicKey);
    url.searchParams.set('currency', params.currency);
    url.searchParams.set('amount-in-cents', String(params.amountInCents));
    url.searchParams.set('reference', params.reference);
    url.searchParams.set('signature:integrity', integritySignature(params.reference, params.amountInCents, params.currency, config.integritySecret, params.expirationTime));
    url.searchParams.set('redirect-url', params.redirectUrl);
    if (params.expirationTime) url.searchParams.set('expiration-time', params.expirationTime);
    if (params.customerEmail) url.searchParams.set('customer-data:email', params.customerEmail);
    if (params.customerName) url.searchParams.set('customer-data:full-name', params.customerName);
    return url.toString();
}

async function request<T>(config: WompiConfig, path: string, init: { method?: string; auth?: 'public' | 'private'; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json', ...init.headers };
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    if (init.auth) headers.Authorization = `Bearer ${init.auth === 'private' ? config.privateKey : config.publicKey}`;
    let response: Response;
    try {
        response = await fetch(`${config.apiUrl}${path}`, {
            method: init.method ?? 'GET',
            headers,
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
            signal: AbortSignal.timeout(20_000),
        });
    } catch (error) {
        throw new WompiError(`No se pudo contactar a Wompi: ${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!response.ok) {
        const reason = json?.error?.messages ? JSON.stringify(json.error.messages) : json?.error?.reason || text.slice(0, 300);
        throw new WompiError(`Wompi respondió ${response.status}: ${reason}`, response.status);
    }
    return json as T;
}

export async function getTransaction(config: WompiConfig, id: string): Promise<WompiTransaction | null> {
    try {
        const json = await request<{ data: WompiTransaction }>(config, `/transactions/${encodeURIComponent(id)}`);
        return json?.data ?? null;
    } catch (error) {
        if (error instanceof WompiError && error.status === 404) return null;
        throw error;
    }
}

export interface AcceptanceContracts {
    acceptanceToken: string;
    acceptancePermalink: string;
    personalAuthToken: string;
    personalAuthPermalink: string;
}

/**
 * The terms the customer must accept before a payment source is created (one checkbox each).
 * `GET /merchants/info` replaces `GET /merchants/:public_key`, which Wompi retires in 2026.
 */
export async function acceptanceContracts(config: WompiConfig): Promise<AcceptanceContracts> {
    let json: { data: any };
    try {
        json = await request<{ data: any }>(config, '/merchants/info', { headers: { 'x-merchant-public-key': config.publicKey } });
    } catch (error) {
        if (!(error instanceof WompiError && error.status === 404)) throw error;
        json = await request<{ data: any }>(config, `/merchants/${encodeURIComponent(config.publicKey)}`);
    }
    const data = json?.data ?? {};
    const acceptance = data.presigned_acceptance ?? {};
    const personal = data.presigned_personal_data_auth ?? {};
    if (!acceptance.acceptance_token || !personal.acceptance_token) throw new WompiError('Wompi no devolvió los términos de aceptación.');
    return {
        acceptanceToken: acceptance.acceptance_token,
        acceptancePermalink: acceptance.permalink,
        personalAuthToken: personal.acceptance_token,
        personalAuthPermalink: personal.permalink,
    };
}

/** Nequi subscriptions: the customer approves the token in the Nequi app; poll until APPROVED. */
export async function createNequiToken(config: WompiConfig, phoneNumber: string): Promise<{ id: string; status: string }> {
    const json = await request<{ data: { id: string; status: string } }>(config, '/tokens/nequi', { method: 'POST', auth: 'public', body: { phone_number: phoneNumber } });
    return { id: json.data.id, status: json.data.status };
}

export async function getNequiToken(config: WompiConfig, id: string): Promise<{ id: string; status: string }> {
    const json = await request<{ data: { id: string; status: string } }>(config, `/tokens/nequi/${encodeURIComponent(id)}`, { auth: 'public' });
    return { id: json.data.id, status: json.data.status };
}

export async function createPaymentSource(config: WompiConfig, params: { type: 'CARD' | 'NEQUI'; token: string; customerEmail: string; acceptanceToken: string; personalAuthToken: string }): Promise<WompiPaymentSource> {
    const json = await request<{ data: WompiPaymentSource }>(config, '/payment_sources', {
        method: 'POST',
        auth: 'private',
        body: {
            type: params.type,
            token: params.token,
            customer_email: params.customerEmail,
            acceptance_token: params.acceptanceToken,
            accept_personal_auth: params.personalAuthToken,
        },
    });
    return json.data;
}

export async function voidPaymentSource(config: WompiConfig, id: string): Promise<void> {
    await request(config, `/payment_sources/${encodeURIComponent(id)}/void`, { method: 'PUT', auth: 'private' });
}

/** Charges a saved payment source. Cards are charged as recurring (COF) with one installment. */
export async function chargePaymentSource(config: WompiConfig, params: { paymentSourceId: string; type: string; amountInCents: number; currency: string; reference: string; customerEmail: string }): Promise<WompiTransaction> {
    const card = params.type === 'CARD';
    const json = await request<{ data: WompiTransaction }>(config, '/transactions', {
        method: 'POST',
        auth: 'private',
        body: {
            amount_in_cents: params.amountInCents,
            currency: params.currency,
            signature: integritySignature(params.reference, params.amountInCents, params.currency, config.integritySecret),
            customer_email: params.customerEmail,
            reference: params.reference,
            payment_source_id: Number(params.paymentSourceId),
            ...(card ? { payment_method: { installments: 1 }, recurrent: true } : {}),
        },
    });
    return json.data;
}

/** A short label of a payment source for the user ("VISA •••• 4242", "Nequi •••• 1111"). */
export function paymentSourceLabel(source: WompiPaymentSource): string {
    const data = source.public_data ?? {};
    if (source.type === 'NEQUI') {
        const phone = String(data.phone_number ?? '');
        return phone ? `Nequi •••• ${phone.slice(-4)}` : 'Nequi';
    }
    const brand = typeof data.brand === 'string' ? data.brand : 'Tarjeta';
    const last = typeof data.last_four === 'string' ? data.last_four : '';
    return last ? `${brand} •••• ${last}` : brand;
}
