import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { authSessions, users } from '@/lib/db/schema';

/** Accounts and login sessions of the commercial edition (Postgres only). */

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface AccountUser {
    id: string;
    email: string;
    name: string | null;
    picture: string | null;
    /** Trying the editor without an account: no email, limited features (see `apiRoute`). */
    isGuest: boolean;
}

export interface VerifiedIdentity {
    /** Stable subject id from the identity provider (Google's `sub`, or `dev:<email>`). */
    subject: string;
    email: string;
    name?: string | null;
    picture?: string | null;
}

export function hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

/** Creates the account on first login and refreshes its profile on the next ones. */
export async function upsertUser(identity: VerifiedIdentity, now = Date.now()): Promise<AccountUser> {
    const db = await getDb();
    const profile = { email: identity.email, name: identity.name ?? null, picture: identity.picture ?? null, lastLoginAt: now };
    const [row] = await db.insert(users)
        .values({ id: randomUUID(), googleSub: identity.subject, createdAt: now, ...profile })
        .onConflictDoUpdate({ target: users.googleSub, set: profile })
        .returning({ id: users.id, email: users.email, name: users.name, picture: users.picture, isGuest: users.isGuest });
    return row;
}

/** Returns the cookie token. Only its hash is stored, so a database leak does not leak sessions. */
export async function createLoginSession(userId: string, now = Date.now()): Promise<{ token: string; expiresAt: number }> {
    const db = await getDb();
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + SESSION_TTL_MS;
    await db.insert(authSessions).values({ tokenHash: hashToken(token), userId, createdAt: now, expiresAt });
    // Housekeeping on each login keeps the table small without a scheduled job.
    await db.delete(authSessions).where(lt(authSessions.expiresAt, now));
    return { token, expiresAt };
}

export async function findSessionUser(token: string, now = Date.now()): Promise<AccountUser | null> {
    if (!token || token.length > 200) return null;
    const db = await getDb();
    const [row] = await db
        .select({ id: users.id, email: users.email, name: users.name, picture: users.picture, isGuest: users.isGuest })
        .from(authSessions)
        .innerJoin(users, eq(users.id, authSessions.userId))
        .where(and(eq(authSessions.tokenHash, hashToken(token)), gt(authSessions.expiresAt, now)));
    return row ?? null;
}

export async function deleteLoginSession(token: string): Promise<void> {
    if (!token) return;
    const db = await getDb();
    await db.delete(authSessions).where(eq(authSessions.tokenHash, hashToken(token)));
}
