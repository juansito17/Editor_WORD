/**
 * webSearchProviders.ts
 * Sistema de proveedores de búsqueda web multi-proveedor con failover automático.
 * Inspirado en OpenClaw web-search/runtime.ts y Cline WebFetchToolHandler.
 *
 * Proveedores soportados (en orden de prioridad):
 *  1. GeminiSearchProvider  — Gemini Search grounding (GEMINI_API_KEY)
 *  2. SerperProvider        — Google via Serper.dev (SERPER_API_KEY)
 *  3. BraveProvider         — Brave Search API (BRAVE_SEARCH_API_KEY)
 *  4. CrossRefProvider      — Fallback bibliográfico público (sin clave)
 */

import { chargeSearch, hasServerApiKey, isServerKey, serverApiKey } from '@/lib/billing/meter';
import { info } from './logger';

export interface WebSearchNormalizedResult {
    text: string;
    sources: { title: string; uri: string }[];
    provider: string;
}

export interface SearchProvider {
    name: string;
    /** Retorna true si la clave de API está configurada en el entorno */
    isAvailable(userApiKey?: string): boolean;
    search(query: string, userApiKey?: string): Promise<WebSearchNormalizedResult>;
}

// ── Serper Provider ───────────────────────────────────────────────────────────

const SerperProvider: SearchProvider = {
    name: 'serper',

    isAvailable(userApiKey?: string): boolean {
        return !!(userApiKey?.trim() || hasServerApiKey('SERPER_API_KEY'));
    },

    async search(query: string, userApiKey?: string): Promise<WebSearchNormalizedResult> {
        const apiKey = userApiKey?.trim() || serverApiKey('SERPER_API_KEY');
        if (!apiKey) throw new Error('SERPER_API_KEY no configurada.');

        const res = await fetch('https://google.serper.dev/search', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-API-KEY': apiKey,
            },
            body: JSON.stringify({ q: query, num: 8, gl: 'us', hl: 'es' }),
            signal: AbortSignal.timeout(10_000),
        });

        if (!res.ok) throw new Error(`Serper HTTP ${res.status}`);
        if (isServerKey(apiKey)) chargeSearch('serper');
        const data = await res.json();

        const organic: Array<{ title: string; link: string; snippet?: string }> = data.organic ?? [];
        const answerBox: string = data.answerBox?.answer ?? data.answerBox?.snippet ?? '';
        const knowledgeGraph: string = data.knowledgeGraph?.description ?? '';

        const textParts = [
            answerBox ? `Respuesta directa: ${answerBox}` : '',
            knowledgeGraph ? `Contexto: ${knowledgeGraph}` : '',
            ...organic.slice(0, 5).map(r => `${r.title}: ${r.snippet ?? ''}`),
        ].filter(Boolean);

        return {
            text: textParts.join('\n\n').slice(0, 8000),
            sources: organic.slice(0, 8).map(r => ({ title: r.title, uri: r.link })),
            provider: 'serper',
        };
    },
};

// ── Brave Provider ────────────────────────────────────────────────────────────

const BraveProvider: SearchProvider = {
    name: 'brave',

    isAvailable(userApiKey?: string): boolean {
        return !!(userApiKey?.trim() || hasServerApiKey('BRAVE_SEARCH_API_KEY'));
    },

    async search(query: string, userApiKey?: string): Promise<WebSearchNormalizedResult> {
        const apiKey = userApiKey?.trim() || serverApiKey('BRAVE_SEARCH_API_KEY');
        if (!apiKey) throw new Error('BRAVE_SEARCH_API_KEY no configurada.');

        const url = new URL('https://api.search.brave.com/res/v1/web/search');
        url.searchParams.set('q', query);
        url.searchParams.set('count', '8');
        url.searchParams.set('search_lang', 'es');

        const res = await fetch(url.toString(), {
            headers: {
                Accept: 'application/json',
                'Accept-Encoding': 'gzip',
                'X-Subscription-Token': apiKey,
            },
            signal: AbortSignal.timeout(10_000),
        });

        if (!res.ok) throw new Error(`Brave HTTP ${res.status}`);
        const data = await res.json();

        const webResults: Array<{ title: string; url: string; description?: string }> =
            data.web?.results ?? [];

        const mixedAnswer: string = data.mixed?.main?.map((m: any) => m.description ?? '').join(' ') ?? '';

        const textParts = [
            mixedAnswer ? `Contexto: ${mixedAnswer}` : '',
            ...webResults.slice(0, 5).map(r => `${r.title}: ${r.description ?? ''}`),
        ].filter(Boolean);

        return {
            text: textParts.join('\n\n').slice(0, 8000),
            sources: webResults.slice(0, 8).map(r => ({ title: r.title, uri: r.url })),
            provider: 'brave',
        };
    },
};

// ── Provider Registry & Router ────────────────────────────────────────────────

/**
 * Lista de proveedores alternativos (sin Gemini, sin CrossRef).
 * Se intentan en orden: primero Serper, luego Brave.
 * Gemini y CrossRef siguen manejándose en performWebSearch (searchService.ts).
 */
export const ALTERNATIVE_SEARCH_PROVIDERS: SearchProvider[] = [
    SerperProvider,
    BraveProvider,
];

// ── Provider Cooldown System (inspirado en OpenClaw auth-profile-cooldown) ───

/** Map de nombre de provider → timestamp hasta el cual está en cooldown */
const providerCooldowns = new Map<string, number>();

/**
 * Marca un provider en cooldown durante `durationMs` milisegundos.
 * Evita reintentos innecesarios cuando un provider falla por rate limit/quota.
 */
export function markProviderCooldown(providerName: string, durationMs = 120_000): void {
    providerCooldowns.set(providerName, Date.now() + durationMs);
    info(`[searchCooldown] Provider "${providerName}" en cooldown por ${durationMs / 1000}s`);
}

/** Retorna true si el provider está actualmente en cooldown */
export function isProviderInCooldown(providerName: string): boolean {
    const until = providerCooldowns.get(providerName) ?? 0;
    return Date.now() < until;
}

/**
 * Busca el primer proveedor alternativo disponible (con clave configurada y sin cooldown).
 * Retorna null si ninguno está disponible.
 */
export function getAvailableAlternativeProvider(userApiKey?: string): SearchProvider | null {
    return ALTERNATIVE_SEARCH_PROVIDERS.find(
        p => p.isAvailable(userApiKey) && !isProviderInCooldown(p.name)
    ) ?? null;
}

/**
 * Ejecuta una búsqueda usando el primer proveedor alternativo disponible.
 * Si el provider falla por rate limit, lo marca en cooldown automáticamente.
 * Lanza error si ningún proveedor alternativo está disponible.
 */
export async function searchWithAlternativeProvider(
    query: string,
    userApiKey?: string,
    selectedProvider?: 'serper' | 'brave',
): Promise<WebSearchNormalizedResult> {
    const provider = selectedProvider ? ALTERNATIVE_SEARCH_PROVIDERS.find(item => item.name === selectedProvider) : getAvailableAlternativeProvider(userApiKey);
    if (!provider) {
        throw new Error('No hay proveedores de búsqueda alternativos configurados (SERPER_API_KEY o BRAVE_SEARCH_API_KEY).');
    }
    try {
        return await provider.search(query, userApiKey);
    } catch (err: any) {
        const status = err?.status ?? 0;
        const msg = String(err?.message ?? '').toLowerCase();
        if (status === 429 || status === 402 || msg.includes('rate limit') || msg.includes('quota')) {
            markProviderCooldown(provider.name, 120_000);
        }
        throw err;
    }
}
