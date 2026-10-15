import { isCommercialEdition } from '@/lib/edition';
export const SEARCH_ENGINES = [
    { id: 'auto', label: 'Automático (proveedor seleccionado)' },
    { id: 'gemini-cli', label: 'Gemini CLI (OAuth)' },
    { id: 'gemini-api', label: 'Gemini API (Google Search)' },
    { id: 'zai', label: 'Z.ai' },
    { id: 'serper', label: 'Serper (Google)' },
    { id: 'brave', label: 'Brave Search' },
    { id: 'crossref', label: 'Crossref (bibliografía)' },
] as const;
export type SearchEngine = typeof SEARCH_ENGINES[number]['id'];
/** Gemini CLI searches with the server owner's OAuth session: not in the commercial edition. */
export function isSearchEngineAvailable(id: string): boolean {
    return id !== 'gemini-cli' || !isCommercialEdition();
}
export function normalizeSearchEngine(value: unknown): SearchEngine {
    // The previous Gemini option used the REST search transport.
    if (value === 'gemini') return 'gemini-api';
    return SEARCH_ENGINES.some(engine => engine.id === value) && isSearchEngineAvailable(value as string) ? value as SearchEngine : 'auto';
}
