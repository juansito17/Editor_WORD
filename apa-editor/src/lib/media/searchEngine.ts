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
export function normalizeSearchEngine(value: unknown): SearchEngine {
    // The previous Gemini option used the REST search transport.
    if (value === 'gemini') return 'gemini-api';
    return SEARCH_ENGINES.some(engine => engine.id === value) ? value as SearchEngine : 'auto';
}
