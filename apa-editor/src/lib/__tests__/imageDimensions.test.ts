/**
 * Tests para imageDimensions.ts: lectura de dimensiones desde buffers y data URLs.
 */
import { describe, it, expect } from 'vitest';
import { getDataUrlImageDimensions, getImageDimensions } from '../imageDimensions';

// PNG 1x1 real.
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function pngHeader(width: number, height: number): Uint8Array {
    const buf = new Uint8Array(24);
    buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(buf.buffer).setUint32(16, width);
    new DataView(buf.buffer).setUint32(20, height);
    return buf;
}

describe('getImageDimensions', () => {
    it('lee PNG desde Uint8Array y Buffer', () => {
        expect(getImageDimensions(pngHeader(1200, 675))).toEqual({ width: 1200, height: 675 });
        expect(getImageDimensions(Buffer.from(PNG_1X1, 'base64'))).toEqual({ width: 1, height: 1 });
    });

    it('lee el SOF de un JPEG tras un segmento APP0', () => {
        const jpeg = new Uint8Array([
            0xff, 0xd8,
            0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
            0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03,
        ]);
        expect(getImageDimensions(jpeg)).toEqual({ width: 640, height: 480 });
    });
});

describe('getDataUrlImageDimensions', () => {
    it('lee data URLs base64 de imágenes', () => {
        const header = Buffer.from(pngHeader(800, 450)).toString('base64');
        expect(getDataUrlImageDimensions(`data:image/png;base64,${header}`)).toEqual({ width: 800, height: 450 });
        expect(getDataUrlImageDimensions(`data:image/png;base64,${PNG_1X1}`)).toEqual({ width: 1, height: 1 });
    });

    it('devuelve null para rutas, valores no string o datos ilegibles', () => {
        expect(getDataUrlImageDimensions('/api/media?id=abc')).toBeNull();
        expect(getDataUrlImageDimensions(null)).toBeNull();
        expect(getDataUrlImageDimensions('data:image/png;base64,AAAA')).toBeNull();
        expect(getDataUrlImageDimensions('data:image/svg+xml,<svg/>')).toBeNull();
    });
});
