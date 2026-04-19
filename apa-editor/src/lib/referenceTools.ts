/**
 * referenceTools.ts
 * Extracción de texto de PDFs y resolución de DOIs/URLs para generar referencias APA 7.
 * Adaptado de openclaw/src/media/pdf-extract.ts y openclaw/src/agents/tools/web-fetch-utils.ts
 */

import { warn, info } from './logger';
import { collectGeminiApiKeys, parseGeminiAuth } from './geminiAuth';

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return Math.floor(numeric);
}

const WEB_SEARCH_TIMEOUT_MS = parsePositiveIntEnv('WEB_SEARCH_TIMEOUT_MS', 25_000);

// ── SSRF guard (simplificado) ─────────────────────────────────────────────────

const BLOCKED_HOSTNAMES = new Set([
  'localhost', 'localhost.localdomain', 'metadata.google.internal',
]);

const PRIVATE_IP_RE = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|127\.|0\.0\.0\.0|::1$|fc00:|fe80:)/;

export function isSsrfBlocked(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    if (BLOCKED_HOSTNAMES.has(hostname.toLowerCase())) return true;
    if (PRIVATE_IP_RE.test(hostname)) return true;
    return false;
  } catch {
    return true;
  }
}

// ── CrossRef DOI resolver ─────────────────────────────────────────────────────

export interface CrossRefWork {
  title?: string[];
  author?: { given?: string; family?: string }[];
  issued?: { 'date-parts'?: number[][] };
  'container-title'?: string[];
  volume?: string;
  issue?: string;
  page?: string;
  DOI?: string;
  URL?: string;
  type?: string;
  publisher?: string;
  editor?: { given?: string; family?: string }[];
}

export interface ResolvedReference {
  type: 'doi' | 'url' | 'pdf';
  title: string;
  authors: string;
  year: string;
  source: string;
  doi?: string;
  url?: string;
  raw?: CrossRefWork;
  pdfText?: string;
}

export interface CrossRefSearchHit {
  title: string;
  authors: string;
  year: string;
  source: string;
  doi?: string;
  url?: string;
  raw: CrossRefWork;
}

type CrossRefSearchOptions = {
  rows?: number;
};

function formatAuthorList(authors: { given?: string; family?: string }[] = []): string {
  const formatted = authors
    .map(formatAuthor)
    .filter(Boolean);

  if (formatted.length === 0) return 'Autor desconocido';
  if (formatted.length === 1) return formatted[0];
  if (formatted.length <= 20) {
    return `${formatted.slice(0, -1).join(', ')}, & ${formatted.at(-1)}`;
  }

  return `${formatted.slice(0, 19).join(', ')}, ... ${formatted.at(-1)}`;
}

function getAccessUrl(work: CrossRefWork): string {
  if (work.DOI) return `https://doi.org/${work.DOI}`;
  return work.URL?.trim() ?? '';
}

function joinApaSegments(segments: Array<string | undefined>): string {
  return segments
    .map(segment => segment?.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+\./g, '.')
    .trim();
}

/** Extrae DOI de un string: soporta 10.xxxx/... puro o URL doi.org */
export function extractDoi(input: string): string | null {
  // URL doi.org
  const doiUrl = input.match(/(?:https?:\/\/)?(?:dx\.)?doi\.org\/(10\.\S+)/i);
  if (doiUrl) return doiUrl[1].replace(/[.,;)\]]+$/, '');
  // DOI puro
  const bare = input.match(/\b(10\.\d{4,}\/\S+)/);
  if (bare) return bare[1].replace(/[.,;)\]]+$/, '');
  return null;
}

/** Formatea apellido, inicial desde objeto autor CrossRef */
function formatAuthor(a: { given?: string; family?: string }): string {
  const family = a.family?.trim() ?? '';
  const given = a.given?.trim() ?? '';
  const initials = given.split(/\s+/).map(n => n.charAt(0).toUpperCase() + '.').join(' ');
  return initials ? `${family}, ${initials}` : family;
}

/** Genera referencia APA 7 en texto plano a partir de metadatos CrossRef */
export function buildApaFromCrossRef(work: CrossRefWork): string {
  const authors = formatAuthorList(work.author ?? []);
  const year = work.issued?.['date-parts']?.[0]?.[0]?.toString() ?? 'n.d.';
  const title = work.title?.[0] ?? 'Sin título';
  const journal = work['container-title']?.[0] ?? work.publisher ?? '';
  const locator = getAccessUrl(work);

  if (work.type === 'book' || work.type === 'monograph') {
    return joinApaSegments([
      `${authors} (${year}).`,
      `*${title}*.`,
      journal ? `${journal}.` : '',
      locator,
    ]);
  }

  const volumeIssue = [work.volume, work.issue ? `(${work.issue})` : '']
    .filter(Boolean)
    .join('');
  const journalSegment = journal
    ? `*${journal}${volumeIssue ? `, ${volumeIssue}` : ''}*${work.page ? `, ${work.page}` : ''}.`
    : work.page
      ? `${work.page}.`
      : '';

  return joinApaSegments([
    `${authors} (${year}).`,
    `${title}.`,
    journalSegment,
    locator,
  ]);
}

/** Consulta la API pública de CrossRef para un DOI */
export async function resolveDoi(doi: string): Promise<ResolvedReference> {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  if (isSsrfBlocked(url)) throw new Error('URL bloqueada por política de seguridad.');

  const res = await fetch(url, {
    headers: { 'User-Agent': 'APA-Editor/1.0 (mailto:editor@apa-tool.dev)' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`CrossRef devolvió ${res.status} para DOI ${doi}`);

  const json: { message: CrossRefWork } = await res.json();
  const work = json.message;

  return {
    type: 'doi',
    title: work.title?.[0] ?? 'Sin título',
    authors: formatAuthorList(work.author ?? []),
    year: work.issued?.['date-parts']?.[0]?.[0]?.toString() ?? 'n.d.',
    source: work['container-title']?.[0] ?? work.publisher ?? '',
    doi: work.DOI,
    url: work.URL,
    raw: work,
  };
}

function normalizeSearchString(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function scoreCrossRefWork(work: CrossRefWork, query: string): number {
  const normalizedQuery = normalizeSearchString(query);
  const title = normalizeSearchString(work.title?.[0] ?? '');
  const authors = normalizeSearchString(formatAuthorList(work.author ?? []));
  const publisher = normalizeSearchString(work.publisher ?? '');
  const year = work.issued?.['date-parts']?.[0]?.[0]?.toString() ?? '';

  let score = 0;
  if (title && normalizedQuery.includes(title)) score += 8;
  if (title) {
    const titleTokens = title.split(' ').filter(token => token.length >= 4);
    score += titleTokens.filter(token => normalizedQuery.includes(token)).length;
  }
  if (authors) {
    const authorTokens = authors.split(' ').filter(token => token.length >= 4);
    score += authorTokens.filter(token => normalizedQuery.includes(token)).length * 2;
  }
  if (publisher && normalizedQuery.includes(publisher)) score += 2;
  if (year && normalizedQuery.includes(year)) score += 2;
  if (work.DOI) score += 1;
  if (work.URL) score += 1;
  return score;
}

async function fetchCrossRefBibliographicMatches(
  query: string,
  options: CrossRefSearchOptions = {},
): Promise<CrossRefSearchHit[]> {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return [];

  if (isCrossRefCooldownActive()) {
    throw new Error('CrossRef en cooldown por límite de tasa (429). Intenta más tarde.');
  }

  const rows = Math.min(Math.max(options.rows ?? 8, 1), 20);
  const url = `https://api.crossref.org/works?rows=${rows}&query.bibliographic=${encodeURIComponent(trimmedQuery)}`;
  if (isSsrfBlocked(url)) throw new Error('URL bloqueada por política de seguridad.');

  const MAX_RETRIES = 2;
  let delay = 1_000;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'APA-Editor/1.0 (mailto:editor@apa-tool.dev)' },
      signal: AbortSignal.timeout(10_000),
    });

    if (res.status === 429) {
      activateCrossRefCooldown();
      if (attempt < MAX_RETRIES) {
        await new Promise(resolve => setTimeout(resolve, delay));
        delay *= 2;
        continue;
      }
      throw new Error(`CrossRef devolvió 429 (límite de tasa) tras ${MAX_RETRIES + 1} intentos.`);
    }

    if (!res.ok) throw new Error(`CrossRef devolvió ${res.status} para la búsqueda bibliográfica.`);

    const json: { message?: { items?: CrossRefWork[] } } = await res.json();
    const items = json.message?.items ?? [];

    return [...items]
      .map(item => ({ item, score: scoreCrossRefWork(item, trimmedQuery) }))
      .sort((a, b) => b.score - a.score)
      .filter(({ score, item }) => score > 0 || Boolean(item.DOI || item.URL))
      .map(({ item }) => ({
        title: item.title?.[0] ?? 'Sin título',
        authors: formatAuthorList(item.author ?? []),
        year: item.issued?.['date-parts']?.[0]?.[0]?.toString() ?? 'n.d.',
        source: item['container-title']?.[0] ?? item.publisher ?? '',
        doi: item.DOI,
        url: getAccessUrl(item),
        raw: item,
      }));
  }

  return [];
}

export async function searchCrossRefByBibliographicQuery(query: string): Promise<CrossRefSearchHit | null> {
  const matches = await fetchCrossRefBibliographicMatches(query, { rows: 5 });
  return matches[0] ?? null;
}

/**
 * Fetch de URL con extracción de texto de alta calidad.
 * Tier A: Mozilla Readability (algoritmo Firefox Reader Mode) — extrae artículo limpio.
 * Tier B: fallback regex clásico si Readability no extrae suficiente contenido.
 * Inspirado en Cline UrlContentFetcher + OpenClaw fetchFirecrawlContent.
 */
export async function fetchUrlText(url: string): Promise<{ text: string; title: string }> {
  if (isSsrfBlocked(url)) throw new Error('URL bloqueada por política de seguridad.');

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; APA-Editor/1.0)',
      'Accept': 'text/html,application/xhtml+xml,application/pdf,*/*',
    },
    signal: AbortSignal.timeout(15_000), // Slightly longer for large PDFs
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} al acceder a ${url}`);

  const contentType = res.headers.get('content-type') || '';
  let html = '';
  if (contentType.toLowerCase().includes('application/pdf') || url.toLowerCase().split('?')[0].endsWith('.pdf')) {
      try {
          const arrayBuffer = await res.arrayBuffer();
          const buffer = Buffer.from(arrayBuffer);
          if (!looksLikePdfBuffer(buffer)) {
            html = decodeBufferAsText(buffer);
            return buildHtmlFallbackFromFetchedMarkup(html, url);
          }
          const text = await extractPdfText(buffer, 20);
          return { text: text.trim() ? text : 'PDF no extraíble', title: url.split('/').pop() || url };
      } catch (e: any) {
          throw new Error('No se pudo extraer texto del PDF: ' + e.message);
      }
  }

  if (!html) {
    html = await res.text();
  }

  // Tier A: Mozilla Readability — extrae el artículo principal como Reader Mode
  try {
    const { JSDOM } = await import('jsdom');
    const { Readability } = await import('@mozilla/readability');
    const dom = new JSDOM(html, { url });
    const reader = new Readability(dom.window.document);
    const article = reader.parse();
    if (article && article.textContent && article.textContent.trim().length > 200) {
      const text = normalizeWhitespace(article.textContent);
      const title = article.title?.trim() || url;
      return { text: text.slice(0, 10000), title };
    }
  } catch {
    // Readability no disponible o falló — continuar con fallback
  }

  // Tier B: fallback regex clásico
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(stripTags(titleMatch[1])).trim() : url;

  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '');
  text = stripTags(text);
  text = decodeHtmlEntities(text);
  text = normalizeWhitespace(text);

  return { text: text.slice(0, 8000), title };
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ');
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
}

function normalizeWhitespace(s: string): string {
  return s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function looksLikePdfBuffer(buffer: Buffer): boolean {
  const prefix = buffer.subarray(0, Math.min(buffer.length, 32)).toString('latin1');
  return prefix.includes('%PDF-');
}

function decodeBufferAsText(buffer: Buffer): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
}

async function buildHtmlFallbackFromFetchedMarkup(html: string, url: string): Promise<{ text: string; title: string }> {
  try {
    const { JSDOM } = await import('jsdom');
    const { Readability } = await import('@mozilla/readability');
    const dom = new JSDOM(html, { url });
    const reader = new Readability(dom.window.document);
    const article = reader.parse();
    if (article && article.textContent && article.textContent.trim().length > 200) {
      const text = normalizeWhitespace(article.textContent);
      const title = article.title?.trim() || url;
      return { text: text.slice(0, 10000), title };
    }
  } catch {
    // Readability no disponible o falló — continuar con fallback
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(stripTags(titleMatch[1])).trim() : url;

  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '');
  text = stripTags(text);
  text = decodeHtmlEntities(text);
  text = normalizeWhitespace(text);

  return { text: text.slice(0, 8000), title };
}

// ── Extracción de texto de PDF ────────────────────────────────────────────────

// ── Google Search grounding (via REST directo) ────────────────────────────────

// Dominios irrelevantes para referencias académicas
const IRRELEVANT_DOMAINS = new Set([
  'reddit.com', 'wikihow.com', 'quora.com', 'youtube.com', 'facebook.com',
  'twitter.com', 'instagram.com', 'tiktok.com', 'pinterest.com', 'yahoo.com',
  'andaluciavuela.es', 'google.com',
]);

function isDomainRelevant(uri: string): boolean {
  try {
    const domain = new URL(uri).hostname.replace(/^www\./, '');
    return !IRRELEVANT_DOMAINS.has(domain);
  } catch { return false; }
}

/**
 * Resuelve una URL de redirección de Google grounding a su URL final.
 * Si falla o no es un redirect, devuelve la URL original.
 */
async function resolveRedirectUrl(uri: string): Promise<string> {
  if (!uri.includes('vertexaisearch.cloud.google.com')) return uri;
  try {
    const res = await fetch(uri, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(5_000),
    });
    return res.url && res.url !== uri ? res.url : uri;
  } catch {
    return uri;
  }
}

export interface WebSearchResult {
  text: string;
  sources: { title: string; uri: string }[];
}

export type WebSearchModelId = 'gemini-2.5-flash' | 'gemini-2.5-flash-lite' | 'gemini-3-flash-preview' | 'gemini-3.1-flash-lite-preview';

const DEFAULT_WEB_SEARCH_MODELS: WebSearchModelId[] = [
  'gemini-3-flash-preview',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-3.1-flash-lite-preview',
];

const DEFAULT_GEMINI_QUOTA_COOLDOWN_MS = 10 * 60 * 1000;
let geminiQuotaCooldownUntil = 0;

function resolveGeminiQuotaCooldownMs(): number {
  const raw = process.env.GEMINI_QUOTA_COOLDOWN_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_GEMINI_QUOTA_COOLDOWN_MS;
  return Math.floor(parsed);
}

function getErrorStatus(error: unknown): number | undefined {
  const status = (error as any)?.status ?? (error as any)?.response?.status;
  return typeof status === 'number' ? status : undefined;
}

function extractErrorMessage(error: unknown): string {
  return String((error as any)?.message ?? '').toLowerCase();
}

export function isGeminiQuotaExceededError(error: unknown): boolean {
  if (getErrorStatus(error) !== 429) return false;
  const message = extractErrorMessage(error);
  return /exceeded.*quota|check your plan and billing|quota/i.test(message);
}

export function isGeminiSearchCooldownActive(now = Date.now()): boolean {
  return geminiQuotaCooldownUntil > now;
}

function activateGeminiQuotaCooldown(now = Date.now()): void {
  geminiQuotaCooldownUntil = now + resolveGeminiQuotaCooldownMs();
}

export function resetGeminiSearchCooldownForTests(): void {
  geminiQuotaCooldownUntil = 0;
}

// ── CrossRef rate-limit cooldown ──────────────────────────────────────────────
const CROSSREF_COOLDOWN_MS = 60_000;
let crossRefCooldownUntil = 0;

function isCrossRefCooldownActive(now = Date.now()): boolean {
  return crossRefCooldownUntil > now;
}

function activateCrossRefCooldown(now = Date.now()): void {
  crossRefCooldownUntil = now + CROSSREF_COOLDOWN_MS;
}

function buildGeminiQuotaError(message?: string): Error {
  const err = new Error(
    message?.trim()
      ? `Gemini Search sin cuota disponible: ${message.trim()}`
      : 'Gemini Search sin cuota disponible.',
  );
  (err as any).status = 429;
  (err as any).code = 'quota_exhausted';
  return err;
}

function buildWebSearchModelOrder(preferredModel?: WebSearchModelId): WebSearchModelId[] {
  if (!preferredModel) {
    return [...DEFAULT_WEB_SEARCH_MODELS];
  }

  return [preferredModel, ...DEFAULT_WEB_SEARCH_MODELS.filter(model => model !== preferredModel)];
}

export async function publicReferenceSearch(query: string): Promise<WebSearchResult> {
  if (!query.trim()) throw new Error('La consulta de búsqueda no puede estar vacía.');

  info(`publicReferenceSearch: Crossref query="${query.trim().slice(0, 120)}"`);

  const matches = await fetchCrossRefBibliographicMatches(query, { rows: 8 });
  if (matches.length === 0) {
    return {
      text: 'No se encontraron coincidencias bibliográficas públicas confiables para la consulta.',
      sources: [],
    };
  }

  const topMatches = matches.slice(0, 5);
  const text = topMatches
    .map((match, index) => {
      const apa = buildApaFromCrossRef(match.raw);
      return [
        `${index + 1}. ${match.title}`,
        `Autores: ${match.authors}`,
        `Año: ${match.year}`,
        `Fuente: ${match.source || 'N/A'}`,
        `DOI: ${match.doi ?? 'N/A'}`,
        `URL: ${match.url ?? 'N/A'}`,
        `APA sugerida: ${apa}`,
      ].join('\n');
    })
    .join('\n\n');

  const sources = topMatches
    .map(match => ({
      title: match.title,
      uri: match.url ?? (match.doi ? `https://doi.org/${match.doi}` : ''),
    }))
    .filter(source => Boolean(source.uri));

  return { text, sources };
}

/**
 * Realiza una búsqueda web usando Google Search grounding de la Gemini API.
 * No requiere SDK — solo fetch + GEMINI_API_KEY.
 */
export async function webSearch(query: string, userApiKey?: string, preferredModel?: WebSearchModelId): Promise<WebSearchResult> {
  const apiKeys = collectGeminiApiKeys(userApiKey);
  if (apiKeys.length === 0) throw new Error('GEMINI_API_KEY/GOOGLE_API_KEY no configurada.');
  if (!query.trim()) throw new Error('La consulta de búsqueda no puede estar vacía.');

  if (isGeminiSearchCooldownActive()) {
    throw buildGeminiQuotaError('cooldown activo por cuota agotada recientemente');
  }

  const searchModels = buildWebSearchModelOrder(preferredModel);

  let lastErr: any;

  for (let keyIndex = 0; keyIndex < apiKeys.length; keyIndex++) {
    const authHeaders = parseGeminiAuth(apiKeys[keyIndex]!).headers;

    for (const model of searchModels) {
    info(`webSearch: trying model ${model} for query="${query.trim().slice(0, 120)}"`);
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          contents: [{ parts: [{ text: query }] }],
          tools: [{ google_search: {} }],
        }),
        signal: AbortSignal.timeout(WEB_SEARCH_TIMEOUT_MS),
      });
    } catch (fetchErr: any) {
      lastErr = fetchErr;
      warn(`webSearch: ${model} → fetch error (${fetchErr?.name ?? fetchErr?.message}), trying next fallback...`);
      continue;
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      if (res.status === 429 && /exceeded.*quota|check your plan and billing|quota/i.test(detail.toLowerCase())) {
        if (keyIndex < apiKeys.length - 1) {
          lastErr = buildGeminiQuotaError(detail.slice(0, 200));
          break;
        }
        activateGeminiQuotaCooldown();
        throw buildGeminiQuotaError(detail.slice(0, 200));
      }

      const err = new Error(`Gemini Search devolvió ${res.status} (${model}): ${detail.slice(0, 200)}`);
      (err as any).status = res.status;
      if ((res.status === 401 || res.status === 403) && keyIndex < apiKeys.length - 1) {
        lastErr = err;
        break;
      }
      if (res.status === 429 || res.status === 503) {
        lastErr = err;
        warn(`webSearch: ${model} → ${res.status}, trying next fallback...`);
        continue;
      }
      throw err;
    }

    const json: any = await res.json();

    if (json.error) {
      const msg = json.error.message || json.error.status || 'unknown';
      throw new Error(`Gemini Search error (${json.error.code}): ${msg}`);
    }

    const candidate = json.candidates?.[0];
    const text: string =
      candidate?.content?.parts?.map((p: any) => p.text ?? '').join('') ?? '';

    const chunks: { web?: { title?: string; uri?: string } }[] =
      candidate?.groundingMetadata?.groundingChunks ?? [];

    // Resolver redirects de Google y filtrar dominios irrelevantes
    const rawSources = chunks
      .filter(c => c.web?.uri)
      .map(c => ({ title: c.web?.title ?? '', uri: c.web!.uri! }));

    const resolvedSources = await Promise.all(
      rawSources.map(async s => ({ title: s.title, uri: await resolveRedirectUrl(s.uri) }))
    );

    const sources = resolvedSources
      // Descartar URLs que siguen siendo redirecciones internas de Vertex AI (la resolución falló)
      .filter(s => !s.uri.includes('vertexaisearch.cloud.google.com'))
      .filter(s => isDomainRelevant(s.uri))
      .slice(0, 8);

    info(`webSearch: using model ${model} (${sources.length} sources)`);

      return { text, sources };
    }
  }

  throw lastErr ?? new Error('Todos los modelos de búsqueda no están disponibles.');
}

// ── Verificación de URLs existentes ──────────────────────────────────────────

export interface UrlVerification {
  url: string;
  alive: boolean;
  status?: number;
  error?: string;
  uncertain?: boolean;
}

function buildVerificationHeaders(): Record<string, string> {
  return {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
    'Cache-Control': 'no-cache',
    'Pragma': 'no-cache',
  };
}

function isSoftAliveStatus(status: number): boolean {
  return [401, 403, 405, 406, 429].includes(status);
}

function isLikelyAutomationBlock(error: unknown): boolean {
  const message = String((error as any)?.message ?? error ?? '').toLowerCase();
  return [
    'unexpected eof',
    'unexpected end',
    'terminated',
    'socket hang up',
    'econnreset',
    'etimedout',
    'timeout',
    'tls',
    'ssl',
    'handshake',
    'proxy',
  ].some(fragment => message.includes(fragment));
}

/**
 * Verifica si una lista de URLs responden con 2xx/3xx (están vivas).
 * Usa HEAD y cae a GET si el servidor bloquea bots o no soporta HEAD.
 */
export async function verifyUrls(urls: string[]): Promise<UrlVerification[]> {
  return Promise.all(
    urls.map(async (url): Promise<UrlVerification> => {
      if (isSsrfBlocked(url)) return { url, alive: false, error: 'URL bloqueada por política de seguridad' };
      const headers = buildVerificationHeaders();
      try {
        const res = await fetch(url, {
          method: 'HEAD',
          redirect: 'follow',
          signal: AbortSignal.timeout(8_000),
          headers,
        });
        // Si HEAD devuelve status ambiguo o error semántico, intentar con GET.
        if (res.status === 405 || res.status >= 400) {
          const res2 = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: AbortSignal.timeout(8_000),
            headers: {
              ...headers,
              Range: 'bytes=0-0',
            },
          });
          if (res2.status < 400 || isSoftAliveStatus(res2.status)) {
            return { url, alive: true, status: res2.status };
          }
          return { url, alive: false, status: res2.status, error: `HTTP ${res2.status}` };
        }
        return { url, alive: res.status < 400, status: res.status };
      } catch (e: any) {
        try {
          const res = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: AbortSignal.timeout(10_000),
            headers: {
              ...headers,
              Range: 'bytes=0-0',
            },
          });
          if (res.status < 400 || isSoftAliveStatus(res.status)) {
            return { url, alive: true, status: res.status };
          }
          return { url, alive: false, status: res.status, error: `HTTP ${res.status}` };
        } catch (fallbackError: any) {
          if (isLikelyAutomationBlock(fallbackError) || isLikelyAutomationBlock(e)) {
            return {
              url,
              alive: false,
              uncertain: true,
              error: 'No verificable automáticamente: el servidor cerró o bloqueó la conexión no interactiva',
            };
          }
          return { url, alive: false, error: fallbackError?.message ?? e?.message ?? 'Error de conexión' };
        }
      }
    })
  );
}

// ── Extracción de texto de PDF ────────────────────────────────────────────────

/** Extrae texto de un Buffer de PDF usando pdfjs-dist (sin worker, modo legado) */
export async function extractPdfText(buffer: Buffer, maxPages = 20): Promise<string> {
  // Importación dinámica para evitar problemas de SSR
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs' as any);
  
  // Truco crítico para Next.js (Turbopack): Forzar la trazabilidad del worker
  // para que Next.js detecte y empaquete el archivo pdf.worker.mjs
  await import('pdfjs-dist/legacy/build/pdf.worker.mjs' as any);

  const pdf = await pdfjs.getDocument({ 
      data: new Uint8Array(buffer), 
      disableWorker: true,
      useSystemFonts: true 
  }).promise;

  const pagesToRead = Math.min(pdf.numPages, maxPages);
  const parts: string[] = [];

  for (let i = 1; i <= pagesToRead; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items
      .map((item: any) => ('str' in item ? String(item.str) : ''))
      .filter(Boolean)
      .join(' ');
    if (pageText.trim()) parts.push(pageText);
  }

  return parts.join('\n\n').slice(0, 15_000);
}
