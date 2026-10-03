import { describe, expect, it } from 'vitest';
import { parsePipeTableRows } from '../src/lib/pipeTable';

describe('parsePipeTableRows', () => {
    it('parses a regular markdown table', () => {
        expect(parsePipeTableRows('| A | B |\n| --- | --- |\n| 1 | 2 |')).toEqual([
            ['A', 'B'],
            ['1', '2'],
        ]);
    });

    it('preserves empty cells instead of shifting values left or dropping the row', () => {
        const rows = parsePipeTableRows('| Fecha | Revisión | Autor |\n| --- | --- | --- |\n| 2026-01-01 |  | Ana |\n|  |  |  |');
        expect(rows).toEqual([
            ['Fecha', 'Revisión', 'Autor'],
            ['2026-01-01', '', 'Ana'],
            ['', '', ''],
        ]);
    });

    it('ignores extra trailing cells and rows without enough cells', () => {
        const rows = parsePipeTableRows('| A | B |\n| --- | --- |\n| 1 | 2 | 3 |\n| solo |');
        expect(rows).toEqual([
            ['A', 'B'],
            ['1', '2'],
        ]);
    });

    it('returns null when there is no separator row', () => {
        expect(parsePipeTableRows('| A | B |\n| 1 | 2 |')).toBeNull();
        expect(parsePipeTableRows('texto normal')).toBeNull();
    });
});
