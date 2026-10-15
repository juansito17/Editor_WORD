import { sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { usageCounters } from '@/lib/db/schema';
import type { AccountUser } from './accounts';

/**
 * Daily AI limits of the commercial edition. One "AI request" is one call to a route that runs
 * a model (a chat turn, Auto-Estructurar, an analysis, improving a prompt).
 *
 * - Guests: GUEST_AI_DAILY_LIMIT per guest (default 10; 0 = guests cannot use AI), and three
 *   times that per IP address, so clearing cookies does not reset the allowance.
 * - Accounts: ACCOUNT_AI_DAILY_LIMIT when set; no limit otherwise (paid plans come later).
 */

export const DEFAULT_GUEST_AI_DAILY_LIMIT = 10;

function limitFromEnv(name: string, fallback: number | null): number | null {
    const raw = process.env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function guestAiDailyLimit(): number {
    return limitFromEnv('GUEST_AI_DAILY_LIMIT', DEFAULT_GUEST_AI_DAILY_LIMIT) ?? DEFAULT_GUEST_AI_DAILY_LIMIT;
}

export function accountAiDailyLimit(): number | null {
    return limitFromEnv('ACCOUNT_AI_DAILY_LIMIT', null);
}

function utcDay(now: number): string {
    return new Date(now).toISOString().slice(0, 10);
}

/** Adds one to the counter and returns the new value. */
async function increment(subject: string, metric: string, now: number): Promise<number> {
    const db = await getDb();
    const [row] = await db.insert(usageCounters)
        .values({ subject, metric, day: utcDay(now), count: 1 })
        .onConflictDoUpdate({ target: [usageCounters.subject, usageCounters.metric, usageCounters.day], set: { count: sql`${usageCounters.count} + 1` } })
        .returning({ count: usageCounters.count });
    return row.count;
}

export interface QuotaDecision {
    allowed: boolean;
    /** Requests left today after this one, when there is a limit. */
    remaining?: number;
    message?: string;
}

export async function consumeAiRequest(user: AccountUser, ip: string, now = Date.now()): Promise<QuotaDecision> {
    if (user.isGuest) {
        const limit = guestAiDailyLimit();
        if (limit === 0) return { allowed: false, message: 'Inicia sesión para usar el asistente de IA.' };
        const used = await increment(`owner:${user.id}`, 'ai', now);
        const usedByIp = ip === 'unknown' ? 0 : await increment(`ip:${ip}`, 'ai', now);
        if (used > limit || usedByIp > limit * 3) {
            return { allowed: false, message: `Usaste las ${limit} consultas de IA gratuitas de hoy. Inicia sesión para seguir.` };
        }
        return { allowed: true, remaining: limit - used };
    }
    // Counted even without a limit, so setting one later takes today's use into account.
    const used = await increment(`owner:${user.id}`, 'ai', now);
    const limit = accountAiDailyLimit();
    if (limit === null) return { allowed: true };
    if (used > limit) return { allowed: false, message: `Alcanzaste el límite de ${limit} consultas de IA de hoy.` };
    return { allowed: true, remaining: limit - used };
}

/** Today's AI requests left, without spending one (for the UI); null when unlimited. */
export async function remainingAiRequests(user: AccountUser, now = Date.now()): Promise<number | null> {
    const limit = user.isGuest ? guestAiDailyLimit() : accountAiDailyLimit();
    if (limit === null) return null;
    const db = await getDb();
    const rows = await db.select({ count: usageCounters.count }).from(usageCounters)
        .where(sql`${usageCounters.subject} = ${`owner:${user.id}`} and ${usageCounters.metric} = 'ai' and ${usageCounters.day} = ${utcDay(now)}`);
    return Math.max(0, limit - (rows[0]?.count ?? 0));
}
