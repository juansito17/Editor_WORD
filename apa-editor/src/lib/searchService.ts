import { generateHash, getFromCache, setToCache } from './cacheManager';
import { warn, info } from './logger';
import {
    fetchUrlText,
    isGeminiQuotaExceededError,
    publicReferenceSearch,
    webSearch,
    type WebSearchModelId,
} from '@/lib/referenceTools';
import {
    getAvailableAlternativeProvider,
    searchWithAlternativeProvider,
    type WebSearchNormalizedResult,
} from '@/lib/webSearchProviders';
import { hasGeminiApiKey, parseGeminiAuth } from '@/lib/geminiAuth';
import { ZaiProvider } from '@/lib/llm/providers/zai';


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

export type SearchProgressEvent =
    | { type: 'query_start'; query: string; index: number; total: number }
    | { type: 'query_done'; query: string; index: number; sources: number }
    | { type: 'enriching'; url: string }
    | { type: 'provider_fallback'; from: string; to: string };

export type WebSearchBackend = 'auto' | 'gemini' | 'zai';
export type WebSearchMode = 'google' | 'public' | 'zai';

// ── Domain tier policy ────────────────────────────────────────────────────────

const ACADEMIC_DOMAINS = new Set([
    'doi.org', 'pubmed.ncbi.nlm.nih.gov', 'scholar.google.com',
    'jstor.org', 'sciencedirect.com', 'springer.com', 'wiley.com',
    'tandfonline.com', 'apa.org', 'redalyc.org', 'scielo.org',
    'dialnet.unirioja.es', 'researchgate.net', 'semanticscholar.org',
    'worldcat.org', 'ncbi.nlm.nih.gov', 'arxiv.org', 'ssrn.com',
    'eric.ed.gov', 'psycnet.apa.org', 'link.springer.com',
    'dl.acm.org', 'ieeexplore.ieee.org', 'bdigital.unal.edu.co',
    'repositorio.unal.edu.co',
]);

export function getDomainTier(url: string): 'academic' | 'general' | 'blocked' {
    try {
        const hostname = new URL(url).hostname.replace(/^www\./, '');
        if (ACADEMIC_DOMAINS.has(hostname)) return 'academic';
        if (hostname.endsWith('.edu') || hostname.endsWith('.gov') || hostname.endsWith('.edu.co')) return 'academic';
        return 'general';
    } catch { return 'blocked'; }
}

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

/**
 * Genera 1-3 queries de búsqueda sin LLM extrayendo entidades del mensaje.
 * Inspirado en OpenClaw query expansion con regex de entidades académicas.
 * Fallback garantizado cuando no hay API key de Gemini.
 */
export function buildSearchQueries(message: string, blocks: any[]): string[] {
    const queries: string[] = [message.trim()];

    const yearMatch = message.match(/\b(19|20)\d{2}\b/);
    const doiMatch = message.match(/10\.\d{4,}\/\S+/);
    // Nombre propio: una o más palabras capitalizadas (apellido de autor)
    const authorMatch = message.match(/\b([A-ZÁÉÍÓÚÑÜ][a-záéíóúñü]+(?:\s+[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü]+)*)\b/);
    const docTitle = blocks.find((b: any) => b.type === 'TitlePage' || b.type === 'Title')?.text ?? '';
    const paragraphContext = blocks
        .filter((b: any) => b.type === 'Paragraph' && typeof b.text === 'string' && b.text.trim().length > 20)
        .map((b: any) => b.text.trim())
        .join(' ')
        .slice(0, 160);
    const normalizedMessage = normalizeTextForMatching(message);

    // Si hay DOI, añadir búsqueda directa
    if (doiMatch) {
        queries.push(`DOI ${doiMatch[0]}`);
    }

    // Si hay autor + año (patrón de cita bibliográfica)
    if (authorMatch && yearMatch && !doiMatch) {
        const combined = `${authorMatch[0]} ${yearMatch[0]}${docTitle ? ' ' + docTitle.slice(0, 60) : ''}`.trim();
        if (combined !== message.trim()) {
            queries.push(combined.slice(0, 200));
        }
    }

    if (/(referenc|bibliograf|fuente)/.test(normalizedMessage) && docTitle) {
        queries.push(
            `referencias bibliográficas académicas ${docTitle}${paragraphContext ? ` ${paragraphContext}` : ''}`.slice(0, 220),
        );
        queries.push(`fuentes académicas ${docTitle}`.slice(0, 180));
    }

    return dedupeSearchQueries(queries);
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
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: parseGeminiAuth(apiKey).headers,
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
        info(`[search] excerpt cache HIT (memory): ${uri}`);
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
        info(`[search] excerpt cache MISS: ${uri}`);
        return null;
    }

    info(`[search] excerpt cache HIT (disk): ${uri}`);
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

    // Cap memory cache at 200 entries — evict oldest 50 when exceeded
    if (sourceExcerptMemoryCache.size >= 200) {
        let evicted = 0;
        for (const key of sourceExcerptMemoryCache.keys()) {
            sourceExcerptMemoryCache.delete(key);
            if (++evicted >= 50) break;
        }
    }

    sourceExcerptMemoryCache.set(cacheKey, cachedEntry);
    if (shouldUsePersistentExcerptCache()) {
        setToCache(cacheKey, cachedEntry);
    }
}

/**
 * Extrae pasajes relevantes de un texto basándose en palabras clave de la query.
 * Utilidad compartida también usada por fetch_reference_content en route.ts.
 */
export function extractRelevantPassages(text: string, query: string, maxChars = 2000): string {
    const keywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 3);
    const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter(s => s.trim().length > 30);
    const scored = sentences.map(s => {
        const sl = s.toLowerCase();
        const hits = keywords.filter(k => sl.includes(k)).length;
        return { s, hits };
    });
    const relevant = scored.filter(r => r.hits > 0).sort((a, b) => b.hits - a.hits);
    if (relevant.length === 0) {
        return text.slice(0, maxChars) + (text.length > maxChars ? '\n[...sin coincidencias directas, mostrando inicio]' : '');
    }
    let out = '';
    for (const { s } of relevant) {
        if (out.length + s.length > maxChars) break;
        out += s.trim() + '\n';
    }
    return out.trim();
}

/**
 * Extrae el fragmento más relevante de un texto para la query dada.
 * Si hay API key Gemini disponible, usa LLM para extraer 2-4 oraciones citables.
 * Fallback: scoring de palabras clave.
 */
async function extractRelevantExcerpt(text: string, query: string, apiKey?: string): Promise<string> {
    const inputText = text.slice(0, 6000);

    if (apiKey?.trim() && inputText.length > 1500) {
        try {
            const prompt = `Extrae 2-4 oraciones del siguiente texto que contengan la información más citable y académicamente relevante para la búsqueda: "${query}".

Requisitos:
- Copia las oraciones exactas del texto (no parafrasees)
- Prioriza: autores, fechas, datos estadísticos, definiciones, conclusiones
- Si no hay información relevante, devuelve las primeras 2 oraciones del texto

TEXTO:
${inputText}

Responde SOLO con las oraciones seleccionadas, sin explicaciones.`;

            const model = 'gemini-2.5-flash-lite';
            const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
            const res = await fetch(endpoint, {
                method: 'POST',
                headers: parseGeminiAuth(apiKey).headers,
                body: JSON.stringify({
                    contents: [{ role: 'user', parts: [{ text: prompt }] }],
                    generationConfig: { temperature: 0, maxOutputTokens: 300 },
                }),
                signal: AbortSignal.timeout(4_000),
            });

            if (res.ok) {
                const json = await res.json();
                const extracted: string = json.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
                if (extracted.trim().length > 50) {
                    return extracted.trim().slice(0, 900);
                }
            }
        } catch {
            // silencioso — usar fallback
        }
    }

    return extractRelevantPassages(inputText, query, 900);
}

async function enrichWebSearchResult(
    result: Awaited<ReturnType<typeof webSearch>>,
    query: string,
    apiKey?: string,
    onProgress?: (event: SearchProgressEvent) => void,
): Promise<SearchContextResult> {
    const sourceCandidates = result.sources
        .filter(source => /^https?:\/\//i.test(source.uri ?? ''))
        .filter(source => getDomainTier(source.uri) !== 'blocked')
        .slice(0, 3);

    if (sourceCandidates.length === 0) {
        return result;
    }

    const settled = await Promise.allSettled(sourceCandidates.map(async source => {
        const tier = getDomainTier(source.uri);
        // 'general' sin API key: skip enrichment (sólo text del resultado ya es suficiente)
        if (tier === 'general' && !apiKey?.trim()) return null;

        const cached = getCachedSourceExcerpt(source.uri);
        if (cached) {
            return cached;
        }

        onProgress?.({ type: 'enriching', url: source.uri });

        const fetched = await fetchUrlText(source.uri);
        if (!fetched.text?.trim()) return null;

        const inputBudget = tier === 'academic' ? 8000 : 3000;
        const excerpt = await extractRelevantExcerpt(fetched.text.slice(0, inputBudget), query, apiKey);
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

/**
 * Convierte un resultado normalizado de proveedor alternativo al formato WebSearchResult
 * que espera mergeWebSearchResults.
 */
function normalizedToSearchContextResult(normalized: WebSearchNormalizedResult): SearchContextResult {
    return {
        text: normalized.text,
        sources: normalized.sources,
    };
}

export async function performWebSearch(
    queryOrQueries: string | string[],
    apiKey?: string,
    preferredModel?: WebSearchModelId,
    onProgress?: (event: SearchProgressEvent) => void,
    backend: WebSearchBackend = 'auto',
): Promise<{ result: SearchContextResult; mode: WebSearchMode }> {
    const queries = dedupeSearchQueries(Array.isArray(queryOrQueries) ? queryOrQueries : [queryOrQueries]);
    if (queries.length === 0) {
        throw new Error('La consulta de búsqueda no puede estar vacía.');
    }

    const fallbackOrigin = backend === 'zai' ? 'zai' : 'gemini';
    const hasGeminiKey = backend !== 'zai' && hasGeminiApiKey(apiKey);
    const alternativeProvider = getAvailableAlternativeProvider();

    if (backend === 'zai') {
        info(`performWebSearch: mode=zai queries=${queries.length}`);
        try {
            const zaiProvider = new ZaiProvider(apiKey);
            const settled = await Promise.allSettled(queries.map(async (query, i) => {
                onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
                const result = await zaiProvider.webSearch(query, { count: 8 });
                onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
                return {
                    query,
                    result: {
                        text: result.text,
                        sources: result.sources,
                    } satisfies SearchContextResult,
                };
            }));

            const entries: Array<{ query: string; result: SearchContextResult }> = settled
                .filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled')
                .map(s => s.value);

            if (entries.length > 0) {
                const primaryQuery = entries[0]?.query ?? queries[0] ?? '';
                return {
                    result: await enrichWebSearchResult(mergeWebSearchResults(entries), primaryQuery, undefined, onProgress),
                    mode: 'zai',
                };
            }

            warn('performWebSearch: ZAI web search failed for all queries; falling back to public search.');
        } catch (error) {
            warn('performWebSearch: ZAI web search failed, falling back:', error);
        }
    }

    // Prioridad: Gemini → Serper/Brave → CrossRef
    if (hasGeminiKey) {
        info(`performWebSearch: mode=google queries=${queries.length}`);
        const settled = await Promise.allSettled(queries.map(async (query, i) => {
            onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
            const result = await webSearch(query, apiKey, preferredModel);
            onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
            return { query, result };
        }));

        const quotaError = settled.find(
            s => s.status === 'rejected' && isGeminiQuotaExceededError(s.reason)
        );

        if (!quotaError) {
            const entries: Array<{ query: string; result: SearchContextResult }> = settled
                .filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled')
                .map(s => s.value);

            if (entries.length > 0) {
                const primaryQuery = entries[0]?.query ?? queries[0] ?? '';
                return {
                    result: await enrichWebSearchResult(mergeWebSearchResults(entries), primaryQuery, apiKey, onProgress),
                    mode: 'google',
                };
            }
        } else {
            warn('performWebSearch: Gemini quota exhausted; trying alternative providers.');
        }
    }

    // Fallback: proveedor alternativo (Serper o Brave)
    if (alternativeProvider) {
        info(`performWebSearch: fallback provider=${alternativeProvider.name} queries=${queries.length}`);
        onProgress?.({ type: 'provider_fallback', from: fallbackOrigin, to: alternativeProvider.name });
        try {
            const altSettled = await Promise.allSettled(
                queries.map(async (query, i) => {
                    onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
                    const result = normalizedToSearchContextResult(await searchWithAlternativeProvider(query));
                    onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
                    return { query, result };
                })
            );
            const altEntries: Array<{ query: string; result: SearchContextResult }> = altSettled
                .filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled')
                .map(s => s.value);
            if (altEntries.length > 0) {
                const primaryQuery = altEntries[0]?.query ?? queries[0] ?? '';
                return {
                    result: await enrichWebSearchResult(mergeWebSearchResults(altEntries), primaryQuery, apiKey, onProgress),
                    mode: 'google',
                };
            }
        } catch (err) {
            warn(`performWebSearch: alternative provider ${alternativeProvider.name} failed:`, err);
        }
    }

    // Fallback final: CrossRef bibliográfico público
    info('performWebSearch: mode=public (CrossRef fallback)');
    onProgress?.({ type: 'provider_fallback', from: fallbackOrigin, to: 'crossref' });
    const publicSettled = await Promise.allSettled(queries.map(async (query, i) => {
        onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
        const result = await publicReferenceSearch(query);
        onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
        return { query, result };
    }));

    const publicEntries: Array<{ query: string; result: SearchContextResult }> = publicSettled
        .filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled')
        .map(s => s.value);

    if (publicEntries.length === 0) {
        const failed = publicSettled.length;
        warn(`performWebSearch: CrossRef fallback failed for all queries (${failed}). Returning empty context.`);
        return {
            result: {
                text: 'No se pudo completar la búsqueda externa en este momento. Continúa con contexto local del documento.',
                sources: [],
            },
            mode: 'public',
        };
    }

    return {
        result: await enrichWebSearchResult(mergeWebSearchResults(publicEntries), queries[0] ?? '', apiKey, onProgress),
        mode: 'public',
    };
}

export function buildWebSearchContext(result: SearchContextResult, mode: WebSearchMode): string {
    const sourcesList = result.sources
        .slice(0, 8)
        .map((s, i) => `[${i + 1}] ${s.title} — ${s.uri}`)
        .join('\n');
    const excerpts = (result.sourceExcerpts ?? [])
        .map((entry, index) => [`[${index + 1}] ${entry.title}`, `URL: ${entry.uri}`, `EXTRACTO: ${entry.excerpt}`].join('\n'))
        .join('\n\n');

    const heading = mode === 'public'
        ? 'RESULTADOS DE BÚSQUEDA BIBLIOGRÁFICA PÚBLICA (información real verificada en Crossref):'
        : mode === 'zai'
            ? 'RESULTADOS DE BÚSQUEDA WEB (información real verificada con Z.AI Web Search):'
            : 'RESULTADOS DE BÚSQUEDA WEB (información real verificada por Google Search):';
    const sourcesHeading = mode === 'public'
        ? 'FUENTES REALES (DOI o URLs públicas obtenidas de la búsqueda bibliográfica — ÚSALAS TAL CUAL en las referencias, sin inventar ni modificar ninguna URL):'
        : 'FUENTES REALES (URLs exactas obtenidas de la búsqueda — ÚSALAS TAL CUAL en las referencias, sin inventar ni modificar ninguna URL):';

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
        'FORMATO REQUERIDO: Si usas cualquier información de este contexto en tu respuesta, DEBES incluir al final una sección "**Fuentes:**" con los enlaces en formato Markdown: [Título](URL). Solo incluye URLs de la lista FUENTES REALES. No incluyas URLs que no aparezcan arriba.',
    ].filter(Boolean).join('\n');
}
