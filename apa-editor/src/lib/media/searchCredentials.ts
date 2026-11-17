import { serverApiKey } from '@/lib/billing/meter';
import { normalizeSearchEngine } from './searchEngine';

/**
 * Server only (it reads the server's keys through the billing meter); kept apart from
 * selectedAccess.ts, which the browser also loads.
 * Explicit engines use their search credential, never the selected chat account.
 */
export function searchRuntimeCredentials(body: Record<string, any>) {
    const automatic = body.automaticCapabilities === true;
    const ownAccess = automatic && normalizeSearchEngine(body.searchEngine) === 'auto';
    const gemini = !automatic || body.webSearchBackend === 'gemini-api';
    return {
        effectiveApiKey: gemini ? body.webSearchApiKey?.trim() || serverApiKey(ownAccess ? 'GEMINI_API_KEY' : 'GEMINI_SEARCH_API_KEY') : undefined,
        zaiSearchApiKey: body.webSearchBackend === 'zai' ? body.zaiSearchApiKey?.trim() || serverApiKey(ownAccess ? 'ZAI_API_KEY' : 'ZAI_SEARCH_API_KEY') : undefined,
    };
}
