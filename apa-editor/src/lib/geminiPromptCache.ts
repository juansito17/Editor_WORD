import { createHash } from 'crypto';
import { info, warn } from './logger';
import type { GeminiRestModelId } from './llm/types';

const GEMINI_PROMPT_CACHE_TTL_SECONDS = 1800;
const GEMINI_PROMPT_CACHE_GRACE_MS = 60_000;
/** Rough token estimator: Gemini tokenises at ~4 chars per token on average. */
function estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
}

type GeminiPromptCacheEntry = {
    name: string;
    expiresAt: number;
};

const geminiPromptCache = new Map<string, GeminiPromptCacheEntry>();

function hashGeminiPromptCacheKey(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

export function supportsGeminiExplicitPromptCache(model: GeminiRestModelId): boolean {
    return /^gemini-(2\.5|3)/.test(model);
}

export function getGeminiPromptCacheMinChars(model: GeminiRestModelId): number {
    // Estimated token threshold plus headroom; rejected caches fall back inline.
    return Math.ceil((model.startsWith('gemini-3') ? 4096 : 2048) * 1.1) * 4;
}

export function shouldUseGeminiPromptCache(model: GeminiRestModelId, system: string): boolean {
    const trimmed = system.trim();
    if (!supportsGeminiExplicitPromptCache(model)) return false;
    if (trimmed.length < getGeminiPromptCacheMinChars(model)) return false;
    if (estimateTokens(trimmed) < getGeminiPromptCacheMinChars(model) / 4) return false;
    return true;
}

function buildGeminiPromptCacheKey(model: GeminiRestModelId, authKey: string, system: string): string {
    return hashGeminiPromptCacheKey(`${model}\n${authKey}\n${system}`);
}

function parseGeminiPromptCacheExpiry(expireTime?: string): number {
    const parsed = expireTime ? Date.parse(expireTime) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
    return Date.now() + GEMINI_PROMPT_CACHE_TTL_SECONDS * 1000;
}

export function getGeminiPromptCacheEntry(model: GeminiRestModelId, authKey: string, system: string): GeminiPromptCacheEntry | undefined {
    const cacheKey = buildGeminiPromptCacheKey(model, authKey, system);
    const entry = geminiPromptCache.get(cacheKey);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now() + GEMINI_PROMPT_CACHE_GRACE_MS) {
        geminiPromptCache.delete(cacheKey);
        return undefined;
    }
    return entry;
}

function setGeminiPromptCacheEntry(
    model: GeminiRestModelId,
    authKey: string,
    system: string,
    entry: GeminiPromptCacheEntry,
): GeminiPromptCacheEntry {
    geminiPromptCache.set(buildGeminiPromptCacheKey(model, authKey, system), entry);
    return entry;
}

export function clearGeminiPromptCache(): void {
    geminiPromptCache.clear();
}

export async function ensureGeminiPromptCache(args: {
    model: GeminiRestModelId;
    authKey: string;
    headers: Record<string, string>;
    system: string;
    signal?: AbortSignal;
}): Promise<string | undefined> {
    const system = args.system.trim();
    if (!shouldUseGeminiPromptCache(args.model, system)) return undefined;

    const existing = getGeminiPromptCacheEntry(args.model, args.authKey, system);
    if (existing) {
        info(`[gemini-cache] HIT model=${args.model}`);
        return existing.name;
    }

    try {
        const res = await fetch('https://generativelanguage.googleapis.com/v1beta/cachedContents', {
            method: 'POST',
            headers: args.headers,
            body: JSON.stringify({
                model: `models/${args.model}`,
                displayName: `apa-editor-${args.model}-system`,
                systemInstruction: {
                    parts: [{ text: system }],
                },
                ttl: `${GEMINI_PROMPT_CACHE_TTL_SECONDS}s`,
            }),
            signal: args.signal ?? AbortSignal.timeout(30_000),
        });

        if (!res.ok) {
            const detail = await res.text().catch(() => '');
            warn(`[gemini-cache] create failed model=${args.model} status=${res.status} detail=${detail.slice(0, 180)}`);
            return undefined;
        }

        const json = await res.json().catch(() => ({}));
        const name = String(json?.name ?? '').trim();
        if (!name) return undefined;

        const entry = setGeminiPromptCacheEntry(args.model, args.authKey, system, {
            name,
            expiresAt: parseGeminiPromptCacheExpiry(json?.expireTime),
        });
        info(`[gemini-cache] STORE model=${args.model}`);
        return entry.name;
    } catch (error) {
        warn(`[gemini-cache] create threw model=${args.model}`, error);
        return undefined;
    }
}
