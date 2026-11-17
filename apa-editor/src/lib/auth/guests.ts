import { randomUUID } from 'node:crypto';
import { and, eq, inArray, lt, max, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { chatJobs, documentVersions, mediaAttachments, mediaJobs, sessionFolders, sessions, usageCounters, users } from '@/lib/db/schema';
import { warn } from '@/lib/logger';
import { reassignChatJobs } from '@/lib/chat-edit/chatJobs';
import { hashToken, type AccountUser } from './accounts';
import { purgeExpiredFreeGrants } from '@/lib/billing/credits';
import { adoptGuestConversions } from '@/lib/marketing/conversions';
import { clearCookie, guestCookieName, isGuestToken, readCookie } from './cookies';

/**
 * Guests: people trying the commercial edition without signing in. The proxy gives each
 * browser a random token cookie; the guest row is created on its first API call, keyed by the
 * token's hash, so parallel first calls converge on the same guest. A guest owns its data like
 * an account does; signing in moves that data to the account.
 */

const ACTIVITY_REFRESH_MS = 60 * 60 * 1000;
const PURGE_INTERVAL_MS = 60 * 60 * 1000;
/** New guests per IP and hour: clearing cookies in a loop must not fill the database. */
const NEW_GUESTS_PER_IP_PER_HOUR = 30;

type GuestState = { lastPurge: number; created: Map<string, number[]> };
const state: GuestState = ((globalThis as any).__apaGuests ??= { lastPurge: 0, created: new Map<string, number[]>() });

export class GuestLimitError extends Error {
    constructor() {
        super('Demasiadas sesiones de invitado nuevas desde esta conexión. Inicia sesión o inténtalo más tarde.');
    }
}

export function guestRetentionMs(): number {
    const days = Number(process.env.GUEST_RETENTION_DAYS);
    return (Number.isFinite(days) && days > 0 ? days : 30) * 24 * 60 * 60 * 1000;
}

function guestSubject(token: string): string {
    return `guest:${hashToken(token)}`;
}

const guestColumns = { id: users.id, email: users.email, name: users.name, picture: users.picture, isGuest: users.isGuest, lastLoginAt: users.lastLoginAt };

function allowNewGuest(ip: string, now: number): boolean {
    const recent = (state.created.get(ip) ?? []).filter(time => now - time < 60 * 60 * 1000);
    if (recent.length >= NEW_GUESTS_PER_IP_PER_HOUR) {
        state.created.set(ip, recent);
        return false;
    }
    recent.push(now);
    state.created.set(ip, recent);
    if (state.created.size > 10_000) state.created.clear();
    return true;
}

/** The guest of this token, created on first use. */
export async function resolveGuest(token: string, ip: string, now = Date.now()): Promise<AccountUser> {
    const db = await getDb();
    const subject = guestSubject(token);
    let [row] = await db.select(guestColumns).from(users).where(eq(users.googleSub, subject));
    if (!row) {
        if (!allowNewGuest(ip, now)) throw new GuestLimitError();
        await db.insert(users)
            .values({ id: randomUUID(), googleSub: subject, isGuest: true, email: '', createdAt: now, lastLoginAt: now })
            .onConflictDoNothing({ target: users.googleSub });
        [row] = await db.select(guestColumns).from(users).where(eq(users.googleSub, subject));
        void purgeStaleGuests(now).catch(error => warn(`[guests] purge failed: ${String(error)}`));
    } else if (now - row.lastLoginAt > ACTIVITY_REFRESH_MS) {
        await db.update(users).set({ lastLoginAt: now }).where(eq(users.id, row.id));
    }
    // A token that now names an account would be a bug; never hand out a non-guest this way.
    if (!row?.isGuest) throw new Error('Invalid guest token');
    return { id: row.id, email: row.email, name: row.name, picture: row.picture, isGuest: true };
}

/** Tables whose rows belong to an owner (the session's arrays follow `sessions` by cascade). */
const OWNED_TABLES = [sessions, documentVersions, mediaAttachments, mediaJobs, chatJobs] as const;

/**
 * Signing in after trying the editor: the guest's documents, versions, files and jobs become
 * the account's, and the guest is deleted. Returns the guest id, or null when there was none.
 */
export async function adoptGuestData(token: string, accountId: string): Promise<string | null> {
    const db = await getDb();
    const [guest] = await db.select({ id: users.id, isGuest: users.isGuest }).from(users).where(eq(users.googleSub, guestSubject(token)));
    if (!guest?.isGuest || guest.id === accountId) return null;
    await db.transaction(async tx => {
        for (const table of OWNED_TABLES) {
            await tx.update(table).set({ ownerId: accountId }).where(eq(table.ownerId, guest.id));
        }
        // Folder ids are only unique per owner: append the guest's folders after the account's,
        // dropping any whose id the account already uses (its sessions keep the folderId).
        const [{ last }] = await tx.select({ last: max(sessionFolders.position) }).from(sessionFolders).where(eq(sessionFolders.ownerId, accountId));
        await tx.execute(sql`
            update ${sessionFolders} set owner_id = ${accountId}, position = position + ${(last ?? -1) + 1}
            where owner_id = ${guest.id}
              and id not in (select id from ${sessionFolders} where owner_id = ${accountId})`);
        await tx.delete(sessionFolders).where(eq(sessionFolders.ownerId, guest.id));
        await tx.delete(users).where(eq(users.id, guest.id));
    });
    return guest.id;
}

/**
 * Deletes guests idle for longer than GUEST_RETENTION_DAYS (default 30) with everything they
 * own, attachment bytes included. Runs at most hourly, triggered when a new guest arrives.
 */
export async function purgeStaleGuests(now = Date.now(), force = false): Promise<number> {
    if (!force && now - state.lastPurge < PURGE_INTERVAL_MS) return 0;
    state.lastPurge = now;
    const db = await getDb();
    // Usage counters only matter for the current day.
    await db.delete(usageCounters).where(lt(usageCounters.day, new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)));
    await purgeExpiredFreeGrants(now);
    const stale = (await db.select({ id: users.id }).from(users)
        .where(and(eq(users.isGuest, true), lt(users.lastLoginAt, now - guestRetentionMs())))
        .limit(500)).map(row => row.id);
    if (stale.length === 0) return 0;

    const media = await db.select({ id: mediaAttachments.id }).from(mediaAttachments).where(inArray(mediaAttachments.ownerId, stale));
    if (media.length) {
        const { blobStore } = await import('@/lib/media/blobStore');
        const blobs = blobStore();
        for (const { id } of media) await Promise.all([blobs.delete(`${id}.bin`), blobs.delete(`${id}.text.zip`)]);
    }
    await db.transaction(async tx => {
        for (const table of OWNED_TABLES) await tx.delete(table).where(inArray(table.ownerId, stale));
        await tx.delete(sessionFolders).where(inArray(sessionFolders.ownerId, stale));
        await tx.delete(users).where(inArray(users.id, stale));
    });
    return stale.length;
}

export function resetGuestStateForTest() {
    state.lastPurge = 0;
    state.created.clear();
}

/**
 * The login routes call this right after creating the session: moves the browser's guest data
 * (if any) to the account. Returns the Set-Cookie value that clears the guest cookie.
 */
export async function finishGuestLogin(request: Request, accountId: string): Promise<string | null> {
    const token = readCookie(request, guestCookieName());
    if (!isGuestToken(token)) return null;
    try {
        const guestId = await adoptGuestData(token, accountId);
        if (guestId) {
            reassignChatJobs(guestId, accountId);
            // The trial's conversions (its first export) now count for the account.
            await adoptGuestConversions(guestId, accountId).catch(error => warn(`[guests] conversions of ${guestId}: ${String(error)}`));
        }
    } catch (error) {
        // Signing in must not fail because of the trial data; it stays with the guest.
        warn(`[guests] could not move guest data to ${accountId}: ${String(error)}`);
        return null;
    }
    return clearCookie(guestCookieName());
}
