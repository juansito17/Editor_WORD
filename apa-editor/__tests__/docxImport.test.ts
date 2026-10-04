import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { parseMammothHtmlToBlocks } from '@/lib/docxHtmlImport';
import { generateDocxBuffer } from '@/lib/docxGenerator';
import { isEmbeddedStateStale, readEmbeddedEditorState } from '@/lib/docxEmbeddedState';
import { resolveTableLayout } from '@/lib/tableModel';
import { resolveListMarkers } from '@/lib/listMarkers';

describe('importación de Word — formato en línea', () => {
    it('conserva negrita, cursiva, subrayado, tachado, sub/superíndice y enlaces', () => {
        const [paragraph] = parseMammothHtmlToBlocks(
            '<p><strong>N</strong> <em>c</em> <u>s</u> <s>t</s> H<sub>2</sub>O x<sup>2</sup> ' +
            '<a href="https://apastyle.apa.org">guía</a> <a href="#_Toc1">interno</a></p>',
        );
        expect(paragraph.text).toBe('**N** *c* <u>s</u> <s>t</s> H<sub>2</sub>O x<sup>2</sup> [guía](https://apastyle.apa.org) interno');
    });

    it('descarta los enlaces de retorno de notas al pie y no los deja en el texto', () => {
        const blocks = parseMammothHtmlToBlocks(
            '<p>Texto<sup><a href="#footnote-1" id="footnote-ref-1">[1]</a></sup></p>' +
            '<ol><li id="footnote-1"><p>La nota. <a href="#footnote-ref-1">↑</a></p></li></ol>',
        );
        expect(blocks[1]).toEqual({ type: 'ListItem', text: 'La nota.', metadata: { ordered: true } });
    });

    it('no confunde cursiva inicial ni números negativos con una viñeta escrita a mano', () => {
        const blocks = parseMammothHtmlToBlocks('<p><em>Nota.</em> Texto</p><p>-5 grados</p><p>- guion real</p>');
        expect(blocks.map(block => block.type)).toEqual(['Paragraph', 'Paragraph', 'ListItem']);
        expect(blocks[0].text).toBe('*Nota.* Texto');
    });

    it('crea una Figure por imagen aunque compartan párrafo', () => {
        const blocks = parseMammothHtmlToBlocks('<p><img src="data:image/png;base64,a" alt="uno" /><img src="data:image/png;base64,b" /></p>');
        expect(blocks.map(block => block.type)).toEqual(['Figure', 'Figure']);
    });
});

describe('importación de Word — listas', () => {
    it('conserva el anidamiento y la numeración, y no añade metadata a las viñetas simples', () => {
        const blocks = parseMammothHtmlToBlocks(
            '<ul><li>a</li><li>b<ul><li>b1</li></ul></li></ul>' +
            '<ol><li>uno<ol><li>uno-a</li></ol></li><li>dos</li></ol>',
        );
        expect(blocks).toEqual([
            { type: 'ListItem', text: 'a' },
            { type: 'ListItem', text: 'b' },
            { type: 'ListItem', text: 'b1', metadata: { level: 1 } },
            { type: 'ListItem', text: 'uno', metadata: { ordered: true } },
            { type: 'ListItem', text: 'uno-a', metadata: { ordered: true, level: 1 } },
            { type: 'ListItem', text: 'dos', metadata: { ordered: true } },
        ]);
        // y el editor los numera igual que Word
        const markers = [...resolveListMarkers(blocks).values()].map(entry => entry.marker);
        expect(markers.slice(3)).toEqual(['1.', 'a.', '2.']);
    });
});

describe('importación de Word — tablas', () => {
    it('conserva celdas combinadas y filas de encabezado', () => {
        const [table] = parseMammothHtmlToBlocks(
            '<table>' +
            '<tr><th rowspan="2">Grupo</th><th colspan="2">Resultados</th></tr>' +
            '<tr><th>Q1</th><th>Q2</th></tr>' +
            '<tr><td>A</td><td>1</td><td>2</td></tr>' +
            '</table>',
        );
        expect(table.type).toBe('Table');
        expect(table.text).toBe(['| Grupo | Resultados |  |', '| --- | --- | --- |', '|  | Q1 | Q2 |', '| A | 1 | 2 |'].join('\n'));
        expect(table.metadata).toEqual({
            presentation: { table: { headerRows: 2, merges: [{ row: 0, col: 0, rowSpan: 2 }, { row: 0, col: 1, colSpan: 2 }] } },
        });
        const layout = resolveTableLayout(table)!;
        expect(layout.rows[0].map(cell => [cell.text, cell.colSpan, cell.rowSpan])).toEqual([['Grupo', 1, 2], ['Resultados', 2, 1]]);
        expect(layout.rows[1].map(cell => cell.text)).toEqual(['Q1', 'Q2']);
    });

    it('rellena las filas cortas y conserva las barras verticales del texto', () => {
        const [table] = parseMammothHtmlToBlocks('<table><tr><td>a | b</td><td>c</td></tr><tr><td>solo</td></tr></table>');
        expect(table.text).toBe(['| a \\| b | c |', '| --- | --- |', '| solo |  |'].join('\n'));
        const layout = resolveTableLayout(table)!;
        expect(layout.rows[0][0].text).toBe('a | b');
        expect(layout.rowCount).toBe(2);
    });
});

describe('detección de ediciones hechas fuera del editor', () => {
    const blocks = [
        { type: 'Heading1', text: 'Introducción' },
        { type: 'Paragraph', text: 'Texto original del documento.' },
        { type: 'Callout', text: 'Bloque personalizado', metadata: { tone: 'info' } },
    ];

    it('el .docx exportado guarda la huella del texto y se reconoce como vigente', async () => {
        const zip = await JSZip.loadAsync(await generateDocxBuffer(blocks as any, undefined, { citationStyle: 'apa7' }));
        const state = await readEmbeddedEditorState(zip);
        expect(state?.textFingerprint).toMatch(/^[0-9a-f]{32}$/);
        expect(await isEmbeddedStateStale(zip, state!)).toBe(false);
    });

    it('si el texto cambia en Word, el estado embebido se marca como desactualizado', async () => {
        const zip = await JSZip.loadAsync(await generateDocxBuffer(blocks as any, undefined, { citationStyle: 'apa7' }));
        const state = await readEmbeddedEditorState(zip);
        const xml = await zip.file('word/document.xml')!.async('string');
        expect(xml).toContain('Texto original del documento.');
        zip.file('word/document.xml', xml.replace('Texto original del documento.', 'Texto editado en Word.'));
        expect(await isEmbeddedStateStale(zip, state!)).toBe(true);
    });

    it('un cambio de formato sin tocar el texto no cuenta como edición', async () => {
        const zip = await JSZip.loadAsync(await generateDocxBuffer(blocks as any, undefined, { citationStyle: 'apa7' }));
        const state = await readEmbeddedEditorState(zip);
        const xml = await zip.file('word/document.xml')!.async('string');
        zip.file('word/document.xml', xml.replace('<w:t xml:space="preserve">Introducción</w:t>', '<w:t xml:space="preserve">  Introducción </w:t>'));
        expect(await isEmbeddedStateStale(zip, state!)).toBe(false);
    });

    it('un archivo sin huella (exportado antes de este cambio) no se declara desactualizado', async () => {
        const zip = await JSZip.loadAsync(await generateDocxBuffer(blocks as any, undefined, { citationStyle: 'apa7' }));
        const state = await readEmbeddedEditorState(zip);
        expect(await isEmbeddedStateStale(zip, { ...state!, textFingerprint: undefined })).toBeUndefined();
    });
});

describe('importación de Word — encabezados que abarcan toda la tabla', () => {
    it('si todas las filas son th no se declara un encabezado de N filas', () => {
        const [table] = parseMammothHtmlToBlocks('<table><tr><th>A</th><th>B</th></tr><tr><th>1</th><th>2</th></tr><tr><th>3</th><th>4</th></tr></table>');
        expect(table.metadata).toBeUndefined();
    });
});

describe('importación de Word — negrita de encabezado', () => {
    it('quita la negrita implícita solo en las filas de encabezado y conserva la deliberada en los datos', () => {
        const [table] = parseMammothHtmlToBlocks(
            '<table><tr><th><strong>Grupo</strong></th><th><strong>Total</strong></th></tr>' +
            '<tr><td><strong>Subtotal</strong></td><td>3</td></tr></table>',
        );
        expect(table.text).toBe(['| Grupo | Total |', '| --- | --- |', '| **Subtotal** | 3 |'].join('\n'));
    });

    it('si todas las filas llegan como th solo la primera cuenta como encabezado', () => {
        const [table] = parseMammothHtmlToBlocks('<table><tr><th><strong>A</strong></th></tr><tr><th><strong>dato</strong></th></tr></table>');
        const lines = (table.text ?? '').split('\n');
        expect(lines[0]).toBe('| A |');
        expect(lines[2]).toBe('| **dato** |');
    });
});
