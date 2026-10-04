import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { generateDocxBuffer } from '@/lib/docxGenerator';
import { LETTER_PAGE_GEOMETRY } from '@/lib/documentFormat';
import { resolveDocumentPageGeometry } from '@/lib/documentPageMetrics';
import {
    applyPageLayoutOverride,
    hasPageLayoutOverride,
    parseLengthInches,
    resolvePageBoxInches,
    resolvePageLayoutOverride,
    toDocxPageProperties,
} from '@/lib/pageLayout';

const withLayout = (layout: Record<string, unknown>, extra: Record<string, unknown> = {}) => [
    { type: 'TitlePage', metadata: { title: 'T', documentPresentation: { layout, ...extra } } },
    { type: 'Paragraph', text: 'Cuerpo de prueba para medir la página.' },
];

describe('resolvePageLayoutOverride', () => {
    it('sin claves no hay override y la geometría no cambia', () => {
        const override = resolvePageLayoutOverride({});
        expect(hasPageLayoutOverride(override)).toBe(false);
        expect(applyPageLayoutOverride(LETTER_PAGE_GEOMETRY, override)).toBe(LETTER_PAGE_GEOMETRY);
    });

    it('lee unidades: pulgadas, cm, mm y pt', () => {
        expect(parseLengthInches('2.54cm')).toBeCloseTo(1);
        expect(parseLengthInches('25.4mm')).toBeCloseTo(1);
        expect(parseLengthInches('72pt')).toBeCloseTo(1);
        expect(parseLengthInches(0.75)).toBe(0.75);
        expect(parseLengthInches('mucho')).toBeUndefined();
    });

    it('mantiene la clave histórica marginInches y permite márgenes por lado', () => {
        expect(resolvePageLayoutOverride({ marginInches: 0.75 }).margins).toEqual({ top: 0.75, right: 0.75, bottom: 0.75, left: 0.75 });
        expect(resolvePageLayoutOverride({ marginInches: 0.75, margins: { left: '3cm', top: 1.5 } }).margins).toMatchObject({
            top: 1.5, right: 0.75, bottom: 0.75,
        });
    });

    it('descarta márgenes y tamaños fuera de rango', () => {
        expect(resolvePageLayoutOverride({ margins: { top: 40 } }).margins).toBeUndefined();
        expect(resolvePageLayoutOverride({ pageSize: { widthIn: 1, heightIn: 1 } }).size).toBeUndefined();
        expect(resolvePageLayoutOverride({ pageSize: 'a4' }).size?.label).toBe('A4');
    });

    it('apaisado intercambia las dimensiones y escala la capacidad de texto', () => {
        const override = resolvePageLayoutOverride({ pageSize: 'a4', orientation: 'landscape', margins: { top: 1, right: 1, bottom: 1, left: 1 } });
        expect(resolvePageBoxInches({ widthIn: 8.5, heightIn: 11 }, override).widthIn).toBeGreaterThan(11);
        const geometry = applyPageLayoutOverride(LETTER_PAGE_GEOMETRY, override);
        expect(geometry.widthPx).toBeGreaterThan(geometry.heightPx);
        expect(geometry.charsPerLine).toBeGreaterThan(LETTER_PAGE_GEOMETRY.charsPerLine);
        expect(geometry.sizeLabel).toBe('A4');
    });

    it('toDocxPageProperties entrega el cuadro vertical y la orientación', () => {
        const props = toDocxPageProperties(resolvePageLayoutOverride({ pageSize: 'letter', orientation: 'landscape', marginInches: 0.5 }));
        expect(props.size).toEqual({ width: 12240, height: 15840, orientation: 'landscape' });
        expect(props.margin?.left).toBe(720);
    });
});

describe('página declarada en el documento', () => {
    it('Word exporta tamaño, orientación y márgenes declarados', async () => {
        const buffer = await generateDocxBuffer(withLayout({ pageSize: 'a4', orientation: 'landscape', margins: { top: 0.8, right: 0.9, bottom: 1, left: 1.1 } }) as any, undefined, { citationStyle: 'apa7' });
        const xml = await (await JSZip.loadAsync(buffer)).file('word/document.xml')!.async('string');
        expect(xml).toMatch(/<w:pgSz [^>]*w:orient="landscape"/);
        expect(xml).toMatch(/<w:pgSz [^>]*w:w="16838"/);
        expect(xml).toMatch(/<w:pgMar [^>]*w:top="1152"/);
        expect(xml).toMatch(/<w:pgMar [^>]*w:left="1584"/);
    });

    it('sin declaración conserva la página Carta con márgenes de una pulgada', async () => {
        const buffer = await generateDocxBuffer(withLayout({}) as any, undefined, { citationStyle: 'apa7' });
        const xml = await (await JSZip.loadAsync(buffer)).file('word/document.xml')!.async('string');
        expect(xml).toMatch(/<w:pgMar [^>]*w:top="1440"[^>]*w:right="1440"[^>]*w:bottom="1440"[^>]*w:left="1440"/);
        expect(xml).not.toMatch(/w:orient="landscape"/);
    });

    it('Word crea un pie de página solo cuando el documento declara su texto', async () => {
        const withFooter = await generateDocxBuffer(withLayout({}, { footer: { text: 'Confidencial' } }) as any, undefined, { citationStyle: 'apa7' });
        const zipWith = await JSZip.loadAsync(withFooter);
        const footerFiles = Object.keys(zipWith.files).filter(name => /^word\/footer\d*\.xml$/.test(name));
        expect(footerFiles.length).toBeGreaterThan(0);
        expect(await zipWith.file(footerFiles[0])!.async('string')).toContain('Confidencial');

        const without = await JSZip.loadAsync(await generateDocxBuffer(withLayout({}) as any, undefined, { citationStyle: 'apa7' }));
        expect(Object.keys(without.files).some(name => /^word\/footer\d*\.xml$/.test(name))).toBe(false);
    });

    it('las métricas que ve la IA usan la misma página declarada', () => {
        const base = resolveDocumentPageGeometry(withLayout({}), 'apa7');
        const landscape = resolveDocumentPageGeometry(withLayout({ pageSize: 'a4', orientation: 'landscape' }), 'apa7');
        expect(base.widthPx).toBe(816);
        expect(landscape.widthPx).toBeGreaterThan(landscape.heightPx);
        // el SRS conserva la página de su plantilla
        expect(resolveDocumentPageGeometry(withLayout({ pageSize: 'letter' }), 'ieee830').sizeLabel).toBe('A4');
    });
});

describe('página por defecto del Word exportado', () => {
    const pgSz = async (citationStyle: 'apa7' | 'ieee', documentFormat?: 'ieee830') => {
        const buffer = await generateDocxBuffer([{ type: 'Paragraph', text: 'x' }] as any, undefined, { citationStyle, ...(documentFormat ? { documentFormat } : {}) });
        return (await (await JSZip.loadAsync(buffer)).file('word/document.xml')!.async('string')).match(/<w:pgSz [^>]*\/>/)?.[0];
    };

    it('APA e IEEE se exportan en Carta (8,5 × 11 in), la página que muestra el Canvas, y no en A4', async () => {
        for (const style of ['apa7', 'ieee'] as const) {
            const tag = await pgSz(style);
            expect(tag).toContain('w:w="12240"');
            expect(tag).toContain('w:h="15840"');
            expect(tag).toContain('w:orient="portrait"');
        }
    });

    it('el SRS conserva el A4 de su plantilla', async () => {
        expect(await pgSz('apa7', 'ieee830')).toContain('w:w="11906"');
    });
});
