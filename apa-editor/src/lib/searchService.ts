import { generateHash, getFromCache, setToCache } from './cacheManager';
import { warn, info } from './logger';
import {
    fetchUrlText,
    isGeminiQuotaExceededError,
    publicReferenceSearch,
    webSearch,
    searchViaGeminiCli,
    type WebSearchModelId,
} from './referenceTools';

import {
    getAvailableAlternativeProvider,
    searchWithAlternativeProvider,
    type WebSearchNormalizedResult,
} from '@/lib/webSearchProviders';
import { parseGeminiAuth } from '@/lib/geminiAuth';
import { ZaiProvider } from '@/lib/llm/providers/zai';


export type SourceExcerpt = {
    title: string;
    uri: string;
    excerpt: string;
    metadata?: import('./referenceTools').UrlContentMetadata;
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

export type WebSearchBackend = 'auto' | 'gemini-cli' | 'gemini-api' | 'gemini' | 'zai' | 'serper' | 'brave' | 'crossref' | 'disabled';
export type WebSearchMode = 'google' | 'public' | 'zai' | 'disabled';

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
        const parsed = new URL(url);
        const hostname = parsed.hostname.replace(/^www\./, '');
        
        // --- PROTECCIÓN SSRF (Inspirada en OpenClaw) ---
        if (isPrivateHostname(hostname)) {
            warn(`[SSRF] Bloqueado acceso a host privado/local: ${hostname}`);
            return 'blocked';
        }

        if (ACADEMIC_DOMAINS.has(hostname)) return 'academic';
        if (hostname.endsWith('.edu') || hostname.endsWith('.gov') || hostname.endsWith('.edu.co')) return 'academic';
        return 'general';
    } catch {
        return 'blocked';
    }
}

/**
 * Determina si un hostname pertenece a rangos de IP privadas o es localhost.
 */
function isPrivateHostname(hostname: string): boolean {
    const lower = hostname.toLowerCase();
    if (lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '0.0.0.0') return true;
    const privateIpPattern = /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/;
    if (privateIpPattern.test(hostname)) return true;
    if (lower.endsWith('.local') || lower.endsWith('.internal')) return true;
    return false;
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

export function buildSearchQueries(message: string, blocks: any[]): string[] {
    const queries: string[] = [message.trim()];
    const yearMatch = message.match(/\b(19|20)\d{2}\b/);
    const doiMatch = message.match(/10\.\d{4,}\/\S+/);
    const authorMatch = message.match(/\b([A-ZÁÉÍÓÚÑÜ][a-záéíóúñü]+(?:\s+[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü]+)*)\b/);
    const docTitle = blocks.find((b: any) => b.type === 'TitlePage' || b.type === 'Title')?.text ?? '';
    const paragraphContext = blocks
        .filter((b: any) => b.type === 'Paragraph' && typeof b.text === 'string' && b.text.trim().length > 20)
        .map((b: any) => b.text.trim())
        .join(' ')
        .slice(0, 160);
    const normalizedMessage = normalizeTextForMatching(message);

    if (doiMatch) {
        queries.push(`DOI ${doiMatch[0]}`);
    }

    if (authorMatch && yearMatch && !doiMatch) {
        const combined = `${authorMatch[0]} ${yearMatch[0]}${docTitle ? ' ' + docTitle.slice(0, 60) : ''}`.trim();
        if (combined !== message.trim()) {
            queries.push(combined.slice(0, 200));
        }
    }

    if (/(referenc|bibliograf|fuente)/.test(normalizedMessage) && docTitle) {
        queries.push(`referencias bibliográficas académicas ${docTitle}${paragraphContext ? ` ${paragraphContext}` : ''}`.slice(0, 220));
        queries.push(`fuentes académicas ${docTitle}`.slice(0, 180));
    }
    return dedupeSearchQueries(queries);
}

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

Pedido del usuario:
"${userMessage}"

Reglas:
1. Si el pedido menciona algo ESPECÍFICO, busca ESO directamente.
2. Si el pedido es genérico, usa el TEMA DEL DOCUMENTO.
3. Varía los ángulos y usa español o inglés.

Responde ÚNICAMENTE con un JSON array de strings.`;

    try {
        const model = 'gemini-3.5-flash-lite';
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
    } catch { }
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

async function getCachedSourceExcerpt(uri: string): Promise<SourceExcerpt | null> {
    const cacheKey = buildSourceExcerptCacheKey(uri);
    const memoryEntry = sourceExcerptMemoryCache.get(cacheKey);
    if (isFreshExcerptCacheEntry(memoryEntry)) return { title: memoryEntry.title, uri: memoryEntry.uri, excerpt: memoryEntry.excerpt, metadata: memoryEntry.metadata };
    if (!shouldUsePersistentExcerptCache()) return null;
    const diskEntry = await getFromCache(cacheKey) as SourceExcerptCacheEntry | null;
    if (!isFreshExcerptCacheEntry(diskEntry)) return null;
    sourceExcerptMemoryCache.set(cacheKey, diskEntry);
    return { title: diskEntry.title, uri: diskEntry.uri, excerpt: diskEntry.excerpt, metadata: diskEntry.metadata };
}

function setCachedSourceExcerpt(entry: SourceExcerpt): void {
    const cacheKey = buildSourceExcerptCacheKey(entry.uri);
    const cachedEntry: SourceExcerptCacheEntry = { ...entry, cachedAt: Date.now() };
    if (sourceExcerptMemoryCache.size >= 200) {
        let evicted = 0;
        for (const key of sourceExcerptMemoryCache.keys()) {
            sourceExcerptMemoryCache.delete(key);
            if (++evicted >= 50) break;
        }
    }
    sourceExcerptMemoryCache.set(cacheKey, cachedEntry);
    if (shouldUsePersistentExcerptCache()) void setToCache(cacheKey, cachedEntry);
}

/**
 * Scoring semántico inspirado en OpenClaw Aria Snapshots.
 */
export function extractRelevantPassages(text: string, query: string, maxChars = 2000): string {
    const keywords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
    const passages = text.split(/\n+|(?<=[.!?])\s+/).filter(s => s.trim().length > 20);
    const scored = passages.map(p => {
        const pl = p.toLowerCase();
        let score = 0;
        const hitCount = keywords.filter(k => pl.includes(k)).length;
        score += hitCount * 10;
        if (p.length < 100 && hitCount > 0) score += 15; // Heading
        if (/\b(19|20)\d{2}\b/.test(p)) score += 20; // Fecha (APA)
        if (/[A-Z]{3,}/.test(p)) score += 5; // Siglas
        // Fix #5: preservar pasajes con datos numéricos relevantes para validación
        // (cifras, porcentajes, monedas — clave para verificar estadísticas citadas)
        if (/\$[\d.,]+|[\d.,]+\s*(COP|USD|EUR|%|por ciento|millones|billones|mil)/i.test(p)) score += 15;
        if (/\b\d{1,3}(?:[.,]\d{3})*(?:[.,]\d+)?\b/.test(p)) score += 5; // números grandes
        return { p, score };
    });
    const relevant = scored.filter(r => r.score > 0).sort((a, b) => b.score - a.score);
    if (relevant.length === 0) {
        const preview = text.slice(0, Math.min(maxChars, 800));
        const header = '⚠️⚠️⚠️ NO SE ENCONTRARON COINCIDENCIAS SEMANTICAS ⚠️⚠️⚠️\n' +
            'El contenido recuperado NO contiene los terminos de busqueda.\n' +
            'POSIBLE ERROR DE URL: la pagina podria hablar de un tema completamente distinto.\n' +
            'Verifica manualmente que la URL corresponda a la fuente citada.\n\n' +
            `Previsualizacion del contenido (primeros ${Math.min(maxChars, 800)} caracteres):\n`;
        const suffix = text.length > Math.min(maxChars, 800) ? '\n\n[...El resto del contenido tampoco mostro coincidencias...]' : '';
        return header + preview + suffix;
    }

    // Signal low coverage: if very few passages matched, the content may be off-topic
    const coverageRatio = relevant.length / Math.max(passages.length, 1);
    const coverageWarning = coverageRatio < 0.05 && passages.length > 10
        ? `\n⚠️ Solo ${(coverageRatio * 100).toFixed(1)}% de los pasajes coincidieron con la busqueda. El contenido parece ser de un tema diferente.\n`
        : '';

    let out = coverageWarning;
    let truncated = false;
    for (const { p } of relevant) {
        const cleaned = p.trim();
        if (out.length + cleaned.length > maxChars) { truncated = true; break; }
        out += cleaned + '\n';
    }
    if (truncated) out += '\n[...Contenido adicional truncado por límite de tamaño...]';
    return out.trim();
}

async function extractRelevantExcerpt(text: string, query: string, _apiKey?: string): Promise<string> {
    // Local extraction avoids forwarding a search credential to a chat endpoint.
    return extractRelevantPassages(text.slice(0, 6000), query, 900);
}

async function enrichWebSearchResult(result: Awaited<ReturnType<typeof webSearch>>, query: string, apiKey?: string, onProgress?: (event: SearchProgressEvent) => void): Promise<SearchContextResult> {
    const sourceCandidates = result.sources.filter(source => /^https?:\/\//i.test(source.uri ?? '')).filter(source => getDomainTier(source.uri) !== 'blocked').slice(0, 3);
    if (sourceCandidates.length === 0) return result;
    const settled = await Promise.allSettled(sourceCandidates.map(async source => {
        const tier = getDomainTier(source.uri);
        if (tier === 'general' && !apiKey?.trim()) return null;
        const cached = await getCachedSourceExcerpt(source.uri);
        if (cached) return cached;
        onProgress?.({ type: 'enriching', url: source.uri });
        const fetched = await fetchUrlText(source.uri);
        if (!fetched.text?.trim()) return null;
        const inputBudget = tier === 'academic' ? 8000 : 3000;
        const excerpt = await extractRelevantExcerpt(fetched.text.slice(0, inputBudget), query, apiKey);
        if (!excerpt) return null;
        const entry = { title: fetched.title || source.title, uri: fetched.resolvedUrl, excerpt, metadata: fetched.metadata } satisfies SourceExcerpt;

        setCachedSourceExcerpt(entry);
        return entry;
    }));
    const sourceExcerpts = settled.filter((entry): entry is PromiseFulfilledResult<SourceExcerpt | null> => entry.status === 'fulfilled').map(entry => entry.value).filter((entry): entry is SourceExcerpt => Boolean(entry));
    if (sourceExcerpts.length === 0) return result;
    return { ...result, sourceExcerpts };
}

function normalizedToSearchContextResult(normalized: WebSearchNormalizedResult): SearchContextResult {
    return { text: normalized.text, sources: normalized.sources };
}

export async function performWebSearch(
    queryOrQueries: string | string[],
    apiKey?: string,
    preferredModel?: WebSearchModelId,
    onProgress?: (event: SearchProgressEvent) => void,
    backend: WebSearchBackend = 'auto',
    allowPublicCrossRefFallback: boolean = false,
): Promise<{ result: SearchContextResult; mode: WebSearchMode }> {
    if (backend === 'disabled') throw new Error('El acceso seleccionado no ofrece esta búsqueda. Cambia de acceso manualmente.');
    const queries = dedupeSearchQueries(Array.isArray(queryOrQueries) ? queryOrQueries : [queryOrQueries]);
    if (queries.length === 0) throw new Error('La consulta de búsqueda no puede estar vacía.');
    const fallbackOrigin = backend === 'zai' ? 'zai' : 'gemini';
    const hasGeminiKey = backend !== 'zai' && !!(apiKey?.trim() || process.env.GEMINI_SEARCH_API_KEY?.trim());
    const alternativeProvider = getAvailableAlternativeProvider();

    if (['serper', 'brave', 'crossref'].includes(backend)) {
        const entries = await Promise.all(queries.map(async query => ({ query, result: backend === 'crossref' ? await publicReferenceSearch(query) : normalizedToSearchContextResult(await searchWithAlternativeProvider(query, apiKey, backend as 'serper' | 'brave')) })));
        info(`performWebSearch: mode=${backend === 'crossref' ? 'public' : 'google'}`);
        return { result: mergeWebSearchResults(entries), mode: backend === 'crossref' ? 'public' : 'google' };
    }

    if (backend === 'zai') {
        try {
            const searchKey = apiKey?.trim() || process.env.ZAI_SEARCH_API_KEY?.trim();
            if (!searchKey) throw new Error('ZAI_SEARCH_API_KEY no configurada para búsqueda.');
            const zaiProvider = new ZaiProvider(searchKey);
            const settled = await Promise.allSettled(queries.map(async (query, i) => {
                onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
                const result = await zaiProvider.webSearch(query, { count: 8 });
                onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
                return { query, result: { text: result.text, sources: result.sources } satisfies SearchContextResult };
            }));
            const entries = settled.filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled').map(s => s.value);
            if (entries.length > 0) {
                info('performWebSearch: mode=zai');
                return { result: await enrichWebSearchResult(mergeWebSearchResults(entries), entries[0].query, undefined, onProgress), mode: 'zai' };
            }
        } catch (error) { if (!allowPublicCrossRefFallback) throw error; warn('performWebSearch: ZAI failed', error); }
        if (!allowPublicCrossRefFallback) throw new Error('Z.ai no completó la búsqueda. Cambia el servicio manualmente.');
    }

    // Gemini CLI OAuth search (100% gratuito)
    if (backend === 'gemini-cli' || (backend === 'auto' && !hasGeminiKey)) {
        try {
            const settled = await Promise.allSettled(queries.map(async (query, i) => {
                onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
                const result = await searchViaGeminiCli(query, preferredModel);
                onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
                return { query, result };
            }));
            const entries = settled.filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled').map(s => s.value);
            if (entries.length > 0) {
                info(`performWebSearch: mode=gemini-cli - retrieved ${entries.length} results`);
                const enrichedResult = await enrichWebSearchResult(mergeWebSearchResults(entries), entries[0].query, apiKey, onProgress);
                return { result: enrichedResult, mode: 'google' };
            }
        } catch (err) {
            if (!allowPublicCrossRefFallback) throw err;
            warn('performWebSearch: Gemini CLI search failed, continuing fallback', err);
        }
        if (!allowPublicCrossRefFallback) throw new Error('Gemini CLI no completó la búsqueda. Cambia el servicio manualmente.');
    }

    // Gemini API REST (Google AI Studio con API Key)
    if (backend === 'gemini-api' || (backend === 'auto' && hasGeminiKey) || (backend === 'gemini' && hasGeminiKey)) {
        const settled = await Promise.allSettled(queries.map(async (query, i) => {
            onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
            const result = await webSearch(query, apiKey, preferredModel);
            onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
            return { query, result };
        }));
        const quotaError = settled.find(s => s.status === 'rejected' && isGeminiQuotaExceededError(s.reason));
        if (!quotaError) {
            const entries = settled.filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled').map(s => s.value);
            if (entries.length > 0) {
                info(`performWebSearch: mode=google - starting enrichment for ${queries.length} queries`);
                const enrichedResult = await enrichWebSearchResult(mergeWebSearchResults(entries), entries[0].query, apiKey, onProgress);
                info('performWebSearch: mode=google - enrichment completed');
                return { result: enrichedResult, mode: 'google' };
            }
        }
    }

    if (!allowPublicCrossRefFallback) throw new Error('El servicio seleccionado no completó la búsqueda. Cambia el servicio manualmente.');
    if (alternativeProvider) {
        onProgress?.({ type: 'provider_fallback', from: fallbackOrigin, to: alternativeProvider.name });
        try {
            const altSettled = await Promise.allSettled(queries.map(async (query, i) => {
                onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
                const result = normalizedToSearchContextResult(await searchWithAlternativeProvider(query));
                onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
                return { query, result };
            }));
            const altEntries = altSettled.filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled').map(s => s.value);
            if (altEntries.length > 0) {
                info('performWebSearch: mode=google');
                return { result: await enrichWebSearchResult(mergeWebSearchResults(altEntries), altEntries[0].query, apiKey, onProgress), mode: 'google' };
            }
        } catch (err) { warn(`performWebSearch: alternative provider failed`, err); }
    }

    if (!allowPublicCrossRefFallback) {
        info('performWebSearch: public CrossRef fallback disabled');
        return {
            result: {
                text: 'No se pudo completar la busqueda web: no hay proveedor web disponible y el enriquecimiento CrossRef esta deshabilitado.',
                sources: [],
            },
            mode: 'disabled',
        };
    }

    onProgress?.({ type: 'provider_fallback', from: fallbackOrigin, to: 'crossref' });
    const publicSettled = await Promise.allSettled(queries.map(async (query, i) => {
        onProgress?.({ type: 'query_start', query, index: i, total: queries.length });
        const result = await publicReferenceSearch(query);
        onProgress?.({ type: 'query_done', query, index: i, sources: result.sources.length });
        return { query, result };
    }));
    const publicEntries = publicSettled.filter((s): s is PromiseFulfilledResult<{ query: string; result: SearchContextResult }> => s.status === 'fulfilled').map(s => s.value);
    info('performWebSearch: mode=public');
    if (publicEntries.length === 0) return { result: { text: 'No se pudo completar la búsqueda externa.', sources: [] }, mode: 'public' };
    return { result: await enrichWebSearchResult(mergeWebSearchResults(publicEntries), queries[0], apiKey, onProgress), mode: 'public' };
}

export function buildWebSearchContext(result: SearchContextResult, mode: WebSearchMode): string {
    if (mode === 'disabled') {
        return [
            'BUSQUEDA WEB NO EJECUTADA:',
            'INSTRUCCIONES: No inventes fuentes ni URLs. Usa solo la informacion disponible en el documento y en el chat.',
            '',
            result.text.slice(0, 6000),
        ].join('\n');
    }

    const sourcesList = result.sources.slice(0, 8).map((s, i) => `[${i + 1}] ${s.title}\n    URL_ENCONTRADA: "${s.uri}"`).join('\n');
    const excerpts = (result.sourceExcerpts ?? []).map((entry, index) => {
        const metaLines = [];
        if (entry.metadata?.author) metaLines.push(`AUTOR SUGERIDO: ${entry.metadata.author}`);
        if (entry.metadata?.date) metaLines.push(`FECHA SUGERIDA: ${entry.metadata.date}`);
        if (entry.metadata?.siteName) metaLines.push(`SITIO: ${entry.metadata.siteName}`);

        return [
            `[${index + 1}] ${entry.title}`,
            `URL_LEIDA (copiar textualmente si citas esta fuente): "${entry.uri}"`,
            ...metaLines,
            `EXTRACTO: ${entry.excerpt}`
        ].join('\n');
    }).join('\n\n');

    const heading = mode === 'public' ? 'RESULTADOS DE BÚSQUEDA BIBLIOGRÁFICA PÚBLICA (verificada en Crossref):' : mode === 'zai' ? 'RESULTADOS DE BÚSQUEDA WEB (verificada con Z.AI):' : 'RESULTADOS DE BÚSQUEDA WEB (verificada por Google):';
    return [
        heading,
        'INSTRUCCIONES DE USO DE ESTE CONTEXTO:',
        'NO digas que no tienes información actualizada: usa directamente estos hallazgos reales.',
        'No incluyas una lista de referencias o URLs salvo que el usuario la pida explícitamente.',
        'INSTRUCCIONES: Prioriza esta información. Usa los metadatos (Autor/Fecha) sugeridos solo si coinciden con el contenido del extracto.',
        'REGLA APA 7: no conviertas resultados de busqueda en referencias completas si no hay autor, fecha, titulo y URL suficientemente claros. Si falta un dato, reportalo como pendiente en vez de inventarlo.',
        'REGLA DE URLs: URL_ENCONTRADA viene del proveedor de busqueda; URL_LEIDA significa que se pudo leer contenido/extracto. Copia las URLs textualmente, caracter por caracter, incluyendo TODO el path. NO las reconstruyas desde el titulo, NO las infieras, NO las modifiques.',
        '', 
        result.text.slice(0, 6000), 
        '', 
        'FUENTES ENCONTRADAS (usar EXACTAMENTE como aparecen; no todas fueron leidas):',
        sourcesList || 'Sin URLs.',
        excerpts ? '\nEXTRACTOS DE FUENTES LEIDAS (mejor evidencia citable):' : '', 
        excerpts
    ].filter(Boolean).join('\n');
}
