import { describe, expect, it } from 'vitest';
import { validateFormatting } from '@/lib/formatValidation';

const codes = (blocks: any[], documentFormat: 'apa7' | 'ieee' | 'ieee830' = 'apa7') => validateFormatting(blocks, { documentFormat, citationStyle: documentFormat === 'ieee' ? 'ieee' : 'apa7' })
    .issues.map(issue => issue.code);
const TABLE = ['| A | B | C |', '| --- | --- | --- |', '| 1 | 2 | 3 |', '| 4 | 5 | 6 |'].join('\n');
const table = (presentation: Record<string, unknown>, text = TABLE) => ({ type: 'Table', text, metadata: { presentation: { table: presentation } } });

describe('validación del vocabulario del modelo de documento', () => {
    it('un documento sin nada del vocabulario nuevo no genera avisos nuevos', () => {
        const found = codes([{ type: 'Paragraph', text: 'Texto normal con **negrita** y <u>subrayado</u>.' }]);
        expect(found.filter(code => /^(DUPLICATE|LIST_|TABLE_|PAGE_|INLINE_)/.test(code))).toEqual([]);
    });

    it('avisa de ids repetidos', () => {
        expect(codes([{ id: 'a', type: 'Paragraph', text: 'x' }, { id: 'a', type: 'Paragraph', text: 'y' }])).toContain('DUPLICATE_BLOCK_ID');
        expect(codes([{ id: 'a', type: 'Paragraph', text: 'x' }, { id: 'b', type: 'Paragraph', text: 'y' }])).not.toContain('DUPLICATE_BLOCK_ID');
    });

    it('avisa de marcas HTML sin cerrar, que se mostrarían literales', () => {
        expect(codes([{ type: 'Paragraph', text: 'Esto es <u>subrayado sin cierre' }])).toContain('INLINE_TAG_UNBALANCED');
        expect(codes([{ type: 'Paragraph', text: 'p < 0.05 y q > 3' }])).not.toContain('INLINE_TAG_UNBALANCED');
        expect(codes([{ type: 'Paragraph', text: 'H<sub>2</sub>O' }])).not.toContain('INLINE_TAG_UNBALANCED');
    });

    it('avisa de niveles, estilos e inicios de lista inválidos y de saltos de nivel', () => {
        const found = codes([
            { type: 'ListItem', text: 'a' },
            { type: 'ListItem', text: 'b', metadata: { level: 2 } },
            { type: 'ListItem', text: 'c', metadata: { level: 99 } },
            { type: 'ListItem', text: 'd', metadata: { listStyle: 'romano' } },
            { type: 'ListItem', text: 'e', metadata: { start: 'tres' } },
        ]);
        expect(found).toEqual(expect.arrayContaining(['LIST_LEVEL_SKIPPED', 'LIST_LEVEL_INVALID', 'LIST_STYLE_INVALID', 'LIST_START_INVALID']));
        expect(codes([{ type: 'ListItem', text: 'a' }, { type: 'ListItem', text: 'b', metadata: { level: 1, ordered: true } }]).filter(code => code.startsWith('LIST_'))).toEqual([]);
    });

    it('avisa de combinaciones de tabla fuera de rango, recortadas o solapadas', () => {
        expect(codes([table({ merges: [{ row: 9, col: 0, colSpan: 2 }] })])).toContain('TABLE_MERGE_INVALID');
        expect(codes([table({ merges: [{ row: 0, col: 2, colSpan: 5 }] })])).toContain('TABLE_MERGE_INVALID');
        expect(codes([table({ merges: [{ row: 0, col: 0, colSpan: 2 }, { row: 0, col: 1, colSpan: 2 }] })])).toContain('TABLE_MERGE_INVALID');
        expect(codes([table({ merges: [{ row: 0, col: 0, colSpan: 'dos' }] })])).toContain('TABLE_MERGE_INVALID');
        expect(codes([table({ merges: [{ row: 0, col: 1, colSpan: 2 }, { row: 1, col: 0, rowSpan: 2 }] })]).filter(code => code.startsWith('TABLE_'))).toEqual([]);
    });

    it('avisa de estilos de celda, anchos y encabezados que no cuadran con la tabla', () => {
        const found = codes([table({ cells: [{ row: 0, col: 7, bold: true }], widths: [1, 2], headerRows: 4 })]);
        expect(found).toEqual(expect.arrayContaining(['TABLE_CELL_STYLE_INVALID', 'TABLE_WIDTHS_INVALID', 'TABLE_HEADER_ROWS_INVALID']));
    });

    it('avisa si se declara presentación de tabla pero el texto no es una tabla', () => {
        expect(codes([table({ merges: [{ row: 0, col: 0, colSpan: 2 }] }, 'solo texto')])).toContain('TABLE_PRESENTATION_WITHOUT_TABLE');
    });

    it('avisa de tamaños, orientaciones y márgenes de página que no se pueden respetar', () => {
        const page = (layout: Record<string, unknown>) => [{ type: 'Paragraph', text: 'x', metadata: { documentPresentation: { layout } } }];
        expect(codes(page({ pageSize: 'folio' }))).toContain('PAGE_LAYOUT_INVALID');
        expect(codes(page({ pageSize: { widthIn: 1, heightIn: 1 } }))).toContain('PAGE_LAYOUT_INVALID');
        expect(codes(page({ orientation: 'diagonal' }))).toContain('PAGE_LAYOUT_INVALID');
        expect(codes(page({ margins: { top: 40, left: '2 metros' } }))).toContain('PAGE_LAYOUT_INVALID');
        expect(codes(page({ marginInches: 12 }))).toContain('PAGE_LAYOUT_INVALID');
        expect(codes(page({ pageSize: 'a4', orientation: 'landscape', margins: { top: '2cm', left: 1 } })).filter(code => code === 'PAGE_LAYOUT_INVALID')).toEqual([]);
    });

    it('las mismas comprobaciones valen en IEEE y SRS', () => {
        const bad = [{ id: 'z', type: 'ListItem', text: 'a', metadata: { level: 99 } }, table({ headerRows: 9 })];
        expect(codes(bad, 'ieee')).toEqual(expect.arrayContaining(['LIST_LEVEL_INVALID', 'TABLE_HEADER_ROWS_INVALID']));
        expect(codes(bad, 'ieee830')).toEqual(expect.arrayContaining(['LIST_LEVEL_INVALID', 'TABLE_HEADER_ROWS_INVALID']));
    });
});
