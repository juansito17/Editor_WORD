import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { error } from './logger';

const CACHE_DIR = path.join(process.cwd(), '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'apa-cache.json');
const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias TTL
const CACHE_MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB max

// Ensure cache directory exists
if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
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

export function getFromCache(hash: string): unknown | null {
    const cache = loadCache();
    const entry = cache[hash];
    if (!entry) return null;
    return entry.v ?? null;
}

export function setToCache(hash: string, data: unknown) {
    const cache = loadCache();
    cache[hash] = { v: data, ts: Date.now() };
    saveCache(cache);
}

export function clearCache() {
    try {
        saveCache({});
    } catch (e) {
        error('Error clearing cache:', e);
        throw e;
    }
}
