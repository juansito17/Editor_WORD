import { warn } from '@/lib/logger';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';
import type { FetchedUrlText } from '@/lib/referenceTools';

type ToolCallLike = {
    args: Record<string, unknown>;
};

type SendProgress = (data: object) => Promise<void>;

/** Characters per part; fits the web_fetch result guard with room for the header. */
export const WEB_FETCH_PART_CHARS = 8000;

/** Reading a long source takes several calls; each part must not download the file again. */
const FETCH_CACHE_TTL_MS = 15 * 60 * 1000;
const FETCH_CACHE_MAX_ENTRIES = 20;
/** `openAccessUrl` is set when the original site refused and an open copy was read instead. */
type FullText = { fetched: FetchedUrlText; openAccessUrl?: string };
const fetchCache = new Map<string, { result: FullText; at: number }>();

/** DOI inside a publisher or doi.org URL, without view suffixes such as /full or /pdf. */
export function doiFromUrl(url: string): string | null {
    let decoded = url;
    try { decoded = decodeURIComponent(url); } catch { /* keep the raw url */ }
    const match = decoded.match(/10\.\d{4,9}\/[^\s?#"<>]+/);
    if (!match) return null;
    return match[0].replace(/\/(full|abstract|pdf|epdf|html)$/i, '').replace(/\.pdf$/i, '').replace(/[.,;)\]]+$/, '');
}

/** Pages shorter than this are script shells or paywalls, not the work's text. */
const MIN_READABLE_CHARS = 400;

async function fetchJson(url: string): Promise<any> {
    const { fetchPublicResource } = await import('@/lib/networkSecurity');
    const res = await fetchPublicResource(url, { timeoutMs: 10_000, maxBytes: 2_000_000, headers: { Accept: 'application/json', 'User-Agent': 'APA-Editor/1.0 (reference reader)' } });
    return res.status === 200 ? JSON.parse(new TextDecoder().decode(res.bytes)) : null;
}

/** A Zenodo record page lists its files; its PDF is what holds the text. */
async function zenodoPdf(url: string): Promise<string | null> {
    const id = url.match(/zenodo\.org\/(?:record|records)\/(\d+)/)?.[1];
    if (!id) return null;
    const record = await fetchJson(`https://zenodo.org/api/records/${id}`).catch(() => null);
    const files: any[] = Array.isArray(record?.files) ? record.files : [];
    const pdf = files.find(file => /\.pdf$/i.test(String(file?.key ?? ''))) ?? files[0];
    return typeof pdf?.links?.self === 'string' ? pdf.links.self : null;
}

/**
 * Open-access copies of a DOI (arXiv, Zenodo, PubMed Central, repositories…)
 * known to OpenAlex and Semantic Scholar, direct PDFs first.
 */
export async function openAccessCandidates(doi: string, blockedHost: string): Promise<string[]> {
    const [work, paper] = await Promise.all([
        fetchJson(`https://api.openalex.org/works/doi:${encodeURI(doi)}`).catch(() => null),
        fetchJson(`https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURI(doi)}?fields=openAccessPdf,externalIds`).catch(() => null),
    ]);
    const locations = [work?.best_oa_location, ...(Array.isArray(work?.locations) ? work.locations : [])].filter(location => location?.is_oa);
    const arxiv = typeof paper?.externalIds?.ArXiv === 'string' ? `https://arxiv.org/pdf/${paper.externalIds.ArXiv}` : undefined;
    const ordered = [
        arxiv,
        ...locations.map(location => location.pdf_url),
        paper?.openAccessPdf?.url,
        work?.open_access?.oa_url,
        ...locations.map(location => location.landing_page_url),
    ];
    const urls: string[] = [];
    for (const value of ordered) {
        if (typeof value !== 'string' || !/^https?:\/\//.test(value)) continue;
        let host = '';
        try { host = new URL(value).hostname.replace(/^www\./, ''); } catch { continue; }
        // doi.org only redirects back to the publisher that refused.
        if (host === blockedHost.replace(/^www\./, '') || host === 'doi.org' || host === 'dx.doi.org') continue;
        const direct = (await zenodoPdf(value)) ?? value;
        if (!urls.includes(direct)) urls.push(direct);
    }
    return urls.slice(0, 4);
}

async function fetchFullText(url: string): Promise<FullText> {
    const cached = fetchCache.get(url);
    if (cached && Date.now() - cached.at < FETCH_CACHE_TTL_MS) return cached.result;
    const { fetchUrlText } = await import('@/lib/referenceTools');
    let result: FullText;
    let direct: FetchedUrlText | null = null;
    let error: unknown = null;
    try {
        direct = await fetchUrlText(url, { full: true });
    } catch (fetchError) {
        error = fetchError;
    }
    // Publishers often refuse automated readers or serve a script shell; an
    // open copy of the same work may exist.
    const doi = doiFromUrl(direct?.resolvedUrl || url) ?? doiFromUrl(url);
    if (direct && (direct.text.trim().length >= MIN_READABLE_CHARS || !doi)) {
        result = { fetched: direct };
    } else {
        if (!doi) throw error;
        let candidates: string[] = [];
        try { candidates = await openAccessCandidates(doi, new URL(direct?.resolvedUrl || url).hostname); } catch { /* no fallback */ }
        let fallback: FullText | null = null;
        for (const candidate of candidates) {
            try {
                const fetched = await fetchUrlText(candidate, { full: true });
                if (fetched.text.trim().length >= MIN_READABLE_CHARS) { fallback = { fetched, openAccessUrl: candidate }; break; }
            } catch { /* try the next copy */ }
        }
        if (fallback) result = fallback;
        else if (direct) result = { fetched: direct };
        else throw error;
    }
    fetchCache.delete(url);
    fetchCache.set(url, { result, at: Date.now() });
    while (fetchCache.size > FETCH_CACHE_MAX_ENTRIES) fetchCache.delete(fetchCache.keys().next().value!);
    return result;
}

/** Explains a failed read so the model moves on instead of retrying the same URL. */
function fetchFailureMessage(url: string, error: unknown): string {
    const status = Number(String((error as Error)?.message ?? '').match(/HTTP (\d{3})/)?.[1]);
    // By name: importing networkSecurity here would load undici eagerly.
    const sizeLimit = (error as Error)?.name === 'ResponseSizeLimitError' ? Number((error as { limit?: number }).limit) || 0 : 0;
    const reason = sizeLimit
        ? `el archivo supera el límite de ${Math.round(sizeLimit / 1024 / 1024)} MB`
        : status === 401 || status === 403
        ? `el sitio respondió HTTP ${status}: bloquea lectores automáticos`
        : status === 404 || status === 410
            ? `la página no existe (HTTP ${status})`
            : status === 429
                ? 'el sitio limitó las peticiones (HTTP 429)'
                : status ? `el sitio respondió HTTP ${status}` : 'no hubo respuesta legible';
    const openAccessNote = doiFromUrl(url) ? ' No se encontró una copia de acceso abierto por DOI.' : '';
    return `Error: no se pudo leer ${url} (${reason}).${openAccessNote} `
        + 'No reintentes esta URL: busca otra versión del mismo trabajo (arXiv, PubMed Central, repositorio institucional o la página del autor) o sigue con los datos que ya tienes.';
}

/** Splits text into parts of about `size` characters, cutting at paragraph or word boundaries. */
export function splitIntoParts(text: string, size = WEB_FETCH_PART_CHARS): string[] {
    const parts: string[] = [];
    let start = 0;
    while (start < text.length) {
        let end = Math.min(start + size, text.length);
        if (end < text.length) {
            const window = text.slice(start + Math.floor(size * 0.6), end);
            const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf(' '));
            if (cut > 0) end = start + Math.floor(size * 0.6) + cut + 1;
        }
        const part = text.slice(start, end).trim();
        if (part) parts.push(part);
        start = end;
    }
    return parts;
}

/** PDF page span of a part, from the `[Página n]` markers up to and inside it. */
function pageSpan(parts: string[], index: number): string {
    const markers = (text: string) => [...text.matchAll(/\[Página (\d+)\]/g)].map(match => Number(match[1]));
    const inside = markers(parts[index]);
    const before = parts.slice(0, index).flatMap(markers);
    const first = parts[index].trimStart().startsWith('[Página') ? inside[0] : before.at(-1) ?? inside[0];
    const last = inside.at(-1) ?? first;
    if (!first) return '';
    return first === last ? `página ${first}` : `páginas ${first}–${last}`;
}

export async function runWebFetchTool(call: ToolCallLike, send: SendProgress, citationStyle?: CitationStyle): Promise<string> {
    const styleProfile = getCitationStyleProfile(normalizeCitationStyle(citationStyle));
    const rawUrl = String(call.args.url ?? '').trim();
    if (!rawUrl) return 'Error: parámetro url requerido.';
    const requestedPart = Math.max(1, Math.floor(Number(call.args.part ?? 1)) || 1);

    let parsedUrl: URL;
    try {
        parsedUrl = new URL(rawUrl);
    } catch {
        return `Error: URL inválida: ${rawUrl}`;
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        return `Error: protocolo no permitido: ${parsedUrl.protocol}. Solo http y https.`;
    }
    const hostname = parsedUrl.hostname.toLowerCase();
    const isPrivate = /^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1|0\.0\.0\.0)/.test(hostname);
    if (isPrivate) return `Error: acceso a host privado bloqueado: ${hostname}`;

    await send({ status: 'searching' });
    try {
        const { fetched, openAccessUrl } = await fetchFullText(rawUrl);
        await send({ status: 'thinking' });
        const text = fetched.text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
        if (!text) return `Error: no se pudo extraer texto de ${rawUrl}. No la reintentes; busca otra copia de la fuente.`;

        const parts = splitIntoParts(text);
        if (requestedPart > parts.length) {
            return `Error: ${rawUrl} solo tiene ${parts.length} parte(s); pediste la parte ${requestedPart}.`;
        }
        const index = requestedPart - 1;
        const isPdf = fetched.pdfPageCount !== undefined;
        const span = isPdf ? pageSpan(parts, index) : '';
        const metadataLines = index > 0 ? [] : [
            openAccessUrl ? `El sitio original no permitió la lectura; este es el texto de la copia de acceso abierto ${openAccessUrl} (mismo DOI). Para las demás partes usa la misma url original.` : '',
            fetched.resolvedUrl && fetched.resolvedUrl !== rawUrl ? `URL resuelta: ${fetched.resolvedUrl}` : '',
            isPdf ? `Documento PDF de ${fetched.pdfPageCount} páginas; el texto marca cada página con [Página n] para citar páginas exactas.` : '',
            fetched.metadata?.author ? `Autor sugerido por metadatos: ${fetched.metadata.author}` : '',
            fetched.metadata?.date ? `Fecha sugerida por metadatos: ${fetched.metadata.date}${fetched.metadata.dateSource ? ` (${fetched.metadata.dateSource})` : ''}` : '',
            fetched.metadata?.modifiedDate ? `Última modificación declarada: ${fetched.metadata.modifiedDate}` : '',
            fetched.metadata?.siteName ? `Sitio: ${fetched.metadata.siteName}` : '',
        ].filter(Boolean);
        const remaining = parts.length - requestedPart;
        return [
            `CONTENIDO DE ${rawUrl} (parte ${requestedPart} de ${parts.length}${span ? `, ${span}` : ''}):`,
            index === 0 && fetched.title ? `Título: ${fetched.title}` : '',
            ...metadataLines,
            metadataLines.length > 0 ? `Nota ${styleProfile.label}: usa estos metadatos solo si coinciden con el contenido; no inventes autor, fecha ni titulo si no aparecen con claridad.` : '',
            `\n${parts[index]}`,
            remaining > 0
                ? `\n[Quedan ${remaining} parte(s). Para seguir leyendo llama web_fetch con la misma url y part=${requestedPart + 1}. Lee solo las partes que necesites: en un artículo, la introducción, los métodos o los resultados según lo que busques.]`
                : '',
        ].filter(Boolean).join('\n');
    } catch (e) {
        await send({ status: 'thinking' });
        warn(`web_fetch tool failed: ${(e as Error)?.message ?? e}`);
        return fetchFailureMessage(rawUrl, e);
    }
}
