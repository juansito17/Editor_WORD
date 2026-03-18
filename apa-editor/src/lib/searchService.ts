import { generateHash, getFromCache, setToCache } from './cacheManager';
import {
    fetchUrlText,
    isGeminiQuotaExceededError,
    publicReferenceSearch,
    webSearch,
    type WebSearchModelId,
} from '@/lib/referenceTools';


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

export function buildSearchQueries(message: string, _blocks: any[]): string[] {
    return dedupeSearchQueries([message.trim()]);
}

/**
 * Usa un LLM para generar 2-3 queries de búsqueda inteligentes basadas en el
 * contenido real del documento y el pedido del usuario.
 * Si no hay API key o falla, devuelve el mensaje del usuario como fallback.
 */
export async function generateSearchQueries(options: {
    userMessage: string;
    blocks: any[];
    docTitle: string;
    apiKey?: string;
}): Promise<string[]> {
    const { userMessage, blocks, docTitle, apiKey } = options;

    if (!apiKey?.trim()) {
        return dedupeSearchQueries([userMessage.trim() || docTitle || 'información académica']);
    }

    // Extracto de párrafos reales (no headings estructurales)
    const paragraphs = Array.isArray(blocks)
        ? blocks
            .filter((b: any) => b.type === 'Paragraph' && typeof b.text === 'string' && b.text.trim().length > 40)
            .map((b: any) => (b.text as string).trim())
            .join(' ')
            .slice(0, 1500)
        : '';

    const docContext = [
        docTitle ? `Título: ${docTitle}` : '',
        paragraphs ? `Contenido: ${paragraphs}` : '',
    ].filter(Boolean).join('\n');

    if (!docContext) {
        return dedupeSearchQueries([userMessage.trim() || 'información académica']);
    }

    const prompt = `Eres un asistente de búsqueda académica. Genera 2-3 queries de búsqueda web específicas para encontrar la información que el usuario necesita.

${docContext}

Pedido del usuario (puede incluir contexto de conversación previa):
"${userMessage}"

Reglas — en orden de prioridad:
1. Si el pedido menciona algo ESPECÍFICO (una ley, decreto, estudio, entidad, concepto concreto mencionado en la conversación), busca ESO directamente. Ejemplo: si se menciona "Ley 1480 de 2011", busca "Ley 1480 2011 Estatuto del Consumidor Colombia texto".
2. Si el pedido es genérico ("busca información", "agrega fuentes"), usa el TEMA DEL DOCUMENTO para generar queries relevantes.
3. Varía los ángulos: norma oficial, análisis académico, fuente institucional.
4. Usa español o inglés según lo que mejor devuelva resultados.
5. Sé específico: incluye año, país o región si es relevante.

Responde ÚNICAMENTE con un JSON array de strings. Ejemplo: ["Ley 1480 2011 Estatuto Consumidor Colombia", "Decreto 1413 2023 comercio electrónico Colombia normativa"]`;

    try {
        const model = 'gemini-2.5-flash-lite';
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0, maxOutputTokens: 200 },
            }),
            signal: AbortSignal.timeout(8_000),
        });

        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const text: string = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
        const match = text.match(/\[[\s\S]*\]/);
        if (match) {
            const parsed = JSON.parse(match[0]);
            if (Array.isArray(parsed) && parsed.length > 0) {
                return dedupeSearchQueries(parsed.map(String).filter(Boolean));
            }
        }
    } catch {
        // silencioso — usar fallback
    }

    return dedupeSearchQueries([userMessage.trim() || docTitle || 'información académica']);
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

    const settled = await Promise.allSettled(queries.map(async query => ({
        query,
        result: await executeSearch(query),
    })));

    const quotaError = settled.find(
        s => s.status === 'rejected' && isGeminiQuotaExceededError(s.reason)
    );

    if (quotaError) {
        // Al menos una búsqueda agotó la cuota — fallback completo a Crossref
        console.warn('performWebSearch: Gemini quota exhausted; switching to public bibliographic fallback.');
        finalMode = 'public';
        entries = await Promise.all(queries.map(async query => ({
            query,
            result: await publicReferenceSearch(query),
        })));
    } else {
        // Conservar solo las que tuvieron éxito; descartar timeouts/errores parciales
        entries = settled
            .filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled')
            .map(s => s.value);

        if (entries.length === 0) {
            // Todas fallaron (timeouts u otros errores) — tirar el último error
            const firstRejected = settled.find(s => s.status === 'rejected') as PromiseRejectedResult | undefined;
            throw firstRejected?.reason ?? new Error('Todas las búsquedas web fallaron.');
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