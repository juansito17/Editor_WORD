import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, lte, sql } from 'drizzle-orm';
import { getDb, type Db } from '@/lib/db/client';
import { creditGrants } from '@/lib/db/schema';

/**
 * AI credit of the commercial edition. Every AI call made with the server's API keys is priced
 * at what the provider charges (pricing.ts) and debited from the owner's grants:
 *
 * - guests: a daily grant of `GUEST_AI_DAILY_CREDITS` (default 150: a trial, kept below what a
 *   free account gets in a month, so signing in never means less AI). Sized so a visitor from an
 *   ad can Auto-Estructurar their own work once: each ~3,500-character part costs about 20-30
 *   credits with the default Gemini Flash model and the evaluator on, so 150 covers a paper of
 *   roughly 2,500 words. An estimate: calibrate it with the real debits (credit_grants.used_micros);
 * - accounts: a monthly grant of `ACCOUNT_FREE_MONTHLY_CREDITS` (default 500), plus the credit
 *   of every plan they pay for (plans.ts), valid for the plan's period.
 *
 * Calls made with the user's own API key cost the operator nothing and are not debited.
 * Amounts are kept in micro-USD; the user sees credits (1 crédito = 1000 micro-USD = 0,001 USD).
 */

export const MICROS_PER_CREDIT = 1000;
export const DEFAULT_GUEST_DAILY_CREDITS = 150;
export const DEFAULT_FREE_MONTHLY_CREDITS = 500;

export type GrantSource = 'free' | 'guest' | 'purchase' | 'subscription' | 'manual';

export interface Grant {
    id: string;
    source: GrantSource;
    planId: string | null;
    startsAt: number;
    endsAt: number;
    creditMicros: number;
    usedMicros: number;
}

export interface CreditSummary {
    /** Credit left across the active grants, in micro-USD (never negative). */
    remainingMicros: number;
    totalMicros: number;
    usedMicros: number;
    /** Active grants, the one debited first (ending soonest) first. */
    grants: Grant[];
}

function creditsFromEnv(name: string, fallback: number): number {
    const raw = process.env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function guestDailyCredits(): number {
    return creditsFromEnv('GUEST_AI_DAILY_CREDITS', DEFAULT_GUEST_DAILY_CREDITS);
}

export function freeMonthlyCredits(): number {
    return creditsFromEnv('ACCOUNT_FREE_MONTHLY_CREDITS', DEFAULT_FREE_MONTHLY_CREDITS);
}

export function creditsFromMicros(micros: number): number {
    return Math.max(0, Math.floor(micros / MICROS_PER_CREDIT));
}

/** The free period containing `now` (UTC): the day for guests, the month for accounts. */
export function freePeriod(isGuest: boolean, now: number): { source: GrantSource; key: string; startsAt: number; endsAt: number; credits: number } {
    const date = new Date(now);
    if (isGuest) {
        const startsAt = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
        return { source: 'guest', key: new Date(startsAt).toISOString().slice(0, 10), startsAt, endsAt: startsAt + 24 * 60 * 60 * 1000, credits: guestDailyCredits() };
    }
    const startsAt = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    const endsAt = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
    return { source: 'free', key: new Date(startsAt).toISOString().slice(0, 7), startsAt, endsAt, credits: freeMonthlyCredits() };
}

export interface NewGrant {
    ownerId: string;
    source: GrantSource;
    planId?: string | null;
    periodKey: string;
    startsAt: number;
    endsAt: number;
    creditMicros: number;
}

/** Adds a grant; returns false when one with the same (owner, source, periodKey) already exists. */
export async function addGrant(grant: NewGrant, db?: Pick<Db, 'insert'>, now = Date.now()): Promise<boolean> {
    const target = db ?? await getDb();
    const rows = await target.insert(creditGrants)
        .values({ id: randomUUID(), planId: null, ...grant, usedMicros: 0, createdAt: now })
        .onConflictDoNothing({ target: [creditGrants.ownerId, creditGrants.source, creditGrants.periodKey] })
        .returning({ id: creditGrants.id });
    return rows.length > 0;
}

/** Creates the owner's free grant for the current period the first time it is needed. */
export async function ensureFreeGrant(owner: { id: string; isGuest: boolean }, now = Date.now()): Promise<void> {
    const period = freePeriod(owner.isGuest, now);
    if (period.credits === 0) return;
    await addGrant({
        ownerId: owner.id,
        source: period.source,
        periodKey: period.key,
        startsAt: period.startsAt,
        endsAt: period.endsAt,
        creditMicros: period.credits * MICROS_PER_CREDIT,
    }, undefined, now);
}

export async function activeGrants(ownerId: string, now = Date.now()): Promise<Grant[]> {
    const db = await getDb();
    const rows = await db.select({
        id: creditGrants.id,
        source: creditGrants.source,
        planId: creditGrants.planId,
        startsAt: creditGrants.startsAt,
        endsAt: creditGrants.endsAt,
        creditMicros: creditGrants.creditMicros,
        usedMicros: creditGrants.usedMicros,
    }).from(creditGrants)
        .where(and(eq(creditGrants.ownerId, ownerId), lte(creditGrants.startsAt, now), gt(creditGrants.endsAt, now)))
        .orderBy(asc(creditGrants.endsAt), asc(creditGrants.createdAt));
    return rows.map(row => ({ ...row, source: row.source as GrantSource }));
}

export async function creditSummary(owner: { id: string; isGuest: boolean }, now = Date.now()): Promise<CreditSummary> {
    await ensureFreeGrant(owner, now);
    const grants = await activeGrants(owner.id, now);
    let remainingMicros = 0;
    let totalMicros = 0;
    let usedMicros = 0;
    for (const grant of grants) {
        totalMicros += grant.creditMicros;
        usedMicros += grant.usedMicros;
        remainingMicros += Math.max(0, grant.creditMicros - grant.usedMicros);
    }
    return { remainingMicros, totalMicros, usedMicros, grants };
}

/**
 * Debits `micros` from the active grants, the one ending soonest first. What no grant can cover
 * (concurrent requests can overshoot the last credit) goes on the grant ending last, so usage is
 * never lost: that grant then shows more used than it had.
 */
export async function debitCredit(ownerId: string, micros: number, now = Date.now()): Promise<void> {
    if (!(micros > 0)) return;
    const grants = await activeGrants(ownerId, now);
    if (grants.length === 0) return;
    const db = await getDb();
    let left = Math.ceil(micros);
    for (let index = 0; index < grants.length && left > 0; index++) {
        const grant = grants[index];
        const last = index === grants.length - 1;
        const amount = last ? left : Math.min(left, Math.max(0, grant.creditMicros - grant.usedMicros));
        if (amount === 0) continue;
        await db.update(creditGrants).set({ usedMicros: sql`${creditGrants.usedMicros} + ${amount}` }).where(eq(creditGrants.id, grant.id));
        left -= amount;
    }
}

/** Grants that ended more than `days` ago only matter for history; free and guest ones are dropped. */
export async function purgeExpiredFreeGrants(now = Date.now(), days = 60): Promise<void> {
    const db = await getDb();
    await db.delete(creditGrants).where(and(
        sql`${creditGrants.source} in ('free', 'guest')`,
        lte(creditGrants.endsAt, now - days * 24 * 60 * 60 * 1000),
    ));
}
