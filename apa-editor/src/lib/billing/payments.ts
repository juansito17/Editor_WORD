import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { billingPayments, billingSubscriptions } from '@/lib/db/schema';
import { appBaseUrl } from '@/lib/auth/cookies';
import type { AccountUser } from '@/lib/auth/accounts';
import { warn } from '@/lib/logger';
import { recordPurchase } from '@/lib/marketing/conversions';
import { addGrant, creditsFromMicros, creditSummary, MICROS_PER_CREDIT } from './credits';
import { DAY_MS, findPlan, listPlans, type Plan } from './plans';
import {
    chargePaymentSource, checkoutUrl, createPaymentSource, FINAL_STATUSES, getTransaction, paymentSourceLabel,
    voidPaymentSource, wompiConfig, WompiError, type WompiConfig, type WompiTransaction,
} from './wompi';

/**
 * Payments of the commercial edition (see wompi.ts for the gateway):
 *
 * - One-time: `startCheckout` records a PENDING payment and returns the Wompi checkout URL.
 * - Subscription: `startSubscription` saves the customer's card or Nequi account as a payment
 *   source and charges the first period; `processDueRenewals` charges the next ones shortly
 *   before each period ends.
 * - `applyTransaction` settles a transaction (from the events webhook, the return page, or a
 *   renewal) and grants the plan's credit once. Everything here is idempotent: Wompi may report
 *   the same transaction several times, and the return page and the webhook may race.
 */

/** Renewals are charged this long before the period ends, so the credit does not lapse. */
export const RENEW_BEFORE_MS = 60 * 60 * 1000;
export const RETRY_AFTER_MS = DAY_MS;
export const MAX_RENEWAL_FAILURES = 3;
const CURRENCY = 'COP';

export class BillingError extends Error {
    constructor(message: string, readonly status = 400) {
        super(message);
        this.name = 'BillingError';
    }
}

function requireConfig(): WompiConfig {
    const config = wompiConfig();
    if (!config) throw new BillingError('Los pagos aún no están configurados en este servidor.', 503);
    return config;
}

function requireAccount(user: AccountUser): void {
    if (user.isGuest || !user.email) throw new BillingError('Inicia sesión para comprar un plan.', 403);
}

function newReference(kind: 'pay' | 'sub', extra = ''): string {
    return `apa_${kind}_${extra}${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/** Where Wompi sends the customer after paying; it appends `?id=<transaction id>`. */
export function returnUrl(): string {
    return `${appBaseUrl()}/pago`;
}

export async function startCheckout(user: AccountUser, planId: unknown, now = Date.now()): Promise<{ url: string; reference: string }> {
    requireAccount(user);
    const config = requireConfig();
    const plan = findPlan(planId);
    if (!plan) throw new BillingError('Ese plan no existe.', 404);
    const reference = newReference('pay');
    const amountInCents = plan.priceCop * 100;
    const db = await getDb();
    await db.insert(billingPayments).values({
        reference, ownerId: user.id, planId: plan.id, kind: 'one_time', amountInCents, currency: CURRENCY,
        credits: plan.credits, days: plan.days, status: 'PENDING', createdAt: now, updatedAt: now,
    });
    // A link that expires keeps an old price from being paid much later.
    const expirationTime = new Date(now + 2 * 60 * 60 * 1000).toISOString();
    const url = checkoutUrl(config, { reference, amountInCents, currency: CURRENCY, redirectUrl: returnUrl(), customerEmail: user.email, customerName: user.name, expirationTime });
    return { url, reference };
}

type PaymentRow = typeof billingPayments.$inferSelect;
type SubscriptionRow = typeof billingSubscriptions.$inferSelect;

export type ApplyResult = 'granted' | 'updated' | 'unchanged' | 'unknown' | 'mismatch';

/**
 * Settles a Wompi transaction against our payment record. The credit of an APPROVED payment
 * is granted at most once (`granted_at` is claimed with a conditional update).
 */
export async function applyTransaction(transaction: WompiTransaction, now = Date.now()): Promise<ApplyResult> {
    const db = await getDb();
    const [payment] = await db.select().from(billingPayments).where(eq(billingPayments.reference, String(transaction.reference ?? '')));
    if (!payment) return 'unknown';
    if (Number(transaction.amount_in_cents) !== payment.amountInCents || transaction.currency !== payment.currency) {
        warn(`[billing] la transacción ${transaction.id} no coincide con el pago ${payment.reference} (monto o moneda)`);
        return 'mismatch';
    }
    const status = transaction.status;
    if (payment.status === status && payment.transactionId === String(transaction.id) && (status !== 'APPROVED' || payment.grantedAt)) return 'unchanged';
    // A final status never goes back to PENDING (a late or repeated event).
    const nextStatus = FINAL_STATUSES.includes(payment.status as any) && status === 'PENDING' ? payment.status : status;
    await db.update(billingPayments).set({
        status: nextStatus,
        transactionId: String(transaction.id),
        paymentMethodType: transaction.payment_method_type ?? payment.paymentMethodType,
        updatedAt: now,
    }).where(eq(billingPayments.reference, payment.reference));

    if (nextStatus === 'APPROVED') {
        const claimed = await db.update(billingPayments).set({ grantedAt: now })
            .where(and(eq(billingPayments.reference, payment.reference), isNull(billingPayments.grantedAt)))
            .returning({ reference: billingPayments.reference });
        if (claimed.length === 0) return 'updated';
        await grantPayment(payment, now);
        await recordPurchase(payment.reference, now);
        return 'granted';
    }
    if (payment.kind === 'subscription' && payment.subscriptionId && ['DECLINED', 'ERROR', 'VOIDED'].includes(nextStatus) && payment.status === 'PENDING') {
        await recordFailedCharge(payment.subscriptionId, now);
    }
    return 'updated';
}

async function grantPayment(payment: PaymentRow, now: number): Promise<void> {
    const db = await getDb();
    const creditMicros = payment.credits * MICROS_PER_CREDIT;
    if (payment.kind !== 'subscription' || !payment.subscriptionId) {
        await addGrant({ ownerId: payment.ownerId, source: 'purchase', planId: payment.planId, periodKey: payment.reference, startsAt: now, endsAt: now + payment.days * DAY_MS, creditMicros }, undefined, now);
        return;
    }
    const [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, payment.subscriptionId));
    // The new period follows the paid one without a gap, or starts now after a lapse.
    const startsAt = subscription?.currentPeriodEnd && subscription.currentPeriodEnd > now ? subscription.currentPeriodEnd : now;
    const endsAt = startsAt + payment.days * DAY_MS;
    await addGrant({ ownerId: payment.ownerId, source: 'subscription', planId: payment.planId, periodKey: payment.reference, startsAt, endsAt, creditMicros }, undefined, now);
    if (!subscription) return;
    const canceled = subscription.status === 'canceled';
    await db.update(billingSubscriptions).set({
        status: canceled ? 'canceled' : 'active',
        currentPeriodEnd: endsAt,
        failedAttempts: 0,
        nextAttemptAt: canceled ? null : endsAt - RENEW_BEFORE_MS,
        updatedAt: now,
    }).where(eq(billingSubscriptions.id, subscription.id));
}

async function recordFailedCharge(subscriptionId: string, now: number): Promise<void> {
    const db = await getDb();
    const [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, subscriptionId));
    if (!subscription || subscription.status === 'canceled' || subscription.status === 'failed') return;
    if (subscription.status === 'pending') {
        // The first charge was declined: there is no subscription to keep.
        await db.update(billingSubscriptions).set({ status: 'failed', nextAttemptAt: null, updatedAt: now }).where(eq(billingSubscriptions.id, subscriptionId));
        await voidSource(subscription);
        return;
    }
    const failedAttempts = subscription.failedAttempts + 1;
    if (failedAttempts >= MAX_RENEWAL_FAILURES) {
        await db.update(billingSubscriptions).set({ status: 'canceled', failedAttempts, nextAttemptAt: null, canceledAt: now, updatedAt: now }).where(eq(billingSubscriptions.id, subscriptionId));
        await voidSource(subscription);
        return;
    }
    await db.update(billingSubscriptions).set({ status: 'past_due', failedAttempts, nextAttemptAt: now + RETRY_AFTER_MS, updatedAt: now }).where(eq(billingSubscriptions.id, subscriptionId));
}

async function voidSource(subscription: SubscriptionRow): Promise<void> {
    const config = wompiConfig();
    if (!config) return;
    await voidPaymentSource(config, subscription.paymentSourceId).catch(error => warn(`[billing] no se pudo anular la fuente de pago ${subscription.paymentSourceId}: ${String(error)}`));
}

/** The return page and the webhook: look the transaction up at Wompi (the source of truth) and settle it. */
export async function settleTransactionById(transactionId: string, now = Date.now()): Promise<{ transaction: WompiTransaction; result: ApplyResult } | null> {
    const config = requireConfig();
    const transaction = await getTransaction(config, transactionId);
    if (!transaction) return null;
    return { transaction, result: await applyTransaction(transaction, now) };
}

export interface PaymentView {
    reference: string;
    planId: string;
    planName: string;
    kind: string;
    status: string;
    amountCop: number;
    credits: number;
    days: number;
    createdAt: number;
}

function planName(planId: string): string {
    return findPlan(planId)?.name ?? planId;
}

function paymentView(row: PaymentRow): PaymentView {
    return {
        reference: row.reference, planId: row.planId, planName: planName(row.planId), kind: row.kind, status: row.status,
        amountCop: row.amountInCents / 100, credits: row.credits, days: row.days, createdAt: row.createdAt,
    };
}

/** For the return page: the payment behind a Wompi transaction id, if it is this user's. */
export async function paymentForTransaction(user: AccountUser, transactionId: string, now = Date.now()): Promise<PaymentView | null> {
    requireAccount(user);
    const settled = await settleTransactionById(transactionId, now);
    if (!settled) return null;
    const db = await getDb();
    const [payment] = await db.select().from(billingPayments).where(eq(billingPayments.reference, String(settled.transaction.reference)));
    if (!payment || payment.ownerId !== user.id) return null;
    return paymentView(payment);
}

// ---------------------------------------------------------------- subscriptions ---

export interface SubscriptionInput {
    planId: unknown;
    type: unknown;
    token: unknown;
    acceptanceToken: unknown;
    personalAuthToken: unknown;
}

const LIVE_STATUSES = ['pending', 'active', 'past_due'];

export async function liveSubscription(ownerId: string): Promise<SubscriptionRow | null> {
    const db = await getDb();
    const [row] = await db.select().from(billingSubscriptions)
        .where(and(eq(billingSubscriptions.ownerId, ownerId), inArray(billingSubscriptions.status, LIVE_STATUSES)));
    return row ?? null;
}

export async function startSubscription(user: AccountUser, input: SubscriptionInput, now = Date.now()): Promise<{ subscriptionId: string; payment: PaymentView }> {
    requireAccount(user);
    const config = requireConfig();
    const plan = findPlan(input.planId);
    if (!plan) throw new BillingError('Ese plan no existe.', 404);
    if (!plan.renewable) throw new BillingError('Ese plan solo se vende con pago único.');
    const type = input.type === 'CARD' || input.type === 'NEQUI' ? input.type : null;
    if (!type) throw new BillingError('Elige tarjeta o Nequi.');
    for (const field of ['token', 'acceptanceToken', 'personalAuthToken'] as const) {
        if (typeof input[field] !== 'string' || !(input[field] as string).trim() || (input[field] as string).length > 2000) {
            throw new BillingError(field === 'token' ? 'Faltan los datos del medio de pago.' : 'Debes aceptar los términos de Wompi.');
        }
    }
    if (await liveSubscription(user.id)) throw new BillingError('Ya tienes una suscripción activa.', 409);

    const source = await createPaymentSource(config, {
        type, token: input.token as string, customerEmail: user.email,
        acceptanceToken: input.acceptanceToken as string, personalAuthToken: input.personalAuthToken as string,
    }).catch(error => {
        throw new BillingError(error instanceof WompiError ? `Wompi no aceptó el medio de pago. ${error.message}` : 'No se pudo guardar el medio de pago.', 502);
    });
    if (String(source.status).toUpperCase() !== 'AVAILABLE') throw new BillingError('Wompi no habilitó el medio de pago para cobros recurrentes.', 502);

    const db = await getDb();
    const id = randomUUID();
    try {
        await db.insert(billingSubscriptions).values({
            id, ownerId: user.id, planId: plan.id, status: 'pending', paymentSourceId: String(source.id), paymentMethodType: type,
            paymentMethodLabel: paymentSourceLabel(source), customerEmail: user.email, createdAt: now, updatedAt: now,
        });
    } catch (error) {
        // Two tabs subscribing at once: the unique index keeps one live subscription.
        await voidPaymentSource(config, String(source.id)).catch(() => {});
        throw new BillingError('Ya tienes una suscripción activa.', 409);
    }
    const [subscription] = await db.select().from(billingSubscriptions).where(eq(billingSubscriptions.id, id));
    const payment = await chargeSubscription(config, subscription, plan, now);
    return { subscriptionId: id, payment };
}

/** Charges the subscription's next period (once per period: the reference names it). */
async function chargeSubscription(config: WompiConfig, subscription: SubscriptionRow, plan: Plan, now: number): Promise<PaymentView> {
    const db = await getDb();
    const period = subscription.periodCount + 1;
    const reference = `apa_sub_${subscription.id.replace(/-/g, '')}_${period}`;
    await db.insert(billingPayments).values({
        reference, ownerId: subscription.ownerId, planId: plan.id, kind: 'subscription', subscriptionId: subscription.id,
        amountInCents: plan.priceCop * 100, currency: CURRENCY, credits: plan.credits, days: plan.days,
        status: 'PENDING', createdAt: now, updatedAt: now,
    }).onConflictDoNothing({ target: billingPayments.reference });
    await db.update(billingSubscriptions).set({ periodCount: period, nextAttemptAt: now + RETRY_AFTER_MS, updatedAt: now }).where(eq(billingSubscriptions.id, subscription.id));

    const [payment] = await db.select().from(billingPayments).where(eq(billingPayments.reference, reference));
    if (payment.status !== 'PENDING' || payment.transactionId) return paymentView(payment);
    try {
        const transaction = await chargePaymentSource(config, {
            paymentSourceId: subscription.paymentSourceId, type: subscription.paymentMethodType,
            amountInCents: payment.amountInCents, currency: payment.currency, reference, customerEmail: subscription.customerEmail,
        });
        const settled = await waitForFinalStatus(config, transaction);
        await applyTransaction(settled, Date.now());
    } catch (error) {
        warn(`[billing] falló el cobro ${reference}: ${String(error)}`);
        await applyTransaction({ id: `failed_${reference}`, reference, status: 'ERROR', amount_in_cents: payment.amountInCents, currency: payment.currency }, Date.now());
    }
    const [updated] = await db.select().from(billingPayments).where(eq(billingPayments.reference, reference));
    return paymentView(updated);
}

/** Card charges usually settle within seconds: wait a little so the user sees the outcome. */
async function waitForFinalStatus(config: WompiConfig, transaction: WompiTransaction, attempts = 6, delayMs = 1500): Promise<WompiTransaction> {
    let current = transaction;
    for (let i = 0; i < attempts && !FINAL_STATUSES.includes(current.status); i++) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
        current = (await getTransaction(config, String(current.id)).catch(() => null)) ?? current;
    }
    return current;
}

/** Stops renewals. The period already paid for keeps its credit until it ends. */
export async function cancelSubscription(user: AccountUser, now = Date.now()): Promise<void> {
    requireAccount(user);
    const subscription = await liveSubscription(user.id);
    if (!subscription) throw new BillingError('No tienes una suscripción activa.', 404);
    const db = await getDb();
    await db.update(billingSubscriptions).set({ status: 'canceled', canceledAt: now, nextAttemptAt: null, updatedAt: now }).where(eq(billingSubscriptions.id, subscription.id));
    await voidSource(subscription);
}

/** Charges the subscriptions whose period is about to end. Run it every hour (POST /api/billing/cron). */
export async function processDueRenewals(now = Date.now(), limit = 50): Promise<{ charged: number; failed: number }> {
    const config = wompiConfig();
    if (!config) return { charged: 0, failed: 0 };
    const db = await getDb();
    const due = await db.select().from(billingSubscriptions)
        .where(and(inArray(billingSubscriptions.status, LIVE_STATUSES), lte(billingSubscriptions.nextAttemptAt, now)))
        .limit(limit);
    let charged = 0;
    let failed = 0;
    for (const subscription of due) {
        const plan = findPlan(subscription.planId);
        if (!plan) {
            warn(`[billing] la suscripción ${subscription.id} usa el plan ${subscription.planId}, que ya no existe; se cancela`);
            await db.update(billingSubscriptions).set({ status: 'canceled', canceledAt: now, nextAttemptAt: null, updatedAt: now }).where(eq(billingSubscriptions.id, subscription.id));
            await voidSource(subscription);
            continue;
        }
        // A charge of this period still pending at Wompi: settle it instead of charging again.
        const [pending] = await db.select().from(billingPayments)
            .where(and(eq(billingPayments.subscriptionId, subscription.id), eq(billingPayments.status, 'PENDING')))
            .orderBy(desc(billingPayments.createdAt)).limit(1);
        if (pending?.transactionId) {
            await settleTransactionById(pending.transactionId, now).catch(error => warn(`[billing] ${String(error)}`));
            continue;
        }
        if (subscription.status === 'pending') {
            // The first charge never reached Wompi (the server stopped midway): nothing was paid.
            await db.update(billingSubscriptions).set({ status: 'failed', nextAttemptAt: null, updatedAt: now }).where(eq(billingSubscriptions.id, subscription.id));
            await voidSource(subscription);
            continue;
        }
        const view = await chargeSubscription(config, subscription, plan, now);
        if (view.status === 'APPROVED') charged++;
        else if (view.status !== 'PENDING') failed++;
    }
    return { charged, failed };
}

// ---------------------------------------------------------------- status ---

export interface BillingStatus {
    configured: boolean;
    sandbox: boolean;
    /** The browser tokenizes cards directly with Wompi (public key only): the number never reaches this server. */
    publicKey: string | null;
    apiUrl: string | null;
    plans: Plan[];
    credits: {
        remaining: number;
        total: number;
        used: number;
        grants: Array<{ source: string; planId: string | null; planName: string | null; endsAt: number; credits: number; used: number }>;
    };
    subscription: { planId: string; planName: string; status: string; paymentMethod: string | null; currentPeriodEnd: number | null; nextAttemptAt: number | null } | null;
    payments: PaymentView[];
}

export async function billingStatus(user: AccountUser, now = Date.now()): Promise<BillingStatus> {
    const config = wompiConfig();
    const summary = await creditSummary(user, now);
    const db = await getDb();
    const subscription = user.isGuest ? null : await liveSubscription(user.id);
    const payments = user.isGuest ? [] : await db.select().from(billingPayments)
        .where(eq(billingPayments.ownerId, user.id)).orderBy(desc(billingPayments.createdAt)).limit(10);
    return {
        configured: !!config,
        sandbox: config?.sandbox ?? false,
        publicKey: config?.publicKey ?? null,
        apiUrl: config?.apiUrl ?? null,
        plans: listPlans(),
        credits: {
            remaining: creditsFromMicros(summary.remainingMicros),
            total: creditsFromMicros(summary.totalMicros),
            used: Math.ceil(summary.usedMicros / MICROS_PER_CREDIT),
            grants: summary.grants.map(grant => ({
                source: grant.source, planId: grant.planId, planName: grant.planId ? planName(grant.planId) : null, endsAt: grant.endsAt,
                credits: creditsFromMicros(grant.creditMicros), used: Math.ceil(grant.usedMicros / MICROS_PER_CREDIT),
            })),
        },
        subscription: subscription ? {
            planId: subscription.planId, planName: planName(subscription.planId), status: subscription.status,
            paymentMethod: subscription.paymentMethodLabel, currentPeriodEnd: subscription.currentPeriodEnd, nextAttemptAt: subscription.nextAttemptAt,
        } : null,
        payments: payments.filter(row => row.status !== 'PENDING' || now - row.createdAt < DAY_MS).map(paymentView),
    };
}
