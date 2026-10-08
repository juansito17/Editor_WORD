type ImageDimensions = { width: number; height: number };

const readUInt16BE = (buf: Uint8Array, offset: number) => (buf[offset] << 8) | buf[offset + 1];
const readUInt32BE = (buf: Uint8Array, offset: number) =>
    ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;

/** Lee ancho y alto en píxeles de un buffer PNG o JPEG sin dependencias externas. */
export function getImageDimensions(buf: Uint8Array): ImageDimensions | null {
    try {
        // PNG: firma 8 bytes, luego chunk IHDR con width@16 height@20
        if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
            return { width: readUInt32BE(buf, 16), height: readUInt32BE(buf, 20) };
        }
        // JPEG: buscar marcador SOF (0xFF 0xC0/C1/C2) que contiene height y width
        if (buf[0] === 0xff && buf[1] === 0xd8) {
            let i = 2;
            while (i < buf.length - 8) {
                if (buf[i] !== 0xff) break;
                const marker = buf[i + 1];
                const len = readUInt16BE(buf, i + 2);
                if ((marker >= 0xc0 && marker <= 0xc3) || marker === 0xc9 || marker === 0xca) {
                    return { width: readUInt16BE(buf, i + 7), height: readUInt16BE(buf, i + 5) };
                }
                i += 2 + len;
            }
        }
    } catch { /* ignorar */ }
    return null;
}

// Basta con el inicio del archivo: la cabecera PNG o el SOF de un JPEG (tras EXIF/ICC).
const DATA_URL_PREFIX_CHARS = 256 * 1024;
const dataUrlDimensionsCache = new Map<string, ImageDimensions | null>();

/** Dimensiones de una imagen incrustada como data URL base64; null si no se pueden leer. */
export function getDataUrlImageDimensions(src: unknown): ImageDimensions | null {
    if (typeof src !== 'string' || !src.startsWith('data:image/')) return null;
    const cached = dataUrlDimensionsCache.get(src);
    if (cached !== undefined) return cached;
    let dimensions: ImageDimensions | null = null;
    const commaIndex = src.indexOf(',');
    if (commaIndex > 0 && src.slice(0, commaIndex).endsWith(';base64')) {
        try {
            const payload = src.slice(commaIndex + 1, commaIndex + 1 + DATA_URL_PREFIX_CHARS);
            const binary = atob(payload.slice(0, payload.length - (payload.length % 4)));
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            const parsed = getImageDimensions(bytes);
            if (parsed && parsed.width > 0 && parsed.height > 0) dimensions = parsed;
        } catch { /* ignorar */ }
    }
    if (dataUrlDimensionsCache.size >= 200) dataUrlDimensionsCache.clear();
    dataUrlDimensionsCache.set(src, dimensions);
    return dimensions;
}
