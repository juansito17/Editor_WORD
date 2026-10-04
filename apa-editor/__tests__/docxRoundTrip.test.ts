import { describe, expect, it } from 'vitest';
import mammoth from 'mammoth';
import { generateDocxBuffer } from '@/lib/docxGenerator';
import { parseMammothHtmlToBlocks } from '@/lib/docxHtmlImport';
import { resolveTableLayout } from '@/lib/tableModel';

/**
 * The editor exports with the real Word generator and re-imports the file as plain Word content
 * (no embedded state), the way a document edited elsewhere would arrive. What the editor can express
 * must survive that trip.
 */
async function roundTrip(blocks: any[]) {
    const buffer = await generateDocxBuffer(blocks as any, undefined, { citationStyle: 'apa7' });
    const html = (await mammoth.convertToHtml({ buffer }, { styleMap: ["br[type='page'] => hr:fresh", 'u => u'] })).value;
    return parseMammothHtmlToBlocks(html);
}

describe('ida y vuelta Word (exportar → importar como Word)', () => {
    it('las listas nativas vuelven como listas con su numeración y su anidamiento', async () => {
        const imported = await roundTrip([
            { type: 'ListItem', text: 'viñeta uno' },
            { type: 'ListItem', text: 'viñeta anidada', metadata: { level: 1 } },
            { type: 'Paragraph', text: 'corte' },
            { type: 'ListItem', text: 'paso uno', metadata: { ordered: true } },
            { type: 'ListItem', text: 'paso a', metadata: { ordered: true, level: 1 } },
            { type: 'ListItem', text: 'paso dos', metadata: { ordered: true } },
        ]);
        const items = imported.filter(block => block.type === 'ListItem');
        expect(items.map(item => item.text)).toEqual(['viñeta uno', 'viñeta anidada', 'paso uno', 'paso a', 'paso dos']);
        expect(items[0].metadata).toBeUndefined();
        expect(items[1].metadata).toMatchObject({ level: 1 });
        expect(items[2].metadata).toMatchObject({ ordered: true });
        expect(items[3].metadata).toMatchObject({ ordered: true, level: 1 });
    });

    it('el formato en línea vuelve como marcas del editor', async () => {
        const imported = await roundTrip([
            { type: 'Paragraph', text: '**Negrita**, *cursiva*, <u>subrayado</u>, x<sup>2</sup> y [una guía](https://apastyle.apa.org/guia).' },
        ]);
        const paragraph = imported.find(block => block.type === 'Paragraph')!;
        expect(paragraph.text).toContain('**Negrita**');
        expect(paragraph.text).toContain('*cursiva*');
        expect(paragraph.text).toContain('<u>subrayado</u>');
        expect(paragraph.text).toContain('[una guía](https://apastyle.apa.org/guia)');
    });

    it('las celdas combinadas de una tabla vuelven como combinaciones', async () => {
        const imported = await roundTrip([{
            type: 'Table',
            text: ['| Grupo | Resultados |  |', '| --- | --- | --- |', '| A | 1 | 2 |', '| B | 3 | 4 |'].join('\n'),
            metadata: { presentation: { table: { merges: [{ row: 0, col: 1, colSpan: 2 }, { row: 1, col: 0, rowSpan: 2 }] } } },
        }]);
        const table = imported.find(block => block.type === 'Table')!;
        const layout = resolveTableLayout(table)!;
        expect(layout.rows[0].map(cell => [cell.text, cell.colSpan])).toEqual([['Grupo', 1], ['Resultados', 2]]);
        expect(layout.rows[1][0]).toMatchObject({ text: 'A', rowSpan: 2 });
        expect(layout.rows[2].map(cell => cell.text)).toEqual(['3', '4']);
    });
});

describe('ida y vuelta Word — filas de encabezado', () => {
    const TEXT = ['| Grupo | Resultados |  |', '| --- | --- | --- |', '|  | Mañana | Noche |', '| A | 40 | 55 |', '| B | 38 | 61 |'].join('\n');

    it('un encabezado de dos filas vuelve con exactamente dos filas de encabezado, no con toda la tabla', async () => {
        const [table] = (await roundTrip([{ type: 'Table', text: TEXT, metadata: { presentation: { table: { headerRows: 2, merges: [{ row: 0, col: 1, colSpan: 2 }] } } } }]))
            .filter(block => block.type === 'Table');
        expect((table.metadata as any).presentation.table.headerRows).toBe(2);
    });

    it('una tabla con encabezado simple vuelve sin declarar headerRows (el valor por defecto es 1)', async () => {
        const [table] = (await roundTrip([{ type: 'Table', text: TEXT.replace('Resultados |  |', 'Resultados | R2 |') }]))
            .filter(block => block.type === 'Table');
        expect(table.metadata).toBeUndefined();
    });
});
