import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { useTestDb } from './helpers/pgliteDb';
import { createLoginSession, upsertUser } from '../src/lib/auth/accounts';
import { creditSummary } from '../src/lib/billing/credits';
import {
    applyTransaction, BillingError, billingStatus, cancelSubscription, MAX_RENEWAL_FAILURES, processDueRenewals,
    RENEW_BEFORE_MS, startCheckout, startSubscription,
} from '../src/lib/billing/payments';
import { DAY_MS } from '../src/lib/billing/plans';
import { checkoutUrl, integritySignature, verifyEventChecksum, wompiConfig, type WompiEvent } from '../src/lib/billing/wompi';
import { POST as eventsRoute } from '../src/app/api/billing/wompi/events/route';
import { POST as cronRoute } from '../src/app/api/billing/cron/route';
import { GET as paymentsRoute } from '../src/app/api/billing/payments/route';
import { billingPayments, billingSubscriptions } from '../src/lib/db/schema';
import type { Db } from '../src/lib/db/client';

const EVENTS_SECRET = 'test_events_secret';
const INTEGRITY_SECRET = 'test_integrity_secret';

/** An in-memory Wompi sandbox: transactions, payment sources and a scripted outcome for charges. */
class FakeWompi {
    transactions = new Map<string, any>();
    sources = new Map<string, any>();
    voided: string[] = [];
    nextChargeStatus: string[] = [];
    charges: any[] = [];
    private seq = 0;

    addTransaction(reference: string, amount: number, status = 'APPROVED') {
        const id = `tx-${++this.seq}`;
        this.transactions.set(id, { id, reference, status, amount_in_cents: amount, currency: 'COP', payment_method_type: 'PSE' });
        return id;
    }

    fetch = vi.fn(async (input: string, init: RequestInit = {}) => {
        const url = new URL(input);
        const path = url.pathname.replace(/^\/v1/, '');
        const auth = (init.headers as Record<string, string> | undefined)?.Authorization ?? '';
        const body = init.body ? JSON.parse(String(init.body)) : null;
        const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } });
        if (url.host !== 'sandbox.wompi.co') throw new Error(`unexpected host ${url.host}`);
        const tx = path.match(/^\/transactions\/([\w-]+)$/);
        if (tx && (init.method ?? 'GET') === 'GET') {
            const found = this.transactions.get(tx[1]);
            return found ? ok(found) : new Response('{}', { status: 404 });
        }
        if (path === '/payment_sources' && init.method === 'POST') {
            expect(auth).toBe('Bearer prv_test_key');
            const id = String(1000 + this.sources.size);
            const source = { id: Number(id), status: 'AVAILABLE', type: body.type, public_data: body.type === 'CARD' ? { brand: 'VISA', last_four: '4242' } : { phone_number: '3991111111' } };
            this.sources.set(id, source);
            return ok(source);
        }
        const voided = path.match(/^\/payment_sources\/(\d+)\/void$/);
        if (voided && init.method === 'PUT') {
            this.voided.push(voided[1]);
            return ok({ id: Number(voided[1]), status: 'VOIDED' });
        }
        if (path === '/transactions' && init.method === 'POST') {
            expect(auth).toBe('Bearer prv_test_key');
            expect(body.signature).toBe(integritySignature(body.reference, body.amount_in_cents, body.currency, INTEGRITY_SECRET));
            this.charges.push(body);
            const id = `tx-${++this.seq}`;
            const created = { id, reference: body.reference, status: this.nextChargeStatus.shift() ?? 'APPROVED', amount_in_cents: body.amount_in_cents, currency: body.currency, payment_method_type: 'CARD', payment_source_id: body.payment_source_id };
            this.transactions.set(id, created);
            return ok(created, 201);
        }
        throw new Error(`unexpected Wompi call ${init.method ?? 'GET'} ${path}`);
    });
}

function signedEvent(transaction: Record<string, unknown>, secret = EVENTS_SECRET, environment = 'test'): WompiEvent {
    const timestamp = 1_800_000_000;
    const properties = ['transaction.id', 'transaction.status', 'transaction.amount_in_cents'];
    const values = [transaction.id, transaction.status, transaction.amount_in_cents].join('');
    const checksum = createHash('sha256').update(`${values}${timestamp}${secret}`).digest('hex').toUpperCase();
    return { event: 'transaction.updated', data: { transaction }, environment, signature: { properties, checksum }, timestamp };
}

describe('billing: Wompi signatures', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('signs checkout links with the integrity secret, expiration included', () => {
        vi.stubEnv('WOMPI_PUBLIC_KEY', 'pub_test_key');
        vi.stubEnv('WOMPI_PRIVATE_KEY', 'prv_test_key');
        vi.stubEnv('WOMPI_INTEGRITY_SECRET', INTEGRITY_SECRET);
        vi.stubEnv('WOMPI_EVENTS_SECRET', EVENTS_SECRET);
        const config = wompiConfig()!;
        expect(config).toMatchObject({ sandbox: true, apiUrl: 'https://sandbox.wompi.co/v1' });
        const url = new URL(checkoutUrl(config, { reference: 'ref-1', amountInCents: 1_990_000, currency: 'COP', redirectUrl: 'https://editor.example/pago', expirationTime: '2026-11-16T20:00:00.000Z' }));
        expect(url.origin + url.pathname).toBe('https://checkout.wompi.co/p/');
        expect(url.searchParams.get('signature:integrity')).toBe(createHash('sha256').update(`ref-11990000COP2026-11-16T20:00:00.000Z${INTEGRITY_SECRET}`).digest('hex'));
        expect(url.searchParams.get('public-key')).toBe('pub_test_key');
        expect(url.searchParams.get('expiration-time')).toBe('2026-11-16T20:00:00.000Z');
    });

    it('accepts an event only with the right checksum', () => {
        const event = signedEvent({ id: '1234-1610641025-49201', status: 'APPROVED', amount_in_cents: 4490000, reference: 'r' });
        expect(verifyEventChecksum(event, EVENTS_SECRET)).toBe(true);
        expect(verifyEventChecksum(event, EVENTS_SECRET, event.signature!.checksum!.toLowerCase())).toBe(true);
        expect(verifyEventChecksum(event, 'otro-secreto')).toBe(false);
        expect(verifyEventChecksum({ ...event, data: { transaction: { ...event.data.transaction, status: 'DECLINED' } } }, EVENTS_SECRET)).toBe(false);
        expect(verifyEventChecksum({ ...event, timestamp: undefined }, EVENTS_SECRET)).toBe(false);
        expect(verifyEventChecksum({ ...event, signature: { properties: [], checksum: 'x' } }, EVENTS_SECRET)).toBe(false);
    });
});

describe('billing: payments', () => {
    let db: Db;
    let reset: () => Promise<void>;
    let close: () => Promise<void>;
    let wompi: FakeWompi;

    beforeAll(async () => {
        ({ db, reset, close } = await useTestDb());
    });

    beforeEach(async () => {
        await reset();
        wompi = new FakeWompi();
        vi.stubGlobal('fetch', wompi.fetch);
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        vi.stubEnv('APP_BASE_URL', 'http://editor.localhost');
        vi.stubEnv('WOMPI_PUBLIC_KEY', 'pub_test_key');
        vi.stubEnv('WOMPI_PRIVATE_KEY', 'prv_test_key');
        vi.stubEnv('WOMPI_INTEGRITY_SECRET', INTEGRITY_SECRET);
        vi.stubEnv('WOMPI_EVENTS_SECRET', EVENTS_SECRET);
        vi.stubEnv('ACCOUNT_FREE_MONTHLY_CREDITS', '0');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    afterAll(async () => {
        await close();
    });

    const account = (email = 'ana@example.com') => upsertUser({ subject: `dev:${email}`, email, name: 'Ana' });

    async function payment(reference: string) {
        const [row] = await db.select().from(billingPayments).where(eq(billingPayments.reference, reference));
        return row;
    }

    it('one-time: records a pending payment and grants the plan once when approved', async () => {
        const user = await account();
        const now = Date.now();
        const { url, reference } = await startCheckout(user, 'mensual', now);
        expect(new URL(url).searchParams.get('amount-in-cents')).toBe('1990000');
        expect(new URL(url).searchParams.get('redirect-url')).toBe('http://editor.localhost/pago');
        expect(await payment(reference)).toMatchObject({ status: 'PENDING', credits: 3000, days: 30, ownerId: user.id });

        const id = wompi.addTransaction(reference, 1_990_000);
        const transaction = wompi.transactions.get(id);
        const results = await Promise.all([applyTransaction(transaction, now), applyTransaction(transaction, now), applyTransaction(transaction, now)]);
        expect(results.filter(result => result === 'granted')).toHaveLength(1);

        const summary = await creditSummary(user, now);
        expect(summary.remainingMicros).toBe(3_000_000);
        expect(summary.grants[0]).toMatchObject({ source: 'purchase', planId: 'mensual', endsAt: now + 30 * DAY_MS });
        expect(await payment(reference)).toMatchObject({ status: 'APPROVED', transactionId: id });

        // A late PENDING event does not undo the approval.
        await applyTransaction({ ...transaction, status: 'PENDING' }, now);
        expect((await payment(reference)).status).toBe('APPROVED');
    });

    it('one-time: no credit for a declined payment or one whose amount was altered', async () => {
        const user = await account();
        const { reference } = await startCheckout(user, 'mensual');
        expect(await applyTransaction({ id: 'tx-x', reference, status: 'APPROVED', amount_in_cents: 100, currency: 'COP' })).toBe('mismatch');
        expect(await applyTransaction({ id: 'tx-y', reference, status: 'DECLINED', amount_in_cents: 1_990_000, currency: 'COP' })).toBe('updated');
        expect((await creditSummary(user)).remainingMicros).toBe(0);
        expect(await applyTransaction({ id: 'tx-z', reference: 'otra', status: 'APPROVED', amount_in_cents: 1, currency: 'COP' })).toBe('unknown');
    });

    it('guests and unknown plans cannot check out', async () => {
        const guest = { id: 'g', email: '', name: null, picture: null, isGuest: true };
        await expect(startCheckout(guest, 'mensual')).rejects.toMatchObject({ status: 403 });
        await expect(startCheckout(await account(), 'gratis')).rejects.toBeInstanceOf(BillingError);
    });

    it('the events webhook settles what Wompi answers, only with a valid checksum', async () => {
        const user = await account();
        const { reference } = await startCheckout(user, 'semestral');
        const id = wompi.addTransaction(reference, 9_990_000);
        const post = (event: WompiEvent) => eventsRoute(new Request('http://editor.localhost/api/billing/wompi/events', { method: 'POST', body: JSON.stringify(event) }));

        // A forged event claiming approval with the wrong secret is rejected before any lookup.
        expect((await post(signedEvent(wompi.transactions.get(id), 'secreto-falso'))).status).toBe(401);
        expect((await post(signedEvent(wompi.transactions.get(id), EVENTS_SECRET, 'prod'))).status).toBe(200);
        expect((await creditSummary(user)).remainingMicros).toBe(0);

        const response = await post(signedEvent(wompi.transactions.get(id)));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ result: 'granted' });
        expect((await creditSummary(user)).remainingMicros).toBe(18_000_000);
    });

    it('the return page settles the transaction for its owner only', async () => {
        const ana = await account();
        const beto = await account('beto@example.com');
        const { reference } = await startCheckout(ana, 'mensual');
        const id = wompi.addTransaction(reference, 1_990_000);
        const get = async (userId: string) => {
            const { token } = await createLoginSession(userId);
            return paymentsRoute(new Request(`http://editor.localhost/api/billing/payments?id=${id}`, { headers: { cookie: `apa_session=${token}` } }));
        };
        expect((await get(beto.id)).status).toBe(404);
        const response = await get(ana.id);
        expect(response.status).toBe(200);
        expect((await response.json()).payment).toMatchObject({ reference, status: 'APPROVED', planName: 'Plan mensual', amountCop: 19_900 });
        expect((await creditSummary(ana)).remainingMicros).toBe(3_000_000);
    });

    const subscriptionInput = { planId: 'mensual', type: 'CARD', token: 'tok_test_1', acceptanceToken: 'acc', personalAuthToken: 'pers' };

    it('subscription: charges the first period, renews before it ends, and keeps the periods back to back', async () => {
        const user = await account();
        const start = Date.now();
        const { subscriptionId, payment: first } = await startSubscription(user, subscriptionInput, start);
        expect(first.status).toBe('APPROVED');
        expect(wompi.charges[0]).toMatchObject({ amount_in_cents: 1_990_000, customer_email: 'ana@example.com', payment_source_id: 1000, recurrent: true, payment_method: { installments: 1 } });
        let [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, subscriptionId));
        expect(subscription).toMatchObject({ status: 'active', paymentMethodLabel: 'VISA •••• 4242', periodCount: 1 });
        const firstEnd = subscription.currentPeriodEnd!;
        expect(subscription.nextAttemptAt).toBe(firstEnd - RENEW_BEFORE_MS);

        // Nothing is due yet.
        expect(await processDueRenewals(start + DAY_MS)).toEqual({ charged: 0, failed: 0 });
        const renewal = await processDueRenewals(firstEnd - RENEW_BEFORE_MS + 1);
        expect(renewal).toEqual({ charged: 1, failed: 0 });
        [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, subscriptionId));
        expect(subscription.currentPeriodEnd).toBe(firstEnd + 30 * DAY_MS);
        expect(wompi.charges.map(charge => charge.reference)).toEqual([
            `apa_sub_${subscriptionId.replace(/-/g, '')}_1`,
            `apa_sub_${subscriptionId.replace(/-/g, '')}_2`,
        ]);
        const status = await billingStatus(user, firstEnd + 1);
        expect(status.credits.grants.map(grant => grant.source)).toEqual(['subscription']);
        expect(status.subscription).toMatchObject({ status: 'active', paymentMethod: 'VISA •••• 4242' });

        await expect(startSubscription(user, subscriptionInput)).rejects.toMatchObject({ status: 409 });
    });

    it('subscription: a declined first charge leaves no subscription; failing renewals cancel it', async () => {
        const user = await account();
        wompi.nextChargeStatus.push('DECLINED');
        const declined = await startSubscription(user, subscriptionInput);
        expect(declined.payment.status).toBe('DECLINED');
        let [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, declined.subscriptionId));
        expect(subscription.status).toBe('failed');
        expect(wompi.voided).toEqual(['1000']);
        expect((await creditSummary(user)).remainingMicros).toBe(0);

        const { subscriptionId } = await startSubscription(user, subscriptionInput);
        [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, subscriptionId));
        let when = subscription.nextAttemptAt!;
        wompi.nextChargeStatus.push(...Array(MAX_RENEWAL_FAILURES).fill('DECLINED'));
        for (let attempt = 1; attempt <= MAX_RENEWAL_FAILURES; attempt++) {
            expect(await processDueRenewals(when)).toEqual({ charged: 0, failed: 1 });
            [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, subscriptionId));
            if (attempt < MAX_RENEWAL_FAILURES) {
                expect(subscription).toMatchObject({ status: 'past_due', failedAttempts: attempt });
                when = subscription.nextAttemptAt!;
            }
        }
        expect(subscription).toMatchObject({ status: 'canceled', nextAttemptAt: null });
        expect(wompi.voided).toEqual(['1000', '1001']);
    });

    it('subscription: canceling stops renewals but keeps the paid period', async () => {
        const user = await account();
        const { subscriptionId } = await startSubscription(user, { ...subscriptionInput, type: 'NEQUI' });
        expect(wompi.charges[0].payment_method).toBeUndefined();
        await cancelSubscription(user);
        const [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, subscriptionId));
        expect(subscription).toMatchObject({ status: 'canceled', paymentMethodLabel: 'Nequi •••• 1111' });
        expect(await processDueRenewals(subscription.currentPeriodEnd!)).toEqual({ charged: 0, failed: 0 });
        expect((await creditSummary(user)).remainingMicros).toBe(3_000_000);
        await expect(cancelSubscription(user)).rejects.toMatchObject({ status: 404 });
    });

    it('subscription: only renewable plans, with terms accepted', async () => {
        const user = await account();
        await expect(startSubscription(user, { ...subscriptionInput, planId: 'semestral' })).rejects.toThrow('pago único');
        await expect(startSubscription(user, { ...subscriptionInput, acceptanceToken: '' })).rejects.toThrow('términos');
        expect(wompi.fetch).not.toHaveBeenCalled();
    });

    it('the renewal cron needs its secret', async () => {
        const call = (auth?: string) => cronRoute(new Request('http://editor.localhost/api/billing/cron', { method: 'POST', headers: auth ? { authorization: auth } : {} }));
        expect((await call('Bearer x')).status).toBe(401);
        vi.stubEnv('BILLING_CRON_SECRET', 'cron-secret');
        expect((await call('Bearer x')).status).toBe(401);
        const response = await call('Bearer cron-secret');
        expect(response.status).toBe(200);
        // `ads`: conversions retried for the ChatGPT ads API (none here: ads not configured).
        expect(await response.json()).toEqual({ charged: 0, failed: 0, ads: { sent: 0, failed: 0 } });
    });
});
