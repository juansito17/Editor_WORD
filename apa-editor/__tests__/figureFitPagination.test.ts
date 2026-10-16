import { describe, expect, it } from 'vitest';
import { collectFigureFitScales, paginateDocumentPages, withFigureFitScales } from '../src/app/editor/pageHelpers';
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
});
