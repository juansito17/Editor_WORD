import crypto from 'crypto';
import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { getDb, type Db } from '@/lib/db/client';
import { canvasRevisions, chatMessages, sessionCheckpoints, sessions } from '@/lib/db/schema';
import { currentOwnerId } from '@/lib/auth/owner';
import { sessionSortTime, type SessionSummary, type StoredSession } from './fileSessionStore';

/**
 * Postgres store. A session is split into its header (everything but the three big arrays)
 * and one row per element of chatThread / checkpoints / canvasHistory. Each row carries a
 * hash, so an autosave only writes the elements that actually changed.
 */

const COLLECTIONS = [
    { key: 'chatThread', table: chatMessages },
    { key: 'checkpoints', table: sessionCheckpoints },
    { key: 'canvasHistory', table: canvasRevisions },
] as const;
type CollectionKey = typeof COLLECTIONS[number]['key'];
type CollectionTable = typeof COLLECTIONS[number]['table'];
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const SESSION_COLLECTION_KEYS: readonly string[] = COLLECTIONS.map(c => c.key);

/** Elements of one array that changed since the client's base revision; rows past `length` are dropped. */
export interface CollectionDelta {
    length: number;
    items: Array<[position: number, item: unknown]>;
}

export interface SessionDelta {
    baseRevision: number;
    collections: Partial<Record<CollectionKey, CollectionDelta>>;
}

/** The client computed its delta against a state the server no longer has. */
export class SessionRevisionMismatchError extends Error {}

/**
 * The session id belongs to another owner. Ids are chosen by the client, so a write must not
 * take over a row it did not create; the route answers as if the session did not exist.
 */
export class SessionOwnedByAnotherUserError extends Error {}

/** Rows per INSERT statement and per page when streaming a session back. */
const WRITE_BATCH_BYTES = 16 * 1024 * 1024;
const READ_PAGE_ROWS = 25;

function hashJson(json: string): string {
    return crypto.createHash('sha1').update(json).digest('hex');
}

function optional<T>(value: T | null): T | undefined {
    return value ?? undefined;
}

function splitSession(session: StoredSession) {
    const header: Record<string, unknown> = {};
    const collections: Partial<Record<CollectionKey, unknown[]>> = {};
    for (const [key, value] of Object.entries(session)) {
        if (COLLECTIONS.some(c => c.key === key)) {
            if (Array.isArray(value)) collections[key as CollectionKey] = value;
        } else if (value !== undefined) {
            header[key] = value;
        }
    }
    return { header, collections };
}

function num(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function rowSummary(header: Record<string, unknown>, messageCount: number) {
    const summary: SessionSummary = {
        id: String(header.id),
        title: typeof header.title === 'string' ? header.title : undefined,
        docTitle: typeof header.docTitle === 'string' ? header.docTitle : undefined,
        createdAt: num(header.createdAt),
        updatedAt: num(header.updatedAt),
        lastMessageAt: num(header.lastMessageAt),
        favorite: typeof header.favorite === 'boolean' ? header.favorite : undefined,
        isRenamed: typeof header.isRenamed === 'boolean' ? header.isRenamed : undefined,
        folderId: typeof header.folderId === 'string' ? header.folderId : undefined,
        messageCount,
        totalCost: num(header.totalCost),
    };
    return {
        title: summary.title ?? null,
        docTitle: summary.docTitle ?? null,
        createdAt: summary.createdAt ?? null,
        updatedAt: summary.updatedAt ?? null,
        lastMessageAt: summary.lastMessageAt ?? null,
        sortTime: Math.trunc(sessionSortTime(summary)),
        favorite: summary.favorite ?? null,
        isRenamed: summary.isRenamed ?? null,
        folderId: summary.folderId ?? null,
        totalCost: summary.totalCost ?? null,
        messageCount,
    };
}

/**
 * Writes the given elements of one array (skipping those whose hash did not change) and trims
 * the rows past `length`. A full save passes every element; a delta only the changed ones.
 */
async function syncCollection(tx: Tx, table: CollectionTable, sessionId: string, length: number, entries: Iterable<[number, unknown]>) {
    const existing = await tx
        .select({ position: table.position, dataHash: table.dataHash })
        .from(table)
        .where(eq(table.sessionId, sessionId));
    const existingHash = new Map(existing.map(row => [row.position, row.dataHash]));

    let batch: Array<typeof table.$inferInsert> = [];
    let batchBytes = 0;
    const flush = async () => {
        if (batch.length === 0) return;
        await tx.insert(table).values(batch).onConflictDoUpdate({
            target: [table.sessionId, table.position],
            set: { dataHash: sql`excluded.data_hash`, data: sql`excluded.data` },
        });
        batch = [];
        batchBytes = 0;
    };

    const written = new Set<number>();
    for (const [position, item] of entries) {
        if (!Number.isInteger(position) || position < 0 || position >= length) {
            throw new RangeError(`invalid position ${position} for ${length} elements`);
        }
        written.add(position);
        const json = JSON.stringify(item ?? null);
        const dataHash = hashJson(json);
        if (existingHash.get(position) === dataHash) continue;
        batch.push({ sessionId, position, dataHash, data: item ?? null });
        batchBytes += json.length;
        if (batchBytes >= WRITE_BATCH_BYTES) await flush();
    }
    await flush();

    if (existing.some(row => row.position >= length)) {
        await tx.delete(table).where(and(eq(table.sessionId, sessionId), gte(table.position, length)));
    }
    // Every position below `length` must exist now; otherwise the delta assumed rows we lack.
    for (let position = 0; position < length; position++) {
        if (!written.has(position) && !existingHash.has(position)) {
            throw new SessionRevisionMismatchError(`element ${position} of ${sessionId} is missing`);
        }
    }
}

function* allEntries(items: unknown[]): Generator<[number, unknown]> {
    for (let position = 0; position < items.length; position++) yield [position, items[position]];
}

/** Returns the session's new revision. */
async function writeSession(session: StoredSession, merge: boolean, delta?: SessionDelta): Promise<number> {
    const ownerId = currentOwnerId();
    const database = await getDb();
    return database.transaction(async tx => {
        const [current] = await tx
            .select({ ownerId: sessions.ownerId, header: sessions.header, collections: sessions.collections, messageCount: sessions.messageCount, headerHash: sessions.headerHash, revision: sessions.revision })
            .from(sessions)
            .where(eq(sessions.id, session.id))
            .for('update');
        if (current && current.ownerId !== ownerId) throw new SessionOwnedByAnotherUserError(`session ${session.id} belongs to another owner`);
        if (delta && current?.revision !== delta.baseRevision) {
            throw new SessionRevisionMismatchError(`session ${session.id} is at revision ${current?.revision ?? 'none'}, not ${delta.baseRevision}`);
        }

        const incoming = splitSession(session);
        const lengths: Partial<Record<CollectionKey, number>> = {};
        for (const [key, items] of Object.entries(incoming.collections)) lengths[key as CollectionKey] = items.length;
        for (const [key, change] of Object.entries(delta?.collections ?? {})) lengths[key as CollectionKey] = change.length;

        const header = merge && current
            ? { ...(current.header as Record<string, unknown>), ...incoming.header }
            : incoming.header;
        const present = new Set<string>(merge && current ? current.collections : []);
        for (const key of Object.keys(lengths)) present.add(key);

        const messageCount = lengths.chatThread ?? (merge && current ? current.messageCount : 0);
        const revision = (current?.revision ?? 0) + 1;
        const headerHash = hashJson(JSON.stringify(header));
        const row = {
            ...rowSummary(header, messageCount),
            headerHash,
            revision,
            collections: COLLECTIONS.map(c => c.key).filter(key => present.has(key)),
        };

        if (!current) {
            await tx.insert(sessions).values({ id: session.id, ownerId, header, ...row });
        } else if (current.headerHash === headerHash) {
            await tx.update(sessions).set(row).where(eq(sessions.id, session.id));
        } else {
            await tx.update(sessions).set({ ...row, header }).where(eq(sessions.id, session.id));
        }

        for (const { key, table } of COLLECTIONS) {
            const items = incoming.collections[key];
            const change = delta?.collections[key];
            if (items) await syncCollection(tx, table, session.id, items.length, allEntries(items));
            else if (change) await syncCollection(tx, table, session.id, change.length, change.items);
            else if (!merge && current) await tx.delete(table).where(eq(table.sessionId, session.id));
        }
        return revision;
    });
}

/** Rebuilds the session JSON text straight from the stored `json` text, page by page. */
function streamSession(db: Db, headerText: string, collections: string[], sessionId: string): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const pending = COLLECTIONS.filter(c => collections.includes(c.key));
    const trimmedHeader = headerText.trimEnd();
    const headerBody = trimmedHeader.slice(0, -1).trimEnd(); // without the closing brace
    let needsComma = !/^\{\s*$/.test(headerBody);
    let collectionIndex = 0;
    let position = 0;
    let openedArray = false;
    let wroteHeader = false;

    return new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                if (!wroteHeader) {
                    wroteHeader = true;
                    controller.enqueue(encoder.encode(headerBody));
                    return;
                }
                const current = pending[collectionIndex];
                if (!current) {
                    controller.enqueue(encoder.encode('}'));
                    controller.close();
                    return;
                }
                if (!openedArray) {
                    openedArray = true;
                    controller.enqueue(encoder.encode(`${needsComma ? ',' : ''}${JSON.stringify(current.key)}:[`));
                    needsComma = true;
                    return;
                }
                const rows = await db
                    .select({ position: current.table.position, data: sql<string>`${current.table.data}::text` })
                    .from(current.table)
                    .where(and(eq(current.table.sessionId, sessionId), gte(current.table.position, position), lt(current.table.position, position + READ_PAGE_ROWS)))
                    .orderBy(asc(current.table.position));
                if (rows.length === 0) {
                    controller.enqueue(encoder.encode(']'));
                    collectionIndex++;
                    position = 0;
                    openedArray = false;
                    return;
                }
                const chunk = rows.map(r => r.data).join(',');
                controller.enqueue(encoder.encode(`${position > 0 ? ',' : ''}${chunk}`));
                position += READ_PAGE_ROWS;
            } catch (error) {
                controller.error(error);
            }
        },
    });
}

export const pgSessionStore = {
    async list(): Promise<SessionSummary[]> {
        const db = await getDb();
        const rows = await db.select({
            id: sessions.id,
            title: sessions.title,
            docTitle: sessions.docTitle,
            createdAt: sessions.createdAt,
            updatedAt: sessions.updatedAt,
            lastMessageAt: sessions.lastMessageAt,
            favorite: sessions.favorite,
            isRenamed: sessions.isRenamed,
            folderId: sessions.folderId,
            messageCount: sessions.messageCount,
            totalCost: sessions.totalCost,
        }).from(sessions).where(eq(sessions.ownerId, currentOwnerId())).orderBy(desc(sessions.sortTime));
        return rows.map(row => ({
            id: row.id,
            title: optional(row.title),
            docTitle: optional(row.docTitle),
            createdAt: optional(row.createdAt),
            updatedAt: optional(row.updatedAt),
            lastMessageAt: optional(row.lastMessageAt),
            favorite: optional(row.favorite),
            isRenamed: optional(row.isRenamed),
            folderId: optional(row.folderId),
            messageCount: row.messageCount,
            totalCost: optional(row.totalCost),
        }));
    },

    async read(id: string): Promise<{ body: ReadableStream; size?: number; revision?: number } | null> {
        const ownerId = currentOwnerId();
        const db = await getDb();
        const [row] = await db
            .select({ header: sql<string>`${sessions.header}::text`, collections: sessions.collections, revision: sessions.revision })
            .from(sessions)
            .where(and(eq(sessions.id, id), eq(sessions.ownerId, ownerId)));
        if (!row) return null;
        // The stream reads the collection rows later, outside the request scope: the owner was checked here.
        return { body: streamSession(db, row.header, row.collections, id), revision: row.revision };
    },

    async putMany(list: StoredSession[]): Promise<void> {
        for (const session of list) await writeSession(session, false);
    },

    /** Merges top-level fields into the stored session; returns its new revision. */
    async patch(session: StoredSession): Promise<number> {
        return writeSession(session, true);
    },

    /**
     * Applies only what changed since `delta.baseRevision`: the top-level fields in `header`
     * and the listed array elements. Throws SessionRevisionMismatchError when the base is stale.
     */
    async patchDelta(header: StoredSession, delta: SessionDelta): Promise<number> {
        return writeSession(header, true, delta);
    },

    async remove(id: string): Promise<void> {
        const ownerId = currentOwnerId();
        const db = await getDb();
        await db.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.ownerId, ownerId)));
    },
};
