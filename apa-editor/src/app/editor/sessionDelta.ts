/**
 * Delta autosave. The client remembers what the server last confirmed for a session (its
 * revision plus the exact objects it was built from) and afterwards sends only the top-level
 * fields and array elements that are no longer the same object. React state is immutable, so
 * an unchanged message keeps its identity and is neither re-serialized nor re-uploaded.
 */

export const SESSION_COLLECTIONS = ['chatThread', 'checkpoints', 'canvasHistory'] as const;
export type SessionCollection = typeof SESSION_COLLECTIONS[number];

type SessionLike = { id: string } & Record<string, unknown>;

export interface SessionBaseline {
    revision: number;
    /** Top-level fields (other than the arrays) as the server has them. */
    header: Record<string, unknown>;
    /** The array elements, by identity, as the server has them. */
    collections: Partial<Record<SessionCollection, readonly unknown[]>>;
    /** Checkpoints are normalized with the session's format: a format change touches all of them. */
    checkpointContext: string;
}

export interface SessionDeltaPayload {
    /** Changed top-level fields (always without `id`). */
    header: Record<string, unknown>;
    collections: Partial<Record<SessionCollection, { length: number; items: Array<[number, unknown]> }>>;
}

const isCollection = (key: string): key is SessionCollection => (SESSION_COLLECTIONS as readonly string[]).includes(key);

export function checkpointContext(session: Record<string, unknown>): string {
    return JSON.stringify([session.documentFormat ?? null, session.citationStyle ?? null, session.apaPaperType ?? null]);
}

/**
 * @param raw the session built from React state (array elements keep their identity)
 * @param header the top-level fields the server holds for it
 * @param context `checkpointContext` of the normalized session the server holds
 */
export function createSessionBaseline(raw: SessionLike, header: Record<string, unknown>, context: string, revision: number): SessionBaseline {
    const headerCopy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(header)) {
        if (!isCollection(key) && value !== undefined) headerCopy[key] = value;
    }
    const collections: SessionBaseline['collections'] = {};
    for (const key of SESSION_COLLECTIONS) {
        const items = raw[key];
        if (Array.isArray(items)) collections[key] = items.slice();
    }
    return { revision, header: headerCopy, collections, checkpointContext: context };
}

/**
 * What changed since `baseline`. Identity is checked on `raw`; the values sent come from
 * `normalized` (the same session after normalization), at the same positions.
 */
export function diffSession(raw: SessionLike, normalized: SessionLike, baseline: SessionBaseline): SessionDeltaPayload {
    const header: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(normalized)) {
        if (key === 'id' || isCollection(key) || value === undefined) continue;
        if (!Object.is(value, baseline.header[key])) header[key] = value;
    }

    const collections: SessionDeltaPayload['collections'] = {};
    const contextChanged = checkpointContext(normalized) !== baseline.checkpointContext;
    for (const key of SESSION_COLLECTIONS) {
        const current = raw[key];
        if (!Array.isArray(current)) continue;
        const values = Array.isArray(normalized[key]) ? normalized[key] as unknown[] : current;
        const base = baseline.collections[key] ?? [];
        const forceAll = key === 'checkpoints' && contextChanged;
        const items: Array<[number, unknown]> = [];
        for (let position = 0; position < current.length; position++) {
            if (forceAll || !Object.is(current[position], base[position])) items.push([position, values[position]]);
        }
        if (items.length > 0 || current.length !== base.length || baseline.collections[key] === undefined) {
            collections[key] = { length: current.length, items };
        }
    }
    return { header, collections };
}

export function isEmptyDelta(delta: SessionDeltaPayload): boolean {
    return Object.keys(delta.header).length === 0 && Object.keys(delta.collections).length === 0;
}
