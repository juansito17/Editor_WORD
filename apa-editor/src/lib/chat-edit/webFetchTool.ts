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
const fetchCache = new Map<string, { fetched: FetchedUrlText; at: number }>();

async function fetchFullText(url: string): Promise<FetchedUrlText> {
    const cached = fetchCache.get(url);
    if (cached && Date.now() - cached.at < FETCH_CACHE_TTL_MS) return cached.fetched;
    const { fetchUrlText } = await import('@/lib/referenceTools');
    const fetched = await fetchUrlText(url, { full: true });
    fetchCache.delete(url);
    fetchCache.set(url, { fetched, at: Date.now() });
    while (fetchCache.size > FETCH_CACHE_MAX_ENTRIES) fetchCache.delete(fetchCache.keys().next().value!);
    return fetched;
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
    if (!rawUrl) return 'Parámetro url requerido.';
    const requestedPart = Math.max(1, Math.floor(Number(call.args.part ?? 1)) || 1);

    let parsedUrl: URL;
    try {
        parsedUrl = new URL(rawUrl);
    } catch {
        return `URL inválida: ${rawUrl}`;
    }
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
        return `Protocolo no permitido: ${parsedUrl.protocol}. Solo http y https.`;
    }
    const hostname = parsedUrl.hostname.toLowerCase();
    const isPrivate = /^(localhost|127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::1|0\.0\.0\.0)/.test(hostname);
    if (isPrivate) return `Acceso a host privado bloqueado: ${hostname}`;

    await send({ status: 'searching' });
    try {
        const fetched = await fetchFullText(rawUrl);
        await send({ status: 'thinking' });
        const text = fetched.text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
        if (!text) return `No se pudo extraer texto de ${rawUrl}.`;

        const parts = splitIntoParts(text);
        if (requestedPart > parts.length) {
            return `${rawUrl} solo tiene ${parts.length} parte(s); pediste la parte ${requestedPart}.`;
        }
        const index = requestedPart - 1;
        const isPdf = fetched.pdfPageCount !== undefined;
        const span = isPdf ? pageSpan(parts, index) : '';
        const metadataLines = index > 0 ? [] : [
            fetched.resolvedUrl && fetched.resolvedUrl !== rawUrl ? `URL resuelta: ${fetched.resolvedUrl}` : '',
            isPdf ? `Documento PDF de ${fetched.pdfPageCount} páginas; el texto marca cada página con [Página n] para citar páginas exactas.` : '',
            fetched.metadata?.author ? `Autor sugerido por metadatos: ${fetched.metadata.author}` : '',
            fetched.metadata?.date ? `Fecha sugerida por metadatos: ${fetched.metadata.date}` : '',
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
        warn('web_fetch tool failed:', e);
        return `No se pudo recuperar el contenido de ${rawUrl}.`;
    }
}
