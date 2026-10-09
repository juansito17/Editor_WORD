import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { generateDocxBuffer } from '@/lib/docxGenerator';

async function exportDocx(blocks: any[], citationStyle: 'apa7' | 'ieee' = 'apa7') {
    const buffer = await generateDocxBuffer(blocks as any, undefined, { citationStyle });
    const zip = await JSZip.loadAsync(buffer);
    const documentXml = await zip.file('word/document.xml')!.async('string');
    const relsXml = zip.file('word/_rels/document.xml.rels')
        ? await zip.file('word/_rels/document.xml.rels')!.async('string')
        : '';
    return { zip, documentXml, relsXml };
}

const paragraphsOf = (xml: string) => xml.match(/<w:p>.*?<\/w:p>/g) ?? [];
// Zero-width break opportunities inside long URLs are invisible, so they are not part of the text compared here.
const textOf = (xml: string) => (xml.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) ?? []).map(t => t.replace(/<[^>]+>/g, '')).join('').replace(/​/g, '');

describe('Word export — inline marks (misma gramática que el Canvas)', () => {
    it('aplica negrita y cursiva en párrafos sin citas declaradas, sin dejar asteriscos', async () => {
        const { documentXml } = await exportDocx([
            { type: 'Paragraph', text: 'Texto con **negrita** y *cursiva*.' },
        ]);
        const paragraph = paragraphsOf(documentXml).find(p => textOf(p).includes('negrita'))!;
        expect(textOf(paragraph)).toBe('Texto con negrita y cursiva.');
        expect(paragraph).toMatch(/<w:b\/>/);
        expect(paragraph).toMatch(/<w:i\/>/);
    });

    it('exporta subrayado, tachado, sub/superíndice y color como propiedades de run', async () => {
        const { documentXml } = await exportDocx([
            { type: 'Paragraph', text: '<u>sub</u> <s>tach</s> H<sub>2</sub>O x<sup>2</sup> <span style="color:#C00000">rojo</span>' },
        ]);
        expect(documentXml).toMatch(/<w:u w:val="single"\/>/);
        expect(documentXml).toMatch(/<w:strike\/>/);
        expect(documentXml).toMatch(/<w:vertAlign w:val="subscript"\/>/);
        expect(documentXml).toMatch(/<w:vertAlign w:val="superscript"\/>/);
        expect(documentXml).toMatch(/<w:color w:val="C00000"\/>/);
    });

    it('crea hipervínculos reales para [texto](url) y URLs sueltas', async () => {
        const { documentXml, relsXml } = await exportDocx([
            { type: 'Paragraph', text: 'Ver [la guía](https://apastyle.apa.org/guia) y https://example.org/x.' },
        ]);
        expect(documentXml).toMatch(/<w:hyperlink /);
        expect(relsXml).toContain('https://apastyle.apa.org/guia');
        expect(relsXml).toContain('https://example.org/x');
        // la puntuación final no forma parte del enlace
        expect(relsXml).not.toContain('https://example.org/x.');
        expect(textOf(documentXml)).toContain('Ver la guía y https://example.org/x.');
    });

    it('el destino del enlace de una referencia no arrastra los saltos de línea invisibles', async () => {
        const { relsXml } = await exportDocx([
            { type: 'Reference', text: 'Autor. (2024). Título. https://example.org/a/b-c?x=1' },
        ]);
        expect(relsXml).toContain('https://example.org/a/b-c?x=1');
        expect(relsXml).not.toContain('​');
    });

    it('la misma gramática sirve en IEEE', async () => {
        const { documentXml } = await exportDocx([{ type: 'Paragraph', text: 'Valor **clave** <u>aquí</u>' }], 'ieee');
        expect(textOf(documentXml)).toContain('Valor clave aquí');
        expect(documentXml).toMatch(/<w:u w:val="single"\/>/);
    });
});

describe('Word export — listas nativas de Word con nivel y numeración', () => {
    it('una viñeta simple es una lista nativa con el mismo diseño APA (viñeta al margen, texto a 0,5 in)', async () => {
        const { documentXml, zip } = await exportDocx([{ type: 'ListItem', text: 'Elemento' }]);
        const paragraph = paragraphsOf(documentXml).find(p => textOf(p).includes('Elemento'))!;
        expect(textOf(paragraph)).toBe('Elemento');
        expect(paragraph).toMatch(/<w:ilvl w:val="0"\/>/);
        const numbering = await zip.file('word/numbering.xml')!.async('string');
        expect(numbering).toContain('w:numFmt w:val="bullet"');
        expect(numbering).toMatch(/<w:lvlText w:val="•"\/>/);
        expect(numbering).toMatch(/<w:ind [^>]*w:left="720"[^>]*w:hanging="720"|<w:ind [^>]*w:hanging="720"[^>]*w:left="720"/);
    });

    it('numera, anida y reinicia la numeración de cada sublista', async () => {
        const { documentXml, zip } = await exportDocx([
            { type: 'ListItem', text: 'Primero', metadata: { ordered: true } },
            { type: 'ListItem', text: 'Sub a', metadata: { ordered: true, level: 1 } },
            { type: 'ListItem', text: 'Segundo', metadata: { ordered: true } },
            { type: 'ListItem', text: 'Sub b', metadata: { ordered: true, level: 1 } },
        ]);
        const items = paragraphsOf(documentXml).filter(p => /Primero|Sub|Segundo/.test(textOf(p)));
        expect(items.map(textOf)).toEqual(['Primero', 'Sub a', 'Segundo', 'Sub b']);
        expect(items.map(p => p.match(/<w:ilvl w:val="(\d)"/)?.[1])).toEqual(['0', '1', '0', '1']);
        const numIds = items.map(p => p.match(/<w:numId w:val="(\d+)"/)?.[1]);
        // La sublista bajo "Segundo" es otra instancia: Word vuelve a numerar desde "a".
        expect(numIds[1]).not.toBe(numIds[3]);
        expect(numIds[0]).toBe(numIds[2]);
        const numbering = await zip.file('word/numbering.xml')!.async('string');
        expect(numbering).toContain('w:numFmt w:val="decimal"');
    });

    it('respeta listStyle y el primer número declarado', async () => {
        const { zip } = await exportDocx([
            { type: 'ListItem', text: 'Cuarto', metadata: { listStyle: 'upper-roman', start: 4 } },
            { type: 'ListItem', text: 'Quinto', metadata: { listStyle: 'upper-roman' } },
        ]);
        const numbering = await zip.file('word/numbering.xml')!.async('string');
        expect(numbering).toContain('w:numFmt w:val="upperRoman"');
        expect(numbering).toMatch(/<w:start w:val="4"\/>/);
    });
});

describe('Word export — tablas con celdas combinadas y estilo por celda', () => {
    const TABLE = [
        '| Grupo | Resultados |  | Total |',
        '| --- | --- | --- | --- |',
        '| A | 1 | 2 | 3 |',
        '|  | 4 | 5 | 9 |',
    ].join('\n');

    it('sin metadata conserva la tabla APA clásica: una fila de encabezado y bordes horizontales', async () => {
        const { documentXml } = await exportDocx([{ type: 'Table', text: TABLE.replace('Resultados |  |', 'Resultados | R2 |') }]);
        expect(documentXml).toContain('<w:tbl>');
        expect(documentXml).not.toContain('w:gridSpan');
        expect(documentXml).not.toContain('w:vMerge');
        expect((documentXml.match(/<w:tblHeader\/>/g) ?? []).length).toBe(1);
    });

    it('exporta gridSpan y vMerge para las combinaciones declaradas', async () => {
        const { documentXml } = await exportDocx([{
            type: 'Table',
            text: TABLE,
            metadata: { presentation: { table: { merges: [{ row: 0, col: 1, colSpan: 2 }, { row: 1, col: 0, rowSpan: 2 }] } } },
        }]);
        expect(documentXml).toMatch(/<w:gridSpan w:val="2"\/>/);
        expect(documentXml).toMatch(/<w:vMerge w:val="restart"\/>/);
        expect(documentXml).toMatch(/<w:vMerge w:val="continue"\/>|<w:vMerge\/>/);
    });

    it('aplica relleno, negrita y alineación por celda, y anchos relativos fijos', async () => {
        const { documentXml } = await exportDocx([{
            type: 'Table',
            text: TABLE.replace('Resultados |  |', 'Resultados | R2 |'),
            metadata: { presentation: { table: { widths: [2, 1, 1, 1], cells: [{ row: 2, col: 3, fill: '#FFF2CC', bold: true, align: 'center' }] } } },
        }]);
        expect(documentXml).toMatch(/<w:shd [^>]*w:fill="FFF2CC"/);
        expect(documentXml).toMatch(/<w:tblLayout w:type="fixed"\/>/);
        expect(documentXml).toMatch(/<w:gridCol w:w="3744"\/>/);
    });

    it('permite varias filas de encabezado repetidas (headerRows)', async () => {
        const { documentXml } = await exportDocx([{
            type: 'Table',
            text: TABLE.replace('Resultados |  |', 'Resultados | R2 |'),
            metadata: { presentation: { table: { headerRows: 2 } } },
        }]);
        expect((documentXml.match(/<w:tblHeader\/>/g) ?? []).length).toBe(2);
    });
});

describe('Word export — filas de encabezado de tabla', () => {
    it('solo las filas de encabezado llevan tblHeader (otras herramientas leen su sola presencia como encabezado)', async () => {
        const { documentXml } = await exportDocx([{
            type: 'Table',
            text: ['| A | B |', '| --- | --- |', '| 1 | 2 |', '| 3 | 4 |'].join('\n'),
        }]);
        expect((documentXml.match(/<w:tblHeader\/>/g) ?? []).length).toBe(1);
        expect(documentXml).not.toMatch(/<w:tblHeader w:val="false"/);
    });
});

describe('Word export — listas numeradas y anidadas en el SRS', () => {
    const exportSrs = async (blocks: any[]) => {
        const zip = await JSZip.loadAsync(await generateDocxBuffer(blocks as any, undefined, { citationStyle: 'apa7', documentFormat: 'ieee830' }));
        return { zip, documentXml: await zip.file('word/document.xml')!.async('string') };
    };

    it('la portada exporta cada autor en su propio párrafo', async () => {
        const { documentXml } = await exportSrs([
            { type: 'TitlePage', text: '', metadata: { title: 'Mi SRS', project: 'X', organization: 'Politécnico', authors: ['Ana Pérez', 'Luis Gómez'] } },
            { type: 'Heading1', text: 'Introducción' },
        ]);
        const texts = paragraphsOf(documentXml).map(textOf);
        expect(texts).toContain('Ana Pérez');
        expect(texts).toContain('Luis Gómez');
    });

    it('son listas nativas (no marcadores escritos a mano) y conservan la viñeta propia de la plantilla', async () => {
        const { zip, documentXml } = await exportSrs([
            { type: 'Heading1', text: 'Alcance', metadata: { srsSection: 'scope' } },
            { type: 'ListItem', text: 'Viñeta de plantilla' },
            { type: 'ListItem', text: 'Paso uno', metadata: { ordered: true } },
            { type: 'ListItem', text: 'Detalle', metadata: { ordered: true, level: 1 } },
            { type: 'ListItem', text: 'Paso dos', metadata: { ordered: true } },
        ]);
        const items = paragraphsOf(documentXml).filter(p => /Viñeta de plantilla|Paso|Detalle/.test(textOf(p)));
        expect(items.map(textOf)).toEqual(['Viñeta de plantilla', 'Paso uno', 'Detalle', 'Paso dos']);
        expect(items.every(p => /<w:numPr>/.test(p))).toBe(true);
        // la viñeta de la plantilla y las listas del documento usan definiciones distintas
        const numIds = items.map(p => p.match(/<w:numId w:val="(\d+)"/)?.[1]);
        expect(numIds[0]).not.toBe(numIds[1]);
        expect(numIds[1]).toBe(numIds[3]);
        expect(items[2]).toMatch(/<w:ilvl w:val="1"\/>/);
        const numbering = await zip.file('word/numbering.xml')!.async('string');
        expect(numbering).toContain('w:numFmt w:val="decimal"');
        expect(numbering).toContain('w:numFmt w:val="bullet"');
    });
});
