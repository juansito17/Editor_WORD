/** Lee ancho y alto en píxeles de un buffer PNG o JPEG sin dependencias externas. */
export function getImageDimensions(buf: Buffer): { width: number; height: number } | null {
    try {
        // PNG: firma 8 bytes, luego chunk IHDR con width@16 height@20
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
            return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        }
        // JPEG: buscar marcador SOF (0xFF 0xC0/C1/C2) que contiene height y width
        if (buf[0] === 0xff && buf[1] === 0xd8) {
            let i = 2;
            while (i < buf.length - 8) {
                if (buf[i] !== 0xff) break;
                const marker = buf[i + 1];
                const len = buf.readUInt16BE(i + 2);
                if ((marker >= 0xc0 && marker <= 0xc3) || marker === 0xc9 || marker === 0xca) {
                    return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
                }
                i += 2 + len;
            }
        }
    } catch { /* ignorar */ }
    return null;
}
