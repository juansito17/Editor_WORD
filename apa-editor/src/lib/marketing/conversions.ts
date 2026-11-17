import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { billingPayments, conversionEvents } from '@/lib/db/schema';
import { readCookie } from '@/lib/auth/cookies';
import { isCommercialEdition } from '@/lib/edition';
import { warn } from '@/lib/logger';
import type { Plan } from '@/lib/billing/plans';
import { attributionCookieName, parseAttribution } from './attribution';
import { ADS_CONSENT_COOKIE, adsMeasurementAllowed, parseAdsConsent } from './consent';
import { siteUrl } from './pages';
import {
    CAPI_MAX_AGE_MS, CapiError, capiEvent, openAiAdsConfig, sendCapiEvents,
    type ConversionRecord, type ConversionType, type StoredAttribution,
} from './openaiAds';

/**
 * The commercial edition's conversion funnel: who signs up, exports their first Word file,
 * starts a checkout and pays, and which ad or campaign brought them (attribution.ts).
 *
 * - Each conversion is a row of `conversion_events`, recorded once (its id says which one).
 * - The funnel report (`funnelReport`, `npm run report:funnel`) groups them by source/campaign.
 * - With ChatGPT ads configured (openaiAds.ts) and the visitor's consent (consent.ts), each
 *   conversion is also sent to the Conversions API; failed sends are retried by the billing
 *   cron (`retryAdsEvents`) while OpenAI still accepts them (7 days).
 *
 * Recording never fails the request it rides on: errors are logged and swallowed.
 */

const NOT_SENT_STATUSES = ['pending', 'failed'];
export const MAX_ADS_ATTEMPTS = 5;
const OBREF_COOKIE = '__obref';

interface VisitContext {
    attribution: StoredAttribution | null;
    adsAllowed: boolean;
}

/** Attribution and consent of the browser making this request. */
export function visitContext(request: Request): VisitContext {
    const adsAllowed = adsMeasurementAllowed(parseAdsConsent(readCookie(request, ADS_CONSENT_COOKIE)));
    const attribution: StoredAttribution | null = parseAttribution(readCookie(request, attributionCookieName()));
    const obref = adsAllowed ? readCookie(request, OBREF_COOKIE)?.trim() : null;
    if (obref && obref.length <= 200) return { attribution: { ...(attribution ?? { at: Date.now() }), obref }, adsAllowed };
    return { attribution, adsAllowed };
}

interface NewConversion {
    id: string;
    type: ConversionType;
    ownerId: string;
    occurredAt: number;
    amountInCents?: number | null;
    currency?: string | null;
    planId?: string | null;
    paymentKind?: string | null;
    attribution: StoredAttribution | null;
    adsAllowed: boolean;
}

function adsStatusFor(adsAllowed: boolean): string {
    if (!openAiAdsConfig()) return 'off';
    return adsAllowed ? 'pending' : 'not_allowed';
}

/** Inserts the conversion unless it exists; sends it to the ads API in the background. */
async function record(conversion: NewConversion): Promise<boolean> {
    const db = await getDb();
    const adsStatus = adsStatusFor(conversion.adsAllowed);
    const inserted = await db.insert(conversionEvents).values({
        id: conversion.id,
        ownerId: conversion.ownerId,
        type: conversion.type,
        occurredAt: conversion.occurredAt,
        amountInCents: conversion.amountInCents ?? null,
        currency: conversion.currency ?? null,
        planId: conversion.planId ?? null,
        paymentKind: conversion.paymentKind ?? null,
        attribution: conversion.attribution,
        adsStatus,
    }).onConflictDoNothing({ target: conversionEvents.id }).returning({ id: conversionEvents.id });
    if (inserted.length === 0) return false;
    if (adsStatus === 'pending') void deliverAdsEvent(conversion.id).catch(error => warn(`[conversions] ${conversion.id}: ${String(error)}`));
    return true;
}

async function safely(label: string, task: () => Promise<unknown>): Promise<void> {
    if (!isCommercialEdition()) return;
    try {
        await task();
    } catch (error) {
        warn(`[conversions] no se pudo registrar ${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/** A new account (Google or development login). */
export function recordSignUp(request: Request, userId: string, now = Date.now()): Promise<void> {
    return safely('sign_up', () => record({ id: `sign_up:${userId}`, type: 'sign_up', ownerId: userId, occurredAt: now, ...visitContext(request) }));
}

/** A Word file exported; only an owner's first one counts. Guests included. */
export function recordFirstExport(request: Request, ownerId: string, now = Date.now()): Promise<void> {
    return safely('first_export', async () => {
        const db = await getDb();
        const [existing] = await db.select({ id: conversionEvents.id }).from(conversionEvents)
            .where(and(eq(conversionEvents.ownerId, ownerId), eq(conversionEvents.type, 'first_export'))).limit(1);
        if (existing) return;
        await record({ id: `first_export:${ownerId}`, type: 'first_export', ownerId, occurredAt: now, ...visitContext(request) });
    });
}

/** The account opened a payment (one-time checkout or subscription), before Wompi is asked. */
export function recordCheckout(request: Request, ownerId: string, plan: Plan | null, kind: 'one_time' | 'subscription', now = Date.now()): Promise<void> {
    if (!plan) return Promise.resolve();
    return safely('checkout', () => record({
        id: `checkout:${randomUUID()}`, type: 'checkout', ownerId, occurredAt: now,
        amountInCents: plan.priceCop * 100, currency: 'COP', planId: plan.id, paymentKind: kind,
        ...visitContext(request),
    }));
}

/**
 * An approved payment whose credit was just granted (from the webhook, the return page or a
 * renewal: there is no browser here). A subscription counts once, at its first charge; the
 * attribution and consent are those of the owner's latest checkout (or other conversion).
 */
export function recordPurchase(reference: string, now = Date.now()): Promise<void> {
    return safely('purchase', async () => {
        const db = await getDb();
        const [payment] = await db.select().from(billingPayments).where(eq(billingPayments.reference, reference));
        if (!payment || payment.status !== 'APPROVED') return;
        const id = payment.kind === 'subscription' && payment.subscriptionId ? `purchase:sub:${payment.subscriptionId}` : `purchase:${payment.reference}`;
        const [latest] = await db.select({ attribution: conversionEvents.attribution, adsStatus: conversionEvents.adsStatus })
            .from(conversionEvents)
            .where(and(eq(conversionEvents.ownerId, payment.ownerId), inArray(conversionEvents.type, ['checkout', 'sign_up', 'first_export'])))
            .orderBy(desc(conversionEvents.occurredAt))
            .limit(1);
        await record({
            id, type: 'purchase', ownerId: payment.ownerId, occurredAt: now,
            amountInCents: payment.amountInCents, currency: payment.currency, planId: payment.planId, paymentKind: payment.kind,
            attribution: (latest?.attribution as StoredAttribution | null) ?? null,
            // The visitor's answer when they started paying ('off': ads were not configured then).
            adsAllowed: !!latest && latest.adsStatus !== 'not_allowed' && latest.adsStatus !== 'off',
        });
    });
}

/** Signing in after trying the editor: the guest's conversions become the account's. */
export async function adoptGuestConversions(guestId: string, accountId: string): Promise<void> {
    const db = await getDb();
    await db.update(conversionEvents).set({ ownerId: accountId }).where(eq(conversionEvents.ownerId, guestId));
}

type ConversionRow = typeof conversionEvents.$inferSelect;

function toRecord(row: ConversionRow): ConversionRecord {
    return {
        id: row.id, type: row.type as ConversionType, ownerId: row.ownerId, occurredAt: row.occurredAt,
        amountInCents: row.amountInCents, currency: row.currency, planId: row.planId, paymentKind: row.paymentKind,
        attribution: (row.attribution as StoredAttribution | null) ?? null,
    };
}

/** Sends one recorded conversion to the Conversions API and stores the outcome. */
export async function deliverAdsEvent(id: string, now = Date.now(), fetchImpl: typeof fetch = fetch): Promise<'sent' | 'failed' | 'skipped'> {
    const config = openAiAdsConfig();
    const base = siteUrl();
    const db = await getDb();
    const [row] = await db.select().from(conversionEvents).where(eq(conversionEvents.id, id));
    if (!row || !NOT_SENT_STATUSES.includes(row.adsStatus) || !config || !base) return 'skipped';
    const attempts = row.adsAttempts + 1;
    if (now - row.occurredAt >= CAPI_MAX_AGE_MS) {
        await db.update(conversionEvents).set({ adsStatus: 'failed', adsAttempts: MAX_ADS_ATTEMPTS, adsError: 'más de 7 días: OpenAI ya no lo acepta' }).where(eq(conversionEvents.id, id));
        return 'failed';
    }
    try {
        await sendCapiEvents(config, [capiEvent(toRecord(row), base)], fetchImpl);
        await db.update(conversionEvents).set({ adsStatus: 'sent', adsAttempts: attempts, adsError: null }).where(eq(conversionEvents.id, id));
        return 'sent';
    } catch (error) {
        const retryable = !(error instanceof CapiError) || error.retryable;
        await db.update(conversionEvents).set({
            adsStatus: 'failed',
            adsAttempts: retryable ? attempts : MAX_ADS_ATTEMPTS,
            adsError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
        }).where(eq(conversionEvents.id, id));
        warn(`[conversions] OpenAI no aceptó ${id}: ${error instanceof Error ? error.message : String(error)}`);
        return 'failed';
    }
}

/** Retries conversions that could not be sent yet (called by the billing cron). */
export async function retryAdsEvents(now = Date.now(), limit = 100): Promise<{ sent: number; failed: number }> {
    if (!isCommercialEdition() || !openAiAdsConfig()) return { sent: 0, failed: 0 };
    const db = await getDb();
    const rows = await db.select({ id: conversionEvents.id }).from(conversionEvents)
        .where(and(
            inArray(conversionEvents.adsStatus, NOT_SENT_STATUSES),
            lt(conversionEvents.adsAttempts, MAX_ADS_ATTEMPTS),
            gte(conversionEvents.occurredAt, now - CAPI_MAX_AGE_MS),
        ))
        .orderBy(conversionEvents.occurredAt)
        .limit(limit);
    let sent = 0;
    let failed = 0;
    for (const { id } of rows) {
        const outcome = await deliverAdsEvent(id, now);
        if (outcome === 'sent') sent++;
        else if (outcome === 'failed') failed++;
    }
    return { sent, failed };
}

export interface FunnelRow {
    source: string;
    campaign: string;
    signUps: number;
    firstExports: number;
    checkouts: number;
    purchases: number;
    revenueCop: number;
}

/**
 * Conversions since `since`, by traffic source and campaign. The source is `utm_source`, or
 * "chatgpt" for an ad click without UTM parameters (`oppref` only), or "(directo)".
 */
export async function funnelReport(since: number): Promise<FunnelRow[]> {
    const db = await getDb();
    const source = sql<string>`coalesce(nullif(${conversionEvents.attribution}->>'utm_source', ''), case when ${conversionEvents.attribution}->>'oppref' is not null then 'chatgpt' end, '(directo)')`;
    const campaign = sql<string>`coalesce(${conversionEvents.attribution}->>'utm_campaign', '')`;
    const rows = await db.select({
        source,
        campaign,
        type: conversionEvents.type,
        count: sql<number>`count(*)::int`,
        amount: sql<number>`coalesce(sum(${conversionEvents.amountInCents}), 0)::bigint`,
    }).from(conversionEvents)
        .where(gte(conversionEvents.occurredAt, since))
        .groupBy(source, campaign, conversionEvents.type);

    const byKey = new Map<string, FunnelRow>();
    for (const row of rows) {
        const key = `${row.source}\u0000${row.campaign}`;
        let entry = byKey.get(key);
        if (!entry) {
            entry = { source: row.source, campaign: row.campaign, signUps: 0, firstExports: 0, checkouts: 0, purchases: 0, revenueCop: 0 };
            byKey.set(key, entry);
        }
        const count = Number(row.count);
        if (row.type === 'sign_up') entry.signUps += count;
        else if (row.type === 'first_export') entry.firstExports += count;
        else if (row.type === 'checkout') entry.checkouts += count;
        else if (row.type === 'purchase') {
            entry.purchases += count;
            entry.revenueCop += Math.round(Number(row.amount) / 100);
        }
    }
    return [...byKey.values()].sort((a, b) => b.revenueCop - a.revenueCop || b.signUps - a.signUps || a.source.localeCompare(b.source));
}

/** The report as a text table (for the terminal). */
export function formatFunnelReport(rows: FunnelRow[], days: number): string {
    const header = ['Fuente', 'Campaña', 'Registros', '1.ª exportación', 'Checkouts', 'Compras', 'Ingresos (COP)'];
    const money = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 0 });
    const body = rows.map(row => [row.source, row.campaign || '—', String(row.signUps), String(row.firstExports), String(row.checkouts), String(row.purchases), money.format(row.revenueCop)]);
    const totals = rows.reduce((sum, row) => ({
        signUps: sum.signUps + row.signUps, firstExports: sum.firstExports + row.firstExports, checkouts: sum.checkouts + row.checkouts,
        purchases: sum.purchases + row.purchases, revenueCop: sum.revenueCop + row.revenueCop,
    }), { signUps: 0, firstExports: 0, checkouts: 0, purchases: 0, revenueCop: 0 });
    body.push(['Total', '', String(totals.signUps), String(totals.firstExports), String(totals.checkouts), String(totals.purchases), money.format(totals.revenueCop)]);
    const widths = header.map((title, column) => Math.max(title.length, ...body.map(line => line[column].length)));
    const line = (cells: string[]) => cells.map((cell, column) => (column < 2 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]))).join('  ');
    return [`Embudo de los últimos ${days} días`, '', line(header), widths.map(width => '-'.repeat(width)).join('  '), ...body.map(line)].join('\n');
}
