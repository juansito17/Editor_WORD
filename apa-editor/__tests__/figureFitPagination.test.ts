import { describe, expect, it } from 'vitest';
import { collectFigureFitScales, paginateDocumentPages, sliceTocEntries, withFigureFitScales } from '../src/app/editor/pageHelpers';
import { LETTER_PAGE_GEOMETRY } from '@/lib/documentFormat';

// Letter page: 864 px of content height.
const figure = { type: 'Figure', metadata: { src: 'data:image/png;base64,AAAA' } };
const paginate = (blocks: any[], heights: number[], figureImageHeights: number[]) =>
    paginateDocumentPages(blocks, heights, { geometry: LETTER_PAGE_GEOMETRY, figureImageHeights });

describe('figura reducida para caber en su página', () => {
    it('una figura algo más alta que el espacio libre se reduce y se queda en la página', () => {
        // 300 px de texto dejan 564 px; la figura mide 640 (600 de imagen): sobran 76 px, escala ≈ 0.87.
        const pages = paginate([{ type: 'Paragraph', text: 'x' }, figure], [300, 640], [0, 600]);
        expect(pages).toHaveLength(1);
        const fitted = pages[0].blocks[1];
        expect(fitted._fitScale).toBeGreaterThanOrEqual(0.8);
        expect(fitted._fitScale).toBeLessThan(0.875);
        expect(300 + fitted._splitHeight).toBeLessThanOrEqual(864);
        expect(collectFigureFitScales(pages)).toEqual({ 1: fitted._fitScale });
    });

    it('si tendría que reducirse por debajo del 80 % pasa entera a la página siguiente', () => {
        const pages = paginate([{ type: 'Paragraph', text: 'x' }, figure], [500, 640], [0, 600]);
        expect(pages).toHaveLength(2);
        expect(pages[1].blocks[0]._fitScale).toBeUndefined();
    });

    it('sin la altura medida de la imagen no se reduce', () => {
        const pages = paginate([{ type: 'Paragraph', text: 'x' }, figure], [300, 640], []);
        expect(pages).toHaveLength(2);
    });

    it('la exportación recibe la escala y descarta una anterior', () => {
        const stale = { ...figure, metadata: { ...figure.metadata, fitScale: 0.9 } };
        const [p, scaled, cleared] = withFigureFitScales([{ type: 'Paragraph', text: 'x' }, figure, stale], { 1: 0.85 });
        expect(p).toEqual({ type: 'Paragraph', text: 'x' });
        expect(scaled.metadata.fitScale).toBe(0.85);
        expect(cleared.metadata.fitScale).toBeUndefined();
    });

    it('una figura sola más alta que la página se reduce a la página', () => {
        // 900 px (860 de imagen) frente a 864: sobran 36 px, escala ≈ 0.957.
        const pages = paginate([figure], [900], [860]);
        expect(pages).toHaveLength(1);
        expect(pages[0].blocks[0]._fitScale).toBeGreaterThan(0.95);
        expect(pages[0].blocks[0]._splitHeight).toBeLessThanOrEqual(864);
    });
});

describe('índice más largo que una página', () => {
    const toc = { type: 'TableOfContents' };
    const entries = Array.from({ length: 60 }, (_, i) => i);

    it('continúa en la página siguiente y cada parte muestra sus entradas', () => {
        const pages = paginate([toc, { type: 'Paragraph', text: 'x' }], [1200, 20], []);
        const parts = pages.filter(page => page.blocks.some(b => b.type === 'TableOfContents'));
        expect(parts).toHaveLength(2);
        const [first, second] = parts.map(page => page.blocks[0]);
        expect(first._isContinuation).toBe(false);
        expect(second._isContinuation).toBe(true);
        const shown = [...sliceTocEntries(first, entries), ...sliceTocEntries(second, entries)];
        expect(shown).toEqual(entries);
        // Cada parte cabe: su parte proporcional de 1200 px no pasa de la página.
        expect(sliceTocEntries(first, entries).length * (1200 / 60)).toBeLessThanOrEqual(864);
        expect(pages[pages.length - 1].blocks[0].type).toBe('Paragraph');
    });

    it('un índice que cabe no se parte', () => {
        const pages = paginate([toc], [800], []);
        expect(pages[0].blocks[0]).toBe(toc);
        expect(sliceTocEntries(toc, entries)).toBe(entries);
    });
});
