import { isPostgresEnabled } from '@/lib/db/client';
import { fileSessionStore } from './fileSessionStore';
import { pgSessionStore, SESSION_COLLECTION_KEYS, type CollectionDelta, type SessionDelta } from './pgSessionStore';

export { InvalidSessionIdError, SESSION_ID_RE, type SessionSummary, type StoredSession } from './fileSessionStore';
export { SessionOwnedByAnotherUserError, SessionRevisionMismatchError, type SessionDelta } from './pgSessionStore';

/** Session persistence: Postgres when configured, JSON files otherwise (see `isPostgresEnabled`). */
export function sessionStore() {
    return isPostgresEnabled() ? pgSessionStore : fileSessionStore;
}

/** Deltas need revisions, which only the Postgres store keeps. */
export function deltaSessionStore() {
    return isPostgresEnabled() ? pgSessionStore : null;
}

/** Validates the `__delta` of a PATCH body; null when it is malformed. */
export function parseSessionDelta(value: unknown): SessionDelta | null {
    if (!value || typeof value !== 'object') return null;
    const { baseRevision, collections } = value as { baseRevision?: unknown; collections?: unknown };
    if (!Number.isInteger(baseRevision) || (baseRevision as number) < 0) return null;
    if (collections === undefined) return { baseRevision: baseRevision as number, collections: {} };
    if (!collections || typeof collections !== 'object' || Array.isArray(collections)) return null;

    const parsed: Record<string, CollectionDelta> = {};
    for (const [key, change] of Object.entries(collections)) {
        if (!SESSION_COLLECTION_KEYS.includes(key) || !change || typeof change !== 'object') return null;
        const { length, items } = change as { length?: unknown; items?: unknown };
        if (!Number.isInteger(length) || (length as number) < 0 || !Array.isArray(items)) return null;
        for (const entry of items) {
            if (!Array.isArray(entry) || entry.length !== 2) return null;
            const position = entry[0];
            if (!Number.isInteger(position) || position < 0 || position >= (length as number)) return null;
        }
        parsed[key] = { length: length as number, items: items as CollectionDelta['items'] };
    }
    return { baseRevision: baseRevision as number, collections: parsed };
}
