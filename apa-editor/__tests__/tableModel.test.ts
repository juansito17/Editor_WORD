import { describe, expect, it } from 'vitest';
import { getHeaderRowCount, resolveTableLayout, splitTablePresentation } from '@/lib/tableModel';

const table = (text: string, tablePresentation?: Record<string, unknown>) => ({
    type: 'Table',
    text,
    ...(tablePresentation ? { metadata: { presentation: { table: tablePresentation } } } : {}),
});

const TEXT = [
    '| Grupo | Q1 | Q2 | Total |',
    '| --- | --- | --- | --- |',
    '| A | 1 | 2 | 3 |',
    '| B | 4 | 5 | 9 |',
].join('\n');

describe('resolveTableLayout', () => {
    it('devuelve null si el texto no es una tabla', () => {
        expect(resolveTableLayout({ type: 'Table', text: 'solo texto' })).toBeNull();
    });

    it('sin metadata devuelve una celda por posición, sin combinaciones y una fila de encabezado', () => {
        const layout = resolveTableLayout(table(TEXT))!;
        expect(layout.rowCount).toBe(3);
        expect(layout.columnCount).toBe(4);
        expect(layout.rows.every(row => row.every(cell => cell.colSpan === 1 && cell.rowSpan === 1))).toBe(true);
        expect(getHeaderRowCount(layout)).toBe(1);
        expect(layout.rows[1].map(cell => cell.text)).toEqual(['A', '1', '2', '3']);
    });

    it('combina celdas: el ancla conserva el texto y las cubiertas desaparecen', () => {
        const layout = resolveTableLayout(table(TEXT, { merges: [{ row: 0, col: 1, colSpan: 2 }, { row: 1, col: 0, rowSpan: 2 }] }))!;
        expect(layout.rows[0].map(cell => [cell.text, cell.colSpan])).toEqual([['Grupo', 1], ['Q1', 2], ['Total', 1]]);
        expect(layout.rows[1][0]).toMatchObject({ text: 'A', rowSpan: 2 });
        // la fila 2 pierde su primera celda: la cubre el rowSpan de "A"
        expect(layout.rows[2].map(cell => cell.col)).toEqual([1, 2, 3]);
    });

    it('recorta combinaciones que se salen de la tabla y descarta las inválidas', () => {
        const layout = resolveTableLayout(table(TEXT, { merges: [{ row: 0, col: 2, colSpan: 99 }, { row: 40, col: 0, colSpan: 2 }, { row: 0, col: 0 }] }))!;
        expect(layout.rows[0].find(cell => cell.col === 2)?.colSpan).toBe(2);
        expect(layout.rows[0]).toHaveLength(3);
    });

    it('una combinación no puede pisar celdas ya cubiertas por otra', () => {
        const layout = resolveTableLayout(table(TEXT, { merges: [{ row: 0, col: 0, colSpan: 2 }, { row: 0, col: 1, colSpan: 2 }] }))!;
        const covered = layout.rows[0].map(cell => [cell.col, cell.colSpan]);
        // la segunda combinación queda anulada porque su ancla está cubierta
        expect(covered).toEqual([[0, 2], [2, 1], [3, 1]]);
    });

    it('aplica estilo por celda, alineación por columna y headerRows', () => {
        const layout = resolveTableLayout(table(TEXT, {
            align: ['left', 'right', 'right', 'right'],
            headerRows: 2,
            cells: [{ row: 2, col: 3, bold: true, fill: '#fc0', align: 'center' }],
            widths: [2, 1, 1, 1],
        }))!;
        expect(layout.rows[1][1].align).toBe('right');
        expect(layout.rows[2][3]).toMatchObject({ bold: true, fill: 'FFCC00', align: 'center' });
        expect(layout.widths).toEqual([2, 1, 1, 1]);
        expect(getHeaderRowCount(layout)).toBe(2);
    });

    it('ignora widths que no coinciden con el número de columnas', () => {
        expect(resolveTableLayout(table(TEXT, { widths: [1, 2] }))!.widths).toEqual([]);
    });
});

describe('splitTablePresentation', () => {
    const metadata = {
        presentation: {
            table: {
                merges: [{ row: 0, col: 1, colSpan: 2 }, { row: 1, col: 0, rowSpan: 3 }, { row: 4, col: 0, colSpan: 2 }],
                cells: [{ row: 1, col: 1, bold: true }, { row: 5, col: 2, fill: 'FF0000' }],
            },
        },
    };

    it('reparte las decoraciones entre las dos partes y repite las del encabezado', () => {
        // 1 fila de encabezado + 2 filas de datos en la primera parte
        const [first, second] = splitTablePresentation(metadata, 1, 2) as any;
        expect(first.presentation.table.merges).toEqual([
            { row: 0, col: 1, colSpan: 2 },
            { row: 1, col: 0, rowSpan: 2 },
        ]);
        expect(first.presentation.table.cells).toEqual([{ row: 1, col: 1, bold: true }]);
        expect(second.presentation.table.merges).toEqual([
            { row: 0, col: 1, colSpan: 2 },
            { row: 2, col: 0, colSpan: 2 },
        ]);
        expect(second.presentation.table.cells).toEqual([{ row: 3, col: 2, fill: 'FF0000' }]);
    });

    it('no toca metadata sin merges ni cells', () => {
        const plain = { presentation: { table: { widths: [1, 1] } } };
        expect(splitTablePresentation(plain, 1, 2)).toEqual([plain, plain]);
        expect(splitTablePresentation(undefined, 1, 2)).toEqual([undefined, undefined]);
    });
});
