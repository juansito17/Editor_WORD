import { warn } from '@/lib/logger';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';

type ToolCallLike = {
    args: Record<string, unknown>;
};

type SendProgress = (data: object) => Promise<void>;

export async function runWebFetchTool(call: ToolCallLike, send: SendProgress, citationStyle?: CitationStyle): Promise<string> {
    const styleProfile = getCitationStyleProfile(normalizeCitationStyle(citationStyle));
    const rawUrl = String(call.args.url ?? '').trim();
    if (!rawUrl) return 'Parámetro url requerido.';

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
        const { fetchUrlText } = await import('@/lib/referenceTools');
        const fetched = await fetchUrlText(rawUrl);
        await send({ status: 'thinking' });
        if (!fetched.text.trim()) return `No se pudo extraer texto de ${rawUrl}.`;
        const excerpt = fetched.text.replace(/\s+/g, ' ').trim().slice(0, 6000);
        const metadataLines = [
            fetched.resolvedUrl && fetched.resolvedUrl !== rawUrl ? `URL resuelta: ${fetched.resolvedUrl}` : '',
            fetched.metadata?.author ? `Autor sugerido por metadatos: ${fetched.metadata.author}` : '',
            fetched.metadata?.date ? `Fecha sugerida por metadatos: ${fetched.metadata.date}` : '',
            fetched.metadata?.siteName ? `Sitio: ${fetched.metadata.siteName}` : '',
        ].filter(Boolean);
        return [
            `CONTENIDO DE ${rawUrl}:`,
            fetched.title ? `Título: ${fetched.title}` : '',
            ...metadataLines,
            metadataLines.length > 0 ? `Nota ${styleProfile.label}: usa estos metadatos solo si coinciden con el contenido; no inventes autor, fecha ni titulo si no aparecen con claridad.` : '',
            '',
            excerpt,
            excerpt.length >= 6000 ? '\n[...contenido truncado a 6000 caracteres]' : '',
        ].filter(value => value !== null && value !== undefined).join('\n');
    } catch (e) {
        await send({ status: 'thinking' });
        warn('web_fetch tool failed:', e);
        return `No se pudo recuperar el contenido de ${rawUrl}.`;
    }
}
