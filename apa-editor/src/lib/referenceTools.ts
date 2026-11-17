import { chargeRawUsage, chargeSearch, isServerKey, serverApiKey } from '@/lib/billing/meter';
import { GeminiCliClient } from './gemini-cli';
import { buildCrossrefRequest } from './crossrefRequest';
import { WEB_SEARCH_MODEL_OPTIONS, DEFAULT_WEB_SEARCH_PRIMARY_MODEL } from './llm/modelCatalog';
import type { WebSearchModelId } from './llm/modelCatalog';
export type { WebSearchModelId } from './llm/modelCatalog';
/**
 * referenceTools.ts
 * Extracción de texto de PDFs y resolución de DOIs/URLs para generar referencias APA 7.
 */

import { info, warn } from './logger';
import { collectGeminiApiKeys, parseGeminiAuth } from './geminiAuth';
import { sanitizeHtml, stripInvisibleUnicode, normalizeWhitespace, htmlToMarkdown } from './htmlSanitizer';
import path from 'node:path';
import { createRequire } from 'node:module';
import net from 'node:net';
import { fetchPublicResource, isPrivateOrReservedIp } from './networkSecurity';
import { extractHtmlDates, parsePdfDate } from './sourceDates';

const require = createRequire(import.meta.url);

// ── SSRF guard ──────────────────────────────────────────────────────────────

const BLOCKED_HOSTNAMES = new Set([
  'localhost', 'localhost.localdomain', 'metadata.google.internal',
]);

export function isSsrfBlocked(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    if (parsed.username || parsed.password) return true;
    const { hostname } = parsed;
    const lower = hostname.toLowerCase();
    
    if (BLOCKED_HOSTNAMES.has(lower)) return true;
    if (lower.endsWith('.local') || lower.endsWith('.internal')) return true;

    if (net.isIP(hostname) && isPrivateOrReservedIp(hostname)) return true;

    return false;
  } catch {
    return true;
  }
}

// ── CrossRef DOI resolver ─────────────────────────────────────────────────────

export interface CrossRefWork {
  title?: string[];
  author?: { given?: string; family?: string; name?: string }[];
  issued?: { 'date-parts'?: number[][] };
  published?: { 'date-parts'?: number[][] };
  'published-print'?: { 'date-parts'?: number[][] };
  'published-online'?: { 'date-parts'?: number[][] };
  'container-title'?: string[];
  volume?: string;
  issue?: string;
  page?: string;
  DOI?: string;
  URL?: string;
  type?: string;
  publisher?: string;
  editor?: { given?: string; family?: string; name?: string }[];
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

function formatAuthorList(authors: { given?: string; family?: string; name?: string }[] = []): string {
  const formatted = authors.map(formatAuthor).filter(Boolean);
  // No author: '' (APA moves the title to the author position; no filler text in any language).
  if (formatted.length === 0) return '';
  if (formatted.length === 1) return formatted[0];
  if (formatted.length <= 20) return `${formatted.slice(0, -1).join(', ')}, & ${formatted.at(-1)}`;
  return `${formatted.slice(0, 19).join(', ')}, ... ${formatted.at(-1)}`;
}

function getAccessUrl(work: CrossRefWork): string {
  if (work.DOI) return `https://doi.org/${work.DOI}`;
  return work.URL?.trim() ?? '';
}

function joinApaSegments(segments: Array<string | undefined>): string {
  return segments.map(segment => segment?.trim()).filter(Boolean).join(' ').replace(/\s+\./g, '.').trim();
}

export function extractDoi(input: string): string | null {
  const doiUrl = input.match(/(?:https?:\/\/)?(?:dx\.)?doi\.org\/(10\.\S+)/i);
  if (doiUrl) return doiUrl[1].replace(/[.,;)\]]+$/, '');
  const bare = input.match(/\b(10\.\d{4,}\/\S+)/);
  if (bare) return bare[1].replace(/[.,;)\]]+$/, '');
  return null;
}

function formatAuthor(a: { given?: string; family?: string; name?: string }): string {
  const corporate = a.name?.trim();
  if (corporate) return corporate.replace(/\.$/, '');
  const family = a.family?.trim() ?? '';
  const given = a.given?.trim() ?? '';
  const initials = given.split(/\s+/).map(n => n.charAt(0).toUpperCase() + '.').join(' ');
  return initials ? `${family}, ${initials}` : family;
}

function getCrossRefYear(work: CrossRefWork): string {
  const dateParts = work.issued?.['date-parts']
    ?? work.published?.['date-parts']
    ?? work['published-print']?.['date-parts']
    ?? work['published-online']?.['date-parts'];
  return dateParts?.[0]?.[0]?.toString() ?? 'n.d.';
}

export function buildApaFromCrossRef(work: CrossRefWork): string {
  const authors = formatAuthorList(work.author ?? []);
  const year = getCrossRefYear(work);
  // A missing title is marked with the DOI in brackets, never with a phrase in one language.
  const title = work.title?.[0]?.trim() || `[${work.DOI ? `doi:${work.DOI}` : '?'}]`;
  const journal = work['container-title']?.[0] ?? work.publisher ?? '';
  const locator = getAccessUrl(work);
  const isBook = work.type === 'book' || work.type === 'monograph';
  const formattedTitle = isBook ? `*${title}*` : title;

  // APA 7: without an author, the title takes the author position.
  const lead = authors ? [`${authors} (${year}).`, `${formattedTitle}.`] : [`${formattedTitle}.`, `(${year}).`];

  if (isBook) {
    return joinApaSegments([...lead, journal ? `${journal}.` : '', locator]);
  }

  const volumeSegment = work.volume ? `, *${work.volume}*` : '';
  const issueSegment = work.issue ? `(${work.issue})` : '';
  const pagesSegment = work.page ? `, ${work.page}` : '';
  const journalSegment = journal ? `*${journal}*${volumeSegment}${issueSegment}${pagesSegment}.` : work.page ? `${work.page}.` : '';
  return joinApaSegments([...lead, journalSegment, locator]);
}

export async function resolveDoi(doi: string): Promise<ResolvedReference> {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  if (isSsrfBlocked(url)) throw new Error('URL bloqueada por política de seguridad.');
  const request = buildCrossrefRequest(url);
  const res = await fetch(request.url, { headers: request.headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`CrossRef ${res.status} para DOI ${doi}`);
  const json: { message: CrossRefWork } = await res.json();
  const work = json.message;
  return {
    type: 'doi',
    title: work.title?.[0] ?? '',
    authors: formatAuthorList(work.author ?? []),
    year: getCrossRefYear(work),
    source: work['container-title']?.[0] ?? work.publisher ?? '',
    doi: work.DOI,
    url: work.URL,
    raw: work,
  };
}

function normalizeSearchString(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

function scoreCrossRefWork(work: CrossRefWork, query: string): number {
  const normalizedQuery = normalizeSearchString(query);
  const title = normalizeSearchString(work.title?.[0] ?? '');
  const authors = normalizeSearchString(formatAuthorList(work.author ?? []));
  const publisher = normalizeSearchString(work.publisher ?? '');
  const year = getCrossRefYear(work);
  let score = 0;
  if (title && normalizedQuery.includes(title)) score += 8;
  if (title) score += title.split(' ').filter(token => token.length >= 4 && normalizedQuery.includes(token)).length;
  if (authors) score += authors.split(' ').filter(token => token.length >= 4 && normalizedQuery.includes(token)).length * 2;
  if (publisher && normalizedQuery.includes(publisher)) score += 2;
  if (year && normalizedQuery.includes(year)) score += 2;
  if (work.DOI || work.URL) score += 1;
  return score;
}

async function fetchCrossRefBibliographicMatches(query: string, options: CrossRefSearchOptions = {}): Promise<CrossRefSearchHit[]> {
  return (await lookupCrossRefBibliographic(query, options)) ?? [];
}

/**
 * CrossRef bibliographic search that tells "nothing matched" ([]) apart from
 * "could not ask" (null: cooldown, network error or a failed response).
 */
export async function lookupCrossRefBibliographic(query: string, options: CrossRefSearchOptions = {}): Promise<CrossRefSearchHit[] | null> {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return [];
  if (isCrossRefCooldownActive()) return null;
  const rows = Math.min(Math.max(options.rows ?? 8, 1), 20);
  const url = `https://api.crossref.org/works?rows=${rows}&query.bibliographic=${encodeURIComponent(trimmedQuery)}`;
  if (isSsrfBlocked(url)) return null;
  try {
    const request = buildCrossrefRequest(url);
    const res = await fetch(request.url, { headers: request.headers, signal: AbortSignal.timeout(10_000) });
    if (res.status === 429) { activateCrossRefCooldown(); return null; }
    if (!res.ok) return null;
    const json: { message?: { items?: CrossRefWork[] } } = await res.json();
    return (json.message?.items ?? [])
      .map(item => ({ item, score: scoreCrossRefWork(item, trimmedQuery) }))
      .sort((a, b) => b.score - a.score)
      .filter(({ score, item }) => score > 0 || Boolean(item.DOI || item.URL))
      .map(({ item }) => ({
        title: item.title?.[0] ?? '',
        authors: formatAuthorList(item.author ?? []),
        year: getCrossRefYear(item),
        source: item['container-title']?.[0] ?? item.publisher ?? '',
        doi: item.DOI,
        url: getAccessUrl(item),
        raw: item,
      }));
  } catch { return null; }
}

/**
 * Whether a DOI is registered with any agency (CrossRef, DataCite, mEDRA…),
 * asked of the doi.org handle service: null when it could not be checked.
 */
export async function isDoiRegistered(doi: string): Promise<boolean | null> {
  const url = `https://doi.org/api/handles/${encodeURIComponent(doi)}`;
  if (isSsrfBlocked(url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return false;
    if (!res.ok) return null;
    const json: { responseCode?: number } = await res.json();
    if (json.responseCode === 1) return true;
    if (json.responseCode === 100) return false;
    return null;
  } catch { return null; }
}

export async function searchCrossRefByBibliographicQuery(query: string): Promise<CrossRefSearchHit | null> {
  const matches = await fetchCrossRefBibliographicMatches(query, { rows: 5 });
  return matches[0] ?? null;
}

export interface UrlContentMetadata {
  title?: string;
  author?: string;
  date?: string;
  /** Last modification the source declares; not a publication date. */
  modifiedDate?: string;
  /** Where `date` came from, so the model can weigh it (e.g. a PDF's file creation date). */
  dateSource?: string;
  siteName?: string;
}

/** File name of a PDF URL, skipping generic endpoints such as /content or /download. */
function pdfTitleFromUrl(url: string): string {
  try {
    const segments = decodeURIComponent(new URL(url).pathname).split('/').filter(Boolean);
    return segments.filter(segment => !/^(content|download|pdf|file|view)$/i.test(segment)).pop() || url;
  } catch {
    return url;
  }
}

/** Ceilings for `full` reads, which callers page through instead of truncating. */
const FULL_PDF_MAX_PAGES = 300;
const FULL_TEXT_MAX_CHARS = 600_000;
/** Theses and scanned books routinely exceed 20 MB. */
export const PDF_MAX_BYTES = 100 * 1024 * 1024;

export interface FetchedUrlText {
  text: string;
  title: string;
  resolvedUrl: string;
  metadata?: UrlContentMetadata;
  /** Set for PDFs; with `full`, the text carries `[Página n]` markers. */
  pdfPageCount?: number;
}

/**
 * Fetches a public URL as text. By default the text is truncated for one-shot
 * use; `full` keeps the whole PDF (with page markers) or article for paging.
 */
export async function fetchUrlText(url: string, options: { full?: boolean } = {}): Promise<FetchedUrlText> {
  const cap = (text: string, defaultMax: number) => text.slice(0, options.full ? FULL_TEXT_MAX_CHARS : defaultMax);
  if (isSsrfBlocked(url)) throw new Error('URL bloqueada por politica de seguridad.');

  const doFetch = async (userAgent: string) => {
    return fetchPublicResource(url, {
      headers: { 'User-Agent': userAgent },
      timeoutMs: 20_000,
      // Repositories (Zenodo…) serve PDFs as a generic binary download.
      maxBytes: headers => /application\/(pdf|octet-stream)/.test((headers.get('content-type') ?? '').toLowerCase())
        ? PDF_MAX_BYTES
        : 1_250_000,
    });
  };

  let res = await doFetch('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/122.0.0.0');

  // Some sites refuse a browser User-Agent that lacks a browser's other headers
  // (Cloudflare challenges, Zenodo) but accept an honest client name.
  if (res.status === 403) {
    info(`fetchUrlText: HTTP 403 for ${url}, retrying with an honest User-Agent`);
    try { res = await doFetch('APA-Editor/1.0 (reference reader)'); } catch { /* usar respuesta original */ }
  }

  if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
  // Capturar la URL real después de todos los redirects.
  // Crítico cuando la URL de entrada es un proxy de Google Grounding:
  //   https://vertexaisearch.cloud.google.com/grounding-api-redirect/... → URL real
  const resolvedUrl = res.url;
  if (resolvedUrl !== url) {
    info(`fetchUrlText: redirect resuelto — de proxy Google a URL real: ${resolvedUrl}`);
  } else if (resolvedUrl.includes('vertexaisearch.cloud.google.com')) {
    warn(`fetchUrlText: resolvedUrl sigue siendo proxy de Google para ${url}`);
  }
  const contentType = res.headers.get('content-type') || '';
  const isPdf = contentType.toLowerCase().includes('application/pdf')
    || new TextDecoder().decode(res.bytes.subarray(0, 5)) === '%PDF-';
  if (isPdf) {
    const buffer = Buffer.from(res.bytes);
    const pdf = options.full
      ? await extractPdfPages(buffer, { maxPages: FULL_PDF_MAX_PAGES, maxChars: FULL_TEXT_MAX_CHARS, pageMarkers: true })
      : await extractPdfPages(buffer);
    const pdfMetadata: UrlContentMetadata = {
      // The PDF's Author/Title fields often name whoever typed the file, not the work's author.
      date: pdf.info?.created,
      modifiedDate: pdf.info?.modified,
      dateSource: pdf.info?.created ? 'fecha de creación del archivo PDF; puede diferir de la publicación' : undefined,
    };
    return { text: pdf.text, title: pdfTitleFromUrl(resolvedUrl || url), resolvedUrl, pdfPageCount: pdf.pageCount, metadata: pdfMetadata };
  }
  const html = new TextDecoder().decode(res.bytes);

  info(`fetchUrlText: content retrieved from ${url} (${html.length} chars)`);

  // Sanitize: remove hidden/invisible elements, comments, SVG, iframes etc.
  // This reduces HTML size significantly before Readability.
  const sanitizedHtml = sanitizeHtml(html);
  info(`fetchUrlText: after sanitize: ${sanitizedHtml.length} chars (removed ${html.length - sanitizedHtml.length})`);

  const declaredDates = extractHtmlDates(html);
  const metadata: UrlContentMetadata = {
    date: declaredDates.published,
    modifiedDate: declaredDates.modified,
    dateSource: declaredDates.published ? 'metadatos de la página' : undefined,
  };

  // Fast path: HTML very large even after sanitization → regex-based markdown extraction
  if (sanitizedHtml.length > 600_000) {
    warn(`fetchUrlText: HTML still too large after sanitize (${sanitizedHtml.length} chars), using regex markdown fallback for ${url}`);
    const md = htmlToMarkdown(sanitizedHtml);
    const text = stripInvisibleUnicode(md.text);
    return { text: cap(text, 12000), title: md.title || url, resolvedUrl, metadata };
  }

  // Try Readability for clean extraction
  try {
    const [{ JSDOM }, { Readability }] = await Promise.race([
      Promise.all([import('jsdom'), import('@mozilla/readability')]),
      // Cold jsdom/Readability imports can exceed 2.5s when the full Vitest
      // suite is loading modules. Keep a bounded fallback, but avoid turning
      // normal cold-start contention into regex-only extraction.
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Readability import timeout')), 10_000)),
    ]);
    const dom = new JSDOM(sanitizedHtml, { url });
    const doc = dom.window.document;
    metadata.title = (doc.querySelector('title')?.textContent?.trim() || doc.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim()) || undefined;
    metadata.author = (doc.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() || doc.querySelector('meta[property="article:author"]')?.getAttribute('content')?.trim()) || undefined;
    metadata.siteName = doc.querySelector('meta[property="og:site_name"]')?.getAttribute('content')?.trim() || undefined;

    const reader = new Readability(doc);
    const article = reader.parse();
    if (article?.textContent) {
      const text = stripInvisibleUnicode(normalizeWhitespace(article.textContent));
      return { text: cap(text, 12000), title: article.title || metadata.title || url, resolvedUrl, metadata };
    }
  } catch (e) {
    warn(`fetchUrlText: JSDOM/Readability failed for ${url}:`, e);
  }

  // Last resort: regex markdown extraction from sanitized HTML
  const md = htmlToMarkdown(sanitizedHtml);
  const text = stripInvisibleUnicode(md.text);
  return { text: cap(text, 8000), title: md.title || metadata.title || url, resolvedUrl, metadata };
}

let pdfJsModulePromise: Promise<any> | null = null;
let pdfJsStandardFontDataPath: string | null = null;

async function loadPdfJsModule(): Promise<any> {
  if (!pdfJsModulePromise) {
    // In Node.js environment with pdfjs-dist 5.x, we use the legacy build for better compatibility.
    // We don't set workerSrc and use disableWorker: true to run on the main thread,
    // avoiding module resolution issues with Turbopack/Next.js workers.
    pdfJsModulePromise = import('pdfjs-dist/legacy/build/pdf.mjs').catch((err) => {
      pdfJsModulePromise = null;
      throw err;
    });
  }
  return pdfJsModulePromise;
}

function resolvePdfJsStandardFontDataPath(): string {
  if (!pdfJsStandardFontDataPath) {
    try {
      // In Next.js/Turbopack, require.resolve("pdfjs-dist/package.json") can return 
      // virtual paths containing decorators like "[externals]". 
      // Using process.cwd() is more reliable for finding node_modules on disk.
      // pdfjs reads fonts in Node with fs.readFile, so this must be a plain
      // filesystem path (a file:// string fails); pdfjs requires it to end in "/".
      const fontsDir = path.resolve(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts").split(path.sep).join('/');
      pdfJsStandardFontDataPath = fontsDir.endsWith('/') ? fontsDir : `${fontsDir}/`;
    } catch {
      pdfJsStandardFontDataPath = "./node_modules/pdfjs-dist/standard_fonts/";
    }
  }
  return pdfJsStandardFontDataPath!;
}

/** An opened pdf.js document, for callers that need more than the plain text (layout, metadata). */
export async function openPdfDocument(buffer: Buffer): Promise<any> {
  const pdfjs = await loadPdfJsModule();
  return pdfjs.getDocument({
    data: new Uint8Array(buffer),
    disableWorker: true,
    standardFontDataUrl: resolvePdfJsStandardFontDataPath(),
    verbosity: pdfjs.VerbosityLevel?.ERRORS ?? 0,
  }).promise;
}

export async function extractPdfText(buffer: Buffer, maxPages = 20): Promise<string> {
  return (await extractPdfPages(buffer, { maxPages })).text;
}

export interface PdfInfo {
  created?: string;
  modified?: string;
}

/** Dates from the PDF's document information dictionary. */
async function readPdfInfo(pdf: any): Promise<PdfInfo | undefined> {
  try {
    const { info: documentInfo } = await pdf.getMetadata();
    return {
      created: parsePdfDate(documentInfo?.CreationDate),
      modified: parsePdfDate(documentInfo?.ModDate),
    };
  } catch {
    return undefined;
  }
}

/** PDF text plus the document's total page count; markers let readers cite pages. */
export async function extractPdfPages(
  buffer: Buffer,
  { maxPages = 20, maxChars = 15000, pageMarkers = false }: { maxPages?: number; maxChars?: number; pageMarkers?: boolean } = {},
): Promise<{ text: string; pageCount: number; info?: PdfInfo }> {
  try {
    const pdfjs = await loadPdfJsModule();
    const pdf = await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      disableWorker: true,
      standardFontDataUrl: resolvePdfJsStandardFontDataPath(),
      // Font-program warnings ("TT: undefined function") do not affect text extraction.
      verbosity: pdfjs.VerbosityLevel?.ERRORS ?? 0,
    }).promise;

    const parts: string[] = [];
    const numPages = Math.min(pdf.numPages, maxPages);

    for (let i = 1; i <= numPages; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item: any) => ("str" in item ? item.str : ""))
        .filter(Boolean)
        .join(" ");
      
      if (pageText) {
        parts.push(pageMarkers ? `[Página ${i}]\n${pageText}` : pageText);
      }
    }

    return { text: parts.join("\n\n").slice(0, maxChars), pageCount: pdf.numPages, info: await readPdfInfo(pdf) };
  } catch (error) {
    warn(`extractPdfText: error al procesar el PDF:`, error);
    throw new Error("Error interno al extraer el texto del PDF");
  }
}

// ── Google Search grounding ──────────────────────────────────────────────────

export interface WebSearchResult { text: string; sources: { title: string; uri: string }[]; }
const DEFAULT_WEB_SEARCH_MODELS: WebSearchModelId[] = [...WEB_SEARCH_MODEL_OPTIONS];
let geminiSearchCooldownUntil = 0;

export async function searchViaGeminiCli(query: string, preferredModel?: string): Promise<WebSearchResult> {
  const client = new GeminiCliClient({
    apiModelId: preferredModel || DEFAULT_WEB_SEARCH_PRIMARY_MODEL,
    enableGoogleSearch: true,
  });

  const stream = client.createMessage(
    'Eres un asistente de búsqueda e investigación. Responde con información precisa, actualizada y menciona las fuentes o enlaces si los hay.',
    [{ role: 'user', content: query }],
  );

  let text = '';
  for await (const chunk of stream) {
    if (chunk.type === 'text') {
      text += chunk.text || '';
    }
  }

  const urlRegex = /https?:\/\/[^\s\)\],"]+/g;
  const urls = Array.from(new Set(text.match(urlRegex) || []));
  const sources = urls.slice(0, 8).map(uri => {
    try {
      return { title: new URL(uri).hostname, uri };
    } catch {
      return { title: uri, uri };
    }
  });

  return { text, sources };
}

export async function webSearch(query: string, userApiKey?: string, preferredModel?: WebSearchModelId): Promise<WebSearchResult> {
  if (!query.trim()) throw new Error('La consulta de búsqueda no puede estar vacía.');
  if (geminiSearchCooldownUntil > Date.now()) throw new Error('Gemini Search cooldown activo por cuota agotada');
  const apiKeys = collectGeminiApiKeys(userApiKey || serverApiKey('GEMINI_SEARCH_API_KEY'), {} as NodeJS.ProcessEnv).slice(0, 1);
  if (apiKeys.length === 0) throw new Error('GEMINI_SEARCH_API_KEY no configurada para búsqueda');
  const authHeaders = parseGeminiAuth(apiKeys[0]!).headers;
  const models = preferredModel
    ? [preferredModel]
    : DEFAULT_WEB_SEARCH_MODELS.slice(0, 1);
  let lastError: unknown;
  for (const model of models) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ contents: [{ parts: [{ text: query }] }], tools: [{ google_search: {} }] }),
        signal: AbortSignal.timeout(40_000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const error = Object.assign(new Error(`Gemini Search ${res.status}${body ? `: ${body}` : ''}`), { status: res.status });
        if (isGeminiQuotaExceededError(error)) {
          const cooldownMs = Number(process.env.GEMINI_QUOTA_COOLDOWN_MS || 0);
          if (cooldownMs > 0) geminiSearchCooldownUntil = Date.now() + cooldownMs;
          throw new Error('Gemini Search sin cuota disponible');
        }
        throw error;
      }
      const json = await res.json();
      if (isServerKey(apiKeys[0])) {
        chargeRawUsage(model, json.usageMetadata);
        chargeSearch('gemini-grounding');
      }
      const text = json.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') || '';
      const sources = (json.candidates?.[0]?.groundingMetadata?.groundingChunks || [])
        .filter((c: any) => c.web?.uri)
        .map((c: any) => ({ title: c.web.title || '', uri: c.web.uri }))
        .slice(0, 8);
      return { text, sources };
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const name = error instanceof Error ? error.name : '';
      if (message.includes('sin cuota disponible')) throw error;
      if (!/timeout/i.test(message) && !/timeout/i.test(name)) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Realiza una búsqueda bibliográfica pública usando CrossRef.
 * Utilizado por searchService cuando el modo es 'public'.
 */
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

export function isGeminiQuotaExceededError(error: any): boolean {
  return error?.status === 429 && /quota|exceeded|billing|plan/i.test(error?.message || '');
}

export function isGeminiSearchCooldownActive(): boolean { return geminiSearchCooldownUntil > Date.now(); }
export function resetGeminiSearchCooldownForTests(): void { geminiSearchCooldownUntil = 0; }

// ── CrossRef rate-limit ──────────────────────────────────────────────────────
const CROSSREF_COOLDOWN_MS = 60_000;
let crossRefCooldownUntil = 0;
function isCrossRefCooldownActive(): boolean { return crossRefCooldownUntil > Date.now(); }
function activateCrossRefCooldown(): void { crossRefCooldownUntil = Date.now() + CROSSREF_COOLDOWN_MS; }

export async function verifyUrls(urls: string[]): Promise<any[]> {
  return Promise.all(urls.map(async url => {
    if (isSsrfBlocked(url)) return { url, alive: false, error: 'URL bloqueada por politica de seguridad' };
    try {
      let res = await fetchPublicResource(url, { method: 'HEAD', maxBytes: 0, timeoutMs: 5_000 });
      if (res.status === 405) {
        res = await fetchPublicResource(url, { method: 'GET', maxBytes: 0, timeoutMs: 5_000 });
      }
      return { url, alive: (res.status >= 200 && res.status < 400) || res.status === 403, status: res.status };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/unexpected EOF|socket hang up|ECONNRESET|network|fetch failed/i.test(message)) {
        return { url, alive: false, uncertain: true, error: 'No verificable automáticamente' };
      }
      return { url, alive: false };
    }
  }));
}
