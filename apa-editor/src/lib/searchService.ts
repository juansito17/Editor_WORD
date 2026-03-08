import { generateHash, getFromCache, setToCache } from './cacheManager';
import {
    fetchUrlText,
    isGeminiQuotaExceededError,
    publicReferenceSearch,
    webSearch,
    type WebSearchModelId,
} from '@/lib/referenceTools';

const WEB_SEARCH_RE = /\b(busca|buscar|encuentra|encontrar|localiza|localizar|googlea|investiga|investigar|consulta en internet|referencia de|autor de|artículo de|paper de|doi de|libro de|publicación de|fuente sobre|información sobre|qué dice|quién escribió|año de publicación|cuándo se publicó|datos (de|del|sobre|actualizados)|cifras (de|del|sobre)|estadísticas|estadística|fuente(s)? primaria|dato(s)? actualizado|reciente(s)?|último(s)? informe|último(s)? reporte|noticias (de|sobre)|según (el|la|los|las)|informe (de|del|sobre)|reporte (de|del|sobre)|índice (de|del)|porcentaje (de|del)|tasa (de|del)|crecimiento (de|del)|mercado (de|del)|sector (de|del)|fuente(s)? real(es)?|referencia(s)? real(es)?|fuente(s)? de verdad|referencia(s)? de verdad|fuente(s)? verdadera(s)?|fuente(s)? válida(s)?|fuente(s)? verificada(s)?|fuente(s)? existente(s)?|fuente(s)? bibliográfica(s)?|referencia(s)? bibliográfica(s)?)\b|\b(agrega(r)?|añade|añadir|incluye|incluir|inserta(r)?|pon(er)?|coloca(r)?|añade|suma)\b.{0,60}\b(fuentes?|referencias?)\b/i;
const ADD_REFS_RE = /\b(agrega(r)?|añade|añadir|incluye|incluir|inserta(r)?|pon(er)?|coloca(r)?|suma|dame|sugiere|genera|crea|necesito)\b.{0,60}\b(fuentes?|referencias?)\b|\b(fuentes?|referencias?)\b.{0,40}\b(real(es)?|de verdad|verdadera(s)?|válida(s)?|verificada(s)?|existente(s)?|bibliográfica(s)?|académica(s)?)\b/i;

export type SourceExcerpt = {
    title: string;
    uri: string;
    excerpt: string;
};

type SourceExcerptCacheEntry = SourceExcerpt & {
    cachedAt: number;
};

export type SearchContextResult = Awaited<ReturnType<typeof webSearch>> & {
    sourceExcerpts?: SourceExcerpt[];
};

const SOURCE_EXCERPT_CACHE_TAG = 'web-source-excerpt-v1';
const SOURCE_EXCERPT_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const sourceExcerptMemoryCache = new Map<string, SourceExcerptCacheEntry>();

function needsWebSearch(message: string): boolean {
    return WEB_SEARCH_RE.test(message);
}

function isAddingReferences(message: string): boolean {
    return ADD_REFS_RE.test(message);
}

function normalizeTextForMatching(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function dedupeSearchQueries(queries: string[]): string[] {
    const seen = new Set<string>();
    const deduped: string[] = [];

    for (const query of queries) {
        const trimmed = query.trim().slice(0, 300);
        if (!trimmed) continue;
        const key = normalizeTextForMatching(trimmed);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        deduped.push(trimmed);
    }

    return deduped.slice(0, 3);
}

export function buildSearchQueries(message: string, blocks: any[]): string[] {
    const trimmedMessage = message.trim();
    const queries = [trimmedMessage];

    if (Array.isArray(blocks) && blocks.length > 0) {
        const titleBlock = blocks.find((b: any) => ['Heading1', 'Title'].includes(b.type));
        const title = titleBlock?.text?.trim() ?? '';
        const firstParagraph = blocks.find((b: any) => b.type === 'Paragraph')?.text?.trim() ?? '';
        const docContext = `${title} ${firstParagraph}`.slice(0, 220).trim();

        if (isAddingReferences(trimmedMessage) && docContext) {
            queries.push(`referencias bibliográficas académicas ${docContext}`);
            if (title) {
                queries.push(`fuentes académicas ${title}`);
            }
        } else if (needsWebSearch(trimmedMessage) && title) {
            queries.push(`${trimmedMessage.slice(0, 180)} ${title}`.trim());
        }
    }

    return dedupeSearchQueries(queries);
}

function mergeWebSearchResults(entries: Array<{ query: string; result: Awaited<ReturnType<typeof webSearch>> }>): Awaited<ReturnType<typeof webSearch>> {
    const textSections = entries
        .filter(entry => entry.result.text.trim())
        .map(entry => entries.length > 1
            ? `CONSULTA: ${entry.query}\n${entry.result.text.trim()}`
            : entry.result.text.trim());

    const sourcesMap = new Map<string, { title: string; uri: string }>();
    for (const entry of entries) {
        for (const source of entry.result.sources) {
            const uri = source.uri?.trim();
            if (!uri) continue;
            if (!sourcesMap.has(uri)) {
                sourcesMap.set(uri, { title: source.title, uri });
            }
        }
    }

    return {
        text: textSections.join('\n\n').slice(0, 12000),
        sources: [...sourcesMap.values()].slice(0, 8),
    };
}

function shouldUsePersistentExcerptCache(): boolean {
    return process.env.VITEST !== 'true';
}

function buildSourceExcerptCacheKey(uri: string): string {
    return generateHash(uri.trim().toLowerCase(), SOURCE_EXCERPT_CACHE_TAG);
}

function isFreshExcerptCacheEntry(entry: SourceExcerptCacheEntry | null | undefined): entry is SourceExcerptCacheEntry {
    if (!entry) return false;
    return Number.isFinite(entry.cachedAt) && (Date.now() - entry.cachedAt) < SOURCE_EXCERPT_CACHE_TTL_MS;
}

function getCachedSourceExcerpt(uri: string): SourceExcerpt | null {
    const cacheKey = buildSourceExcerptCacheKey(uri);
    const memoryEntry = sourceExcerptMemoryCache.get(cacheKey);
    if (isFreshExcerptCacheEntry(memoryEntry)) {
        return {
            title: memoryEntry.title,
            uri: memoryEntry.uri,
            excerpt: memoryEntry.excerpt,
        };
    }

    if (!shouldUsePersistentExcerptCache()) {
        return null;
    }

    const diskEntry = getFromCache(cacheKey) as SourceExcerptCacheEntry | null;
    if (!isFreshExcerptCacheEntry(diskEntry)) {
        return null;
    }

    sourceExcerptMemoryCache.set(cacheKey, diskEntry);
    return {
        title: diskEntry.title,
        uri: diskEntry.uri,
        excerpt: diskEntry.excerpt,
    };
}

function setCachedSourceExcerpt(entry: SourceExcerpt): void {
    const cacheKey = buildSourceExcerptCacheKey(entry.uri);
    const cachedEntry: SourceExcerptCacheEntry = {
        ...entry,
        cachedAt: Date.now(),
    };

    sourceExcerptMemoryCache.set(cacheKey, cachedEntry);
    if (shouldUsePersistentExcerptCache()) {
        setToCache(cacheKey, cachedEntry);
    }
}

function summarizeFetchedSourceText(text: string): string {
    return text
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 900);
}

async function enrichWebSearchResult(result: Awaited<ReturnType<typeof webSearch>>): Promise<SearchContextResult> {
    const sourceCandidates = result.sources
        .filter(source => /^https?:\/\//i.test(source.uri ?? ''))
        .slice(0, 2);

    if (sourceCandidates.length === 0) {
        return result;
    }

    const settled = await Promise.allSettled(sourceCandidates.map(async source => {
        const cached = getCachedSourceExcerpt(source.uri);
        if (cached) {
            return cached;
        }

        const fetched = await fetchUrlText(source.uri);
        const excerpt = summarizeFetchedSourceText(fetched.text);
        if (!excerpt) return null;

        const entry = {
            title: fetched.title || source.title,
            uri: source.uri,
            excerpt,
        } satisfies SourceExcerpt;

        setCachedSourceExcerpt(entry);
        return entry;
    }));

    const sourceExcerpts = settled
        .filter((entry): entry is PromiseFulfilledResult<SourceExcerpt | null> => entry.status === 'fulfilled')
        .map(entry => entry.value)
        .filter((entry): entry is SourceExcerpt => Boolean(entry));

    if (sourceExcerpts.length === 0) {
        return result;
    }

    return {
        ...result,
        sourceExcerpts,
    };
}

export async function performWebSearch(queryOrQueries: string | string[], apiKey?: string, preferredModel?: WebSearchModelId): Promise<{ result: SearchContextResult; mode: 'google' | 'public' }> {
    const queries = dedupeSearchQueries(Array.isArray(queryOrQueries) ? queryOrQueries : [queryOrQueries]);
    if (queries.length === 0) {
        throw new Error('La consulta de búsqueda no puede estar vacía.');
    }

    const mode = apiKey?.trim() ? 'google' : 'public';
    console.info(`performWebSearch: mode=${mode} queries=${queries.length}`);
    const executeSearch = (query: string) => mode === 'google'
        ? webSearch(query, apiKey, preferredModel)
        : publicReferenceSearch(query);

    let entries: Array<{ query: string; result: SearchContextResult }> = [];
    let finalMode: 'google' | 'public' = mode;

    try {
        entries = await Promise.all(queries.map(async query => ({
            query,
            result: await executeSearch(query),
        })));
    } catch (error) {
        if (mode === 'google' && isGeminiQuotaExceededError(error)) {
            console.warn('performWebSearch: Gemini quota exhausted; switching to public bibliographic fallback.');
            finalMode = 'public';
            entries = await Promise.all(queries.map(async query => ({
                query,
                result: await publicReferenceSearch(query),
            })));
        } else {
            throw error;
        }
    }

    return {
        result: await enrichWebSearchResult(mergeWebSearchResults(entries)),
        mode: finalMode,
    };
}

export function buildWebSearchContext(result: SearchContextResult, mode: 'google' | 'public'): string {
    const sourcesList = result.sources
        .slice(0, 8)
        .map((s, i) => `[${i + 1}] ${s.title} — ${s.uri}`)
        .join('\n');
    const excerpts = (result.sourceExcerpts ?? [])
        .map((entry, index) => [`[${index + 1}] ${entry.title}`, `URL: ${entry.uri}`, `EXTRACTO: ${entry.excerpt}`].join('\n'))
        .join('\n\n');

    const heading = mode === 'google'
        ? 'RESULTADOS DE BÚSQUEDA WEB (información real verificada por Google Search):'
        : 'RESULTADOS DE BÚSQUEDA BIBLIOGRÁFICA PÚBLICA (información real verificada en Crossref):';
    const sourcesHeading = mode === 'google'
        ? 'FUENTES REALES (URLs exactas obtenidas de la búsqueda — ÚSALAS TAL CUAL en las referencias, sin inventar ni modificar ninguna URL):'
        : 'FUENTES REALES (DOI o URLs públicas obtenidas de la búsqueda bibliográfica — ÚSALAS TAL CUAL en las referencias, sin inventar ni modificar ninguna URL):';

    return [
        heading,
        'INSTRUCCIONES DE USO DE ESTE CONTEXTO:',
        '- La información de abajo proviene de una búsqueda real para esta consulta y debe priorizarse en la respuesta.',
        '- Si hay datos sustantivos en este contexto, NO digas que no tienes información actualizada y NO sustituyas la respuesta por consejos genéricos de consultar otros sitios.',
        '- No incluyas una lista de referencias o URLs salvo que el usuario la pida explícitamente.',
        '',
        result.text.slice(0, 6000),
        '',
        sourcesHeading,
        sourcesList || 'Sin URLs públicas verificadas para esta consulta.',
        excerpts ? '' : '',
        excerpts ? 'EXTRACTOS DE FUENTES CONSULTADAS (contenido real recuperado de las URLs verificadas):' : '',
        excerpts,
        '',
        'REGLA CRÍTICA: Si el usuario pide referencias o fuentes, SOLO usa las URLs que aparecen en la lista de FUENTES REALES de arriba. NUNCA generes URLs que no estén en esa lista. Si una fuente no tiene URL verificada en la lista, omite la URL en la referencia.',
    ].filter(Boolean).join('\n');
}