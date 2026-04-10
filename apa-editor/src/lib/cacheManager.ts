import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { error } from './logger';

const CACHE_DIR = path.join(process.cwd(), '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'apa-cache.json');

// Ensure cache directory exists
if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
}

interface CacheData {
    [hash: string]: unknown;
}

function loadCache(): CacheData {
    if (!fs.existsSync(CACHE_FILE)) {
        return {};
    }
    try {
        const data = fs.readFileSync(CACHE_FILE, 'utf-8');
        return JSON.parse(data);
    } catch (e) {
        error("Error loading cache:", e);
        return {};
    }
}

function saveCache(cache: CacheData) {
    try {
        fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf-8');
    } catch (e) {
        error("Error saving cache:", e);
    }
}

export function generateHash(content: string, promptTag: string): string {
    return crypto.createHash('sha256').update(content + promptTag).digest('hex');
}

export function getFromCache(hash: string): unknown | null {
    const cache = loadCache();
    return cache[hash] || null;
}

export function setToCache(hash: string, data: unknown) {
    const cache = loadCache();
    cache[hash] = data;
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
