import { describe, expect, it } from 'vitest';
import { areBlockListsEqual, blockContentKey, diffBlocks, paginateBlocksWithHeights, recordDocumentChanges, resolveDocumentChanges } from '../src/app/editor/pageHelpers';
import { LETTER_PAGE_GEOMETRY } from '@/lib/documentFormat';
import { getHeaderRowCount, resolveTableLayout } from '@/lib/tableModel';
import { ensureBlockIds } from '@/lib/blockIds';
import { parsePipeTableRows } from '@/lib/pipeTable';

const doc = () => [
    { type: 'Heading1', text: 'Introducción' },
    { type: 'Paragraph', text: 'Primero.' },
    { type: 'Paragraph', text: 'Segundo.' },
];

describe('diffBlocks — el id es identidad, no contenido', () => {
    it('dar id a todos los bloques no marca ninguno como cambiado', () => {
        const before = doc();
        const after = ensureBlockIds(doc());
        expect(after[0]).toHaveProperty('id');
        const { changed } = diffBlocks(before, after);
        expect(changed.size).toBe(0);
        expect(areBlockListsEqual(before, after)).toBe(true);
    });

    it('marca solo el bloque que cambió y recuerda su texto anterior', () => {
        const before = doc();
        const after = ensureBlockIds(doc());
        after[2] = { ...after[2], text: 'Segundo, corregido.' };
        const { changed, prevTexts } = diffBlocks(before, after);
        expect([...changed]).toEqual([2]);
        expect(prevTexts.get(2)).toBe('Segundo.');
        expect(areBlockListsEqual(before, after)).toBe(false);
    });

    it('con inserciones solo marca los bloques nuevos, aunque el resto haya ganado id', () => {
        const before = doc();
        const after = ensureBlockIds([...doc().slice(0, 2), { type: 'Paragraph', text: 'Nuevo.' }, doc()[2]]);
        const { changed } = diffBlocks(before, after);
        expect([...changed]).toEqual([2]);
    });

    it('con borrados no marca nada si lo que queda no cambió', () => {
        const { changed } = diffBlocks(doc(), ensureBlockIds(doc().slice(0, 2)));
        expect(changed.size).toBe(0);
    });

    it('un cambio en metadata sí cuenta como cambio', () => {
        const before = doc();
        const after = ensureBlockIds(doc());
        after[1] = { ...after[1], metadata: { align: 'center' } } as any;
        expect([...diffBlocks(before, after).changed]).toEqual([1]);
    });

    it('blockContentKey ignora solo el id de primer nivel', () => {
        expect(blockContentKey({ id: 'a', type: 'T', metadata: { id: 'x' } })).toBe(blockContentKey({ type: 'T', metadata: { id: 'x' } }));
        expect(blockContentKey({ type: 'T', metadata: { id: 'x' } })).not.toBe(blockContentKey({ type: 'T', metadata: { id: 'y' } }));
    });
});

describe('partir una tabla larga entre páginas', () => {
    const buildTable = (headerRows?: number) => {
        const rows = Array.from({ length: 30 }, (_, i) => `| fila ${i} | ${i} | ${i * 2} |`);
        const text = ['| Grupo | Res |  |', '| --- | --- | --- |', ...(headerRows === 2 ? ['|  | Q1 | Q2 |'] : []), ...rows].join('\n');
        return {
            type: 'Table',
            text,
            metadata: { presentation: { table: { ...(headerRows ? { headerRows } : {}), merges: [{ row: 0, col: 1, colSpan: 2 }, { row: headerRows === 2 ? 5 : 4, col: 0, colSpan: 2 }] } } },
        };
    };
    const paginate = (table: any) => paginateBlocksWithHeights([{ type: 'Paragraph', text: 'x' }, table], [60, 1500], { geometry: LETTER_PAGE_GEOMETRY })
        .flat()
        .filter(block => block.type === 'Table');

    it('con dos filas de encabezado la continuación las repite ambas y no estiliza datos como encabezado', () => {
        const [first, second] = paginate(buildTable(2));
        expect(second._isContinuation).toBe(true);
        expect(second.text.split('\n').slice(0, 3)).toEqual(['| Grupo | Res |  |', '| --- | --- | --- |', '|  | Q1 | Q2 |']);
        // Primera y segunda parte conservan juntas todas las filas de datos, sin duplicar ni perder ninguna.
        const dataLines = (block: any, headerLines: number) => block.text.split('\n').slice(headerLines);
        expect([...dataLines(first, 3), ...dataLines(second, 3)]).toEqual(buildTable(2).text.split('\n').slice(3));

        const layout = resolveTableLayout(second)!;
        expect(getHeaderRowCount(layout)).toBe(2);
        expect(layout.rows[2][0].text).toMatch(/^fila \d+$/);
    });

    it('la combinación anclada en una fila de datos viaja con su fila a la segunda parte', () => {
        const [first, second] = paginate(buildTable(2));
        const rowsInFirst = first.text.split('\n').length - 1; // sin la línea separadora
        const firstMerges = first.metadata.presentation.table.merges;
        const secondMerges = second.metadata.presentation.table.merges;
        const headerMerge = { row: 0, col: 1, colSpan: 2 };
        expect(firstMerges).toContainEqual(headerMerge);
        expect(secondMerges).toContainEqual(headerMerge);
        const dataMergeRow = 5; // fila de datos 3 del original
        const staysInFirst = dataMergeRow < rowsInFirst;
        expect(firstMerges.some((merge: any) => merge.row === dataMergeRow)).toBe(staysInFirst);
        expect(secondMerges.some((merge: any) => merge.row >= 2 && merge.colSpan === 2 && merge.col === 0)).toBe(!staysInFirst);
    });

    it('con un solo encabezado sigue repitiendo solo esa fila', () => {
        const [, second] = paginate(buildTable());
        expect(second.text.split('\n').slice(0, 3)[2]).toMatch(/^\| fila \d+ \|/);
    });

    it('una tabla etiquetada por columna no repite su primera fila en la continuación', () => {
        const rows = Array.from({ length: 30 }, (_, i) => `| Campo ${i} | valor ${i} |`);
        const table = {
            type: 'Table',
            text: ['| Nombre | Ana; Luis |', '| --- | --- |', ...rows].join('\n'),
            metadata: { presentation: { table: { header: 'column', merges: [{ row: 3, col: 0, colSpan: 2 }] } } },
        };
        const [first, second] = paginate(table);
        expect(second._isContinuation).toBe(true);
        expect(second.text).not.toContain('Nombre');
        const secondLines = second.text.split('\n');
        expect(secondLines[0]).toMatch(/^\| Campo \d+ \|/);
        expect(secondLines[1]).toBe('| --- | --- |');
        // Ambas partes conservan juntas todas las filas, sin duplicar ni perder ninguna.
        const withoutSeparator = (block: any) => block.text.split('\n').filter((_: string, i: number) => i !== 1);
        expect([...withoutSeparator(first), ...withoutSeparator(second)]).toEqual(table.text.split('\n').filter((_, i) => i !== 1));
        // La combinación de la fila 3 queda en la parte que contiene esa fila, con su índice ajustado.
        const rowsInFirst = withoutSeparator(first).length;
        const secondMerges = second.metadata.presentation.table.merges;
        if (rowsInFirst > 3) expect(first.metadata.presentation.table.merges).toContainEqual({ row: 3, col: 0, colSpan: 2 });
        else expect(secondMerges).toContainEqual({ row: 3 - rowsInFirst, col: 0, colSpan: 2 });
    });

    it('al partir una ficha corta ninguna parte queda con una sola fila mostrada como texto', () => {
        const fields = ['Nombre', 'Rol', 'Categoría profesional', 'Responsabilidades', 'Información de contacto', 'Aprobación'];
        const table = {
            type: 'Table',
            text: [`| ${fields[0]} | Ana |`, '| --- | --- |', ...fields.slice(1).map(field => `| ${field} |  |`)].join('\n'),
            metadata: { presentation: { table: { header: 'column' } } },
        };
        for (let filler = 100; filler <= LETTER_PAGE_GEOMETRY.contentHeightPx; filler += 10) {
            const parts = paginateBlocksWithHeights([{ type: 'Paragraph', text: 'x' }, table], [filler, 200], { geometry: LETTER_PAGE_GEOMETRY })
                .flat()
                .filter(block => block.type === 'Table');
            for (const part of parts) {
                const rows = parsePipeTableRows(part.text);
                expect(rows?.length ?? 0).toBeGreaterThanOrEqual(2);
            }
            expect(parts.flatMap(part => parsePipeTableRows(part.text)!.map(row => row[0]))).toEqual(fields);
        }
    });
});

describe('recordDocumentChanges / resolveDocumentChanges', () => {
    it('vuelve a encontrar los bloques cambiados por su id aunque se hayan movido', () => {
        const before = ensureBlockIds(doc());
        const after = before.map((block: any, i: number) => (i === 2 ? { ...block, text: 'Segundo editado.' } : block));
        const { changed, prevTexts } = diffBlocks(before, after);
        const changes = recordDocumentChanges(after, changed, prevTexts);
        expect(changes.keys).toEqual([after[2].id]);

        const later = [{ id: 'nuevo', type: 'Paragraph', text: 'Insertado.' }, ...after];
        const resolved = resolveDocumentChanges(later, changes);
        expect([...resolved.changed]).toEqual([3]);
        expect(resolved.prevTexts.get(3)).toBe('Segundo.');
    });

    it('omite los bloques que ya no están en el documento', () => {
        const blocks = ensureBlockIds(doc());
        const changes = recordDocumentChanges(blocks, new Set([1]), new Map([[1, 'antes']]));
        expect(resolveDocumentChanges([blocks[0], blocks[2]], changes).changed.size).toBe(0);
    });
});
