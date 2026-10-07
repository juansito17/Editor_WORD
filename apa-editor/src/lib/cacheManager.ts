import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { desc, eq, lt, sql } from 'drizzle-orm';
import { error } from './logger';
import { getDb, isPostgresEnabled } from './db/client';
import { cacheEntries } from './db/schema';

const CACHE_DIR = path.join(process.cwd(), '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'apa-cache.json');
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias TTL
const CACHE_MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB max

function ensureCacheDir() {
    if (!fs.existsSync(CACHE_DIR)) {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
    }
}

type CacheEntry = { v: unknown; ts: number };
type CacheIndex = { [hash: string]: CacheEntry };

function loadCacheRaw(): CacheIndex {
    if (!fs.existsSync(CACHE_FILE)) return {};
    try {
        const data = fs.readFileSync(CACHE_FILE, 'utf-8');
        return JSON.parse(data);
    } catch (e) {
        error("Error loading cache:", e);
        return {};
    }
}

function loadCache(): CacheIndex {
    const raw = loadCacheRaw();
    const now = Date.now();
    const pruned: CacheIndex = {};
    for (const [hash, entry] of Object.entries(raw)) {
        // Migrar entradas antiguas sin timestamp
        const ts = typeof entry === 'object' && entry !== null && 'ts' in entry
            ? (entry as CacheEntry).ts
            : 0;
        if (now - ts < CACHE_MAX_AGE_MS) {
            pruned[hash] = typeof entry === 'object' && entry !== null && 'ts' in entry
                ? entry as CacheEntry
                : { v: entry, ts };
        }
    }
    return pruned;
}

function saveCache(cache: CacheIndex) {
    try {
        ensureCacheDir();
        // Evitar crecimiento sin limite: si el archivo supera CACHE_MAX_SIZE_BYTES,
        // eliminar las entradas mas antiguas hasta reducir al 50%
        const json = JSON.stringify(cache);
        if (Buffer.byteLength(json) > CACHE_MAX_SIZE_BYTES) {
            const sorted = Object.entries(cache).sort((a, b) => a[1].ts - b[1].ts);
            const keepCount = Math.floor(sorted.length / 2);
            const trimmed: CacheIndex = {};
            for (let i = sorted.length - keepCount; i < sorted.length; i++) {
                const [hash, entry] = sorted[i]!;
                trimmed[hash] = entry;
            }
            fs.writeFileSync(CACHE_FILE, JSON.stringify(trimmed), 'utf-8');
            return;
        }
        fs.writeFileSync(CACHE_FILE, json, 'utf-8');
    } catch (e) {
        error("Error saving cache:", e);
    }
}

export function generateHash(content: string, promptTag: string): string {
    return crypto.createHash('sha256').update(content + promptTag).digest('hex');
}

const pgCache = {
    async get(hash: string): Promise<unknown | null> {
        const db = await getDb();
        const [row] = await db.select({ value: cacheEntries.value, ts: cacheEntries.ts })
            .from(cacheEntries).where(eq(cacheEntries.key, hash));
        if (!row || Date.now() - row.ts >= CACHE_MAX_AGE_MS) return null;
        return row.value ?? null;
    },
    async set(hash: string, data: unknown) {
        const db = await getDb();
        const ts = Date.now();
        await db.insert(cacheEntries).values({ key: hash, value: data, ts })
            .onConflictDoUpdate({ target: cacheEntries.key, set: { value: data, ts } });
        await pgCache.prune(ts);
    },
    /** Same policy as the file: drop expired entries, and the oldest half past the size budget. */
    async prune(now: number) {
        const db = await getDb();
        await db.delete(cacheEntries).where(lt(cacheEntries.ts, now - CACHE_MAX_AGE_MS));
        const [{ bytes, count }] = await db.select({
            bytes: sql<number>`coalesce(sum(octet_length(${cacheEntries.value}::text)), 0)::bigint`,
            count: sql<number>`count(*)::int`,
        }).from(cacheEntries);
        if (Number(bytes) <= CACHE_MAX_SIZE_BYTES) return;
        const keep = db.select({ key: cacheEntries.key }).from(cacheEntries)
            .orderBy(desc(cacheEntries.ts)).limit(Math.floor(Number(count) / 2));
        await db.delete(cacheEntries).where(sql`${cacheEntries.key} not in (${keep})`);
    },
};

export async function getFromCache(hash: string): Promise<unknown | null> {
    if (isPostgresEnabled()) {
        try {
            return await pgCache.get(hash);
        } catch (e) {
            error("Error loading cache:", e);
            return null;
        }
    }
    const cache = loadCache();
    const entry = cache[hash];
    if (!entry) return null;
    return entry.v ?? null;
}

export async function setToCache(hash: string, data: unknown): Promise<void> {
    if (isPostgresEnabled()) {
        try {
            await pgCache.set(hash, data);
        } catch (e) {
            error("Error saving cache:", e);
        }
        return;
    }
    const cache = loadCache();
    cache[hash] = { v: data, ts: Date.now() };
    saveCache(cache);
}

export async function clearCache(): Promise<void> {
    try {
        if (isPostgresEnabled()) {
            const db = await getDb();
            await db.delete(cacheEntries);
            return;
        }
        saveCache({});
    } catch (e) {
        error('Error clearing cache:', e);
        throw e;
    }
}
