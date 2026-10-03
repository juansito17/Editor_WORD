import { describe, expect, it } from 'vitest';
import {
    buildSrsTocEntries,
    computeHeadingNumbers,
    computeSrsStructure,
    getSrsBodyIndentTwips,
    getSrsHeadingLayout,
    getSrsHeadingLevel,
    isSrsHeadingNumbered,
} from '../src/lib/srsNumbering';

const h = (type: string, text: string, numbered?: boolean) => ({
    type,
    text,
    ...(numbered === false ? { metadata: { presentation: { numbered: false } } } : {}),
});

describe('srsNumbering', () => {
    it('numbers headings with multilevel counters and resets deeper levels', () => {
        const blocks = [
            h('Heading1', 'Introducción'),
            h('Heading2', 'Propósito'),
            h('Heading2', 'Alcance'),
            h('Heading3', 'Detalle'),
            h('Heading1', 'Descripción'),
            h('Heading2', 'Perspectiva'),
        ];
        const numbers = computeHeadingNumbers(blocks);
        expect([...numbers.values()]).toEqual(['1', '1.1', '1.2', '1.2.1', '2', '2.1']);
    });

    it('leaves unnumbered headings and the bibliography out of the counters', () => {
        const blocks = [
            h('Heading1', 'Ficha del documento', false),
            h('Heading1', 'Introducción'),
            h('Paragraph', 'texto'),
            { type: 'ReferenceHeading', text: 'Referencias' },
            h('Heading1', 'Anexos'),
        ];
        const { numbers, levels } = computeSrsStructure(blocks);
        expect(numbers.get(0)).toBeUndefined();
        expect(numbers.get(1)).toBe('1');
        expect(numbers.get(3)).toBeUndefined();
        expect(numbers.get(4)).toBe('2');
        expect(levels.get(3)).toBe(1);
        expect(isSrsHeadingNumbered(blocks[0])).toBe(false);
        expect(isSrsHeadingNumbered(blocks[3])).toBe(false);
    });

    it('reports a skipped level as 0, like an unstarted Word list level', () => {
        const numbers = computeHeadingNumbers([h('Heading1', 'A'), h('Heading3', 'C')]);
        expect(numbers.get(1)).toBe('1.0.1');
    });

    it('tracks the section depth of every block', () => {
        const { depths } = computeSrsStructure([
            { type: 'Paragraph', text: 'antes' },
            h('Heading1', 'A'),
            { type: 'Paragraph', text: 'bajo A' },
            h('Heading2', 'B'),
            { type: 'Paragraph', text: 'bajo B' },
        ]);
        expect(depths).toEqual([0, 1, 1, 2, 2]);
        expect(getSrsBodyIndentTwips(0)).toBe(0);
        expect(getSrsBodyIndentTwips(1)).toBe(360);
        expect(getSrsBodyIndentTwips(2)).toBe(600);
        expect(getSrsBodyIndentTwips(99)).toBeGreaterThan(600);
    });

    it('only recognizes Heading1-Heading5 (and ReferenceHeading as level 1)', () => {
        expect(getSrsHeadingLevel({ type: 'Heading5' })).toBe(5);
        expect(getSrsHeadingLevel({ type: 'Heading6' })).toBe(0);
        expect(getSrsHeadingLevel({ type: 'Paragraph' })).toBe(0);
        expect(getSrsHeadingLevel({ type: 'ReferenceHeading' })).toBe(1);
    });

    it('uses the template heading metrics', () => {
        expect(getSrsHeadingLayout(1)).toMatchObject({ fontSizePt: 16, numberAtTwips: 0, textAtTwips: 360 });
        expect(getSrsHeadingLayout(2)).toMatchObject({ fontSizePt: 14, numberAtTwips: 600, textAtTwips: 1320 });
        expect(getSrsHeadingLayout(3)).toMatchObject({ fontSizePt: 13, numberAtTwips: 1200, textAtTwips: 1920 });
    });

    it('lists levels 1-3 in the table of contents, with numbers only when numbered', () => {
        const entries = buildSrsTocEntries([
            h('Heading1', 'Ficha del documento', false),
            h('Heading1', 'Introducción'),
            h('Heading2', 'Propósito'),
            h('Heading3', 'Detalle'),
            h('Heading4', 'Muy profundo'),
        ]);
        expect(entries.map(entry => [entry.number, entry.text, entry.level])).toEqual([
            ['', 'Ficha del documento', 1],
            ['1', 'Introducción', 1],
            ['1.1', 'Propósito', 2],
            ['1.1.1', 'Detalle', 3],
        ]);
    });
});
