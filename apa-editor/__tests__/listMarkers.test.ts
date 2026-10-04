import { describe, expect, it } from 'vitest';
import { formatListNumber, getListItemLevel, isCustomListItem, resolveListMarkers } from '@/lib/listMarkers';

const item = (text: string, metadata?: Record<string, unknown>) => ({ type: 'ListItem', text, ...(metadata ? { metadata } : {}) });
const markersOf = (blocks: any[]) => [...resolveListMarkers(blocks).values()].map(entry => entry.marker);

describe('resolveListMarkers', () => {
    it('mantiene la viñeta simple histórica para ListItem sin metadata', () => {
        expect(markersOf([item('a'), item('b')])).toEqual(['•', '•']);
        expect(isCustomListItem(item('a'))).toBe(false);
    });

    it('numera listas ordenadas y reinicia la numeración tras otro bloque', () => {
        const blocks = [
            item('a', { ordered: true }), item('b', { ordered: true }),
            { type: 'Paragraph', text: 'corte' },
            item('c', { ordered: true }),
        ];
        expect(markersOf(blocks)).toEqual(['1.', '2.', '1.']);
    });

    it('anida por nivel: el nivel 1 usa letras y el 2 números romanos, y se reinicia al volver arriba', () => {
        const blocks = [
            item('1', { ordered: true }),
            item('1.a', { ordered: true, level: 1 }),
            item('1.b', { ordered: true, level: 1 }),
            item('1.b.i', { ordered: true, level: 2 }),
            item('2', { ordered: true }),
            item('2.a', { ordered: true, level: 1 }),
        ];
        expect(markersOf(blocks)).toEqual(['1.', 'a.', 'b.', 'i.', '2.', 'a.']);
        expect(getListItemLevel(blocks[3])).toBe(2);
    });

    it('respeta listStyle, start y restart', () => {
        const blocks = [
            item('x', { listStyle: 'upper-roman', start: 4 }),
            item('y', { listStyle: 'upper-roman' }),
            item('z', { listStyle: 'upper-roman', restart: true }),
            item('w', { listStyle: 'lower-alpha' }),
        ];
        expect(markersOf(blocks)).toEqual(['IV.', 'V.', 'I.', 'a.']);
    });

    it('usa viñetas distintas por nivel y limita la profundidad', () => {
        const blocks = [item('a'), item('b', { level: 1 }), item('c', { level: 2 }), item('d', { level: 99 })];
        expect(markersOf(blocks).slice(0, 3)).toEqual(['•', '◦', '▪']);
        expect(getListItemLevel(blocks[3])).toBe(8);
        expect(isCustomListItem(blocks[1])).toBe(true);
    });

    it('formatea letras más allá de z y romanos grandes', () => {
        expect(formatListNumber('lower-alpha', 27)).toBe('aa.');
        expect(formatListNumber('lower-roman', 1994)).toBe('mcmxciv.');
    });
});
