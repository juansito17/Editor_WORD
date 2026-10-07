import path from 'node:path';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { schema } from './schema';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

type DbState = {
    db?: Db;
    ready?: Promise<Db>;
    close?: () => Promise<void>;
};

// Next.js reloads modules on every edit in dev: one pool per process lives on globalThis.
const state: DbState = ((globalThis as any).__apaDb ??= {});

export const MIGRATIONS_DIR = path.join(process.cwd(), 'drizzle');

/**
 * `STORAGE_BACKEND=file` keeps the JSON files under data/ (rollback path and unit tests).
 * Without an explicit choice, Postgres is used as soon as DATABASE_URL is configured.
 */
export function isPostgresEnabled(): boolean {
    const backend = process.env.STORAGE_BACKEND?.trim().toLowerCase();
    if (backend === 'file') return false;
    if (backend === 'postgres') return true;
    return Boolean(process.env.DATABASE_URL) || Boolean(state.db);
}

async function connect(): Promise<Db> {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL no está configurada (STORAGE_BACKEND=postgres).');
    const [{ default: postgres }, { drizzle }, { migrate }] = await Promise.all([
        import('postgres'),
        import('drizzle-orm/postgres-js'),
        import('drizzle-orm/postgres-js/migrator'),
    ]);
    const client = postgres(url, { max: 10, onnotice: () => {} });
    const db = drizzle(client, { schema });
    // Apply pending migrations once per process so `npm run dev` works right after `db:up`.
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    state.db = db as unknown as Db;
    state.close = () => client.end();
    return state.db;
}

export async function getDb(): Promise<Db> {
    if (state.db) return state.db;
    state.ready ??= connect().catch(error => {
        state.ready = undefined;
        throw error;
    });
    return state.ready;
}

/** Tests inject an in-process PGlite database. */
export function setDbForTest(db: Db | null) {
    state.db = db ?? undefined;
    state.ready = undefined;
    state.close = undefined;
}

export async function closeDb() {
    await state.close?.();
    state.db = undefined;
    state.ready = undefined;
    state.close = undefined;
}
