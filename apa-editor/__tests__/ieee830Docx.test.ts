import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { generateDocxBuffer } from '../src/lib/docxGenerator';
import { readEmbeddedEditorState } from '../src/lib/docxEmbeddedState';
import { buildSrsSkeleton } from '../src/lib/srsTemplate';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';

const options = { citationStyle: 'apa7' as const, documentFormat: 'ieee830' as const };

async function exportSrs(blocks: any[], comments?: any[]) {
  const buffer = await generateDocxBuffer(blocks, comments, options);
  const zip = await JSZip.loadAsync(buffer);
  const read = async (name: string) => zip.file(name) ? await zip.file(name)!.async('string') : '';
  return {
    zip,
    document: await read('word/document.xml'),
    styles: await read('word/styles.xml'),
    numbering: await read('word/numbering.xml'),
    header: (await Promise.all(Object.keys(zip.files).filter(name => /^word\/header\d+\.xml$/.test(name)).sort().map(read))),
    footer: (await Promise.all(Object.keys(zip.files).filter(name => /^word\/footer\d+\.xml$/.test(name)).sort().map(read))),
  };
}

const textOf = (xml: string) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(match => match[1]).join('');
const paragraphOf = (xml: string, text: string) => {
  const paragraphs = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
  const found = paragraphs.find(paragraph => textOf(paragraph).includes(text));
  if (!found) throw new Error(`paragraph not found: ${text}`);
  return found;
};

describe('IEEE 830 Word export', () => {
  const skeleton = buildSrsSkeleton({ projectName: 'Plataforma', revision: '0.1', author: 'Ana', date: '2026-10-02' });

  it('uses the A4 page, the template margins and a different first page', async () => {
    const { document } = await exportSrs(skeleton);
    expect(document).toContain('<w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>');
    expect(document).toContain('w:top="1417"');
    expect(document).toContain('w:left="1701"');
    expect(document).toContain('w:right="1701"');
    expect(document).toContain('w:header="708"');
    expect(document).toContain('w:footer="708"');
    expect(document).toContain('<w:titlePg/>');
  });

  it('is Arial 10 pt everywhere and never falls back to Times New Roman', async () => {
    const blocks = [
      ...skeleton,
      { type: 'Figure', text: '', metadata: { src: PNG, presentation: { caption: { label: 'Figura', number: 'auto', title: 'Diagrama', tocEntry: 'Figura 1. Diagrama' } } } },
      { type: 'Reference', text: 'Pérez, J. (2020). Libro. Editorial.', metadata: { type: 'Book', author: 'Pérez, J.', year: '2020', title: 'Libro', publisher: 'Editorial' } },
    ];
    const { document, styles, header, footer } = await exportSrs(blocks);
    expect(`${document}${styles}${header.join('')}${footer.join('')}`).not.toContain('Times New Roman');
    expect(styles).toMatch(/<w:docDefaults>[\s\S]*w:ascii="Arial"[\s\S]*<w:sz w:val="20"\/>/);
  });

  it('numbers headings with a real multilevel list and leaves unnumbered ones out of it', async () => {
    const { document, numbering } = await exportSrs(skeleton);
    expect(numbering).toContain('<w:lvlText w:val="%1"/>');
    expect(numbering).toContain('<w:lvlText w:val="%1.%2"/>');
    expect(numbering).toContain('<w:lvlText w:val="%1.%2.%3"/>');
    expect(numbering).toContain('<w:lvlText w:val="%1.%2.%3.%4"/>');

    const intro = paragraphOf(document, 'Introducción');
    expect(intro).toContain('<w:pStyle w:val="Heading1"/>');
    expect(intro).toMatch(/<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="\d+"\/><\/w:numPr>/);
    const purpose = paragraphOf(document, 'Propósito');
    expect(purpose).toContain('<w:pStyle w:val="Heading2"/>');
    expect(purpose).toMatch(/<w:ilvl w:val="1"\/>/);

    for (const unnumbered of ['Ficha del documento', 'Referencias bibliográficas']) {
      const paragraph = paragraphOf(document, unnumbered);
      expect(paragraph).toContain('<w:pStyle w:val="Heading1"/>');
      expect(paragraph).not.toContain('<w:numPr>');
    }
  });

  it('keeps heading sizes and the staircase indents of the template', async () => {
    const { styles, numbering } = await exportSrs(skeleton);
    for (const [id, size] of [['Heading1', 32], ['Heading2', 28], ['Heading3', 26]] as const) {
      const style = styles.match(new RegExp(`<w:style [^>]*w:styleId="${id}"[\\s\\S]*?</w:style>`))![0];
      expect(style).toContain(`<w:sz w:val="${size}"/>`);
      expect(style).toContain('<w:b/>');
    }
    expect(numbering).toContain('w:left="360" w:hanging="360"');
    expect(numbering).toContain('w:left="1320" w:hanging="720"');
    expect(numbering).toContain('w:left="1920" w:hanging="720"');
  });

  it('exports the table of contents over levels 1-3, left aligned', async () => {
    const { document } = await exportSrs(skeleton);
    expect(document).toContain('TOC \\o "1-3" \\h \\z \\u');
    expect(document).toContain('Table of Contents');
    const title = paragraphOf(document, 'Contenido');
    expect(title).toContain('<w:pStyle w:val="TOCHeading"/>');
    expect(title).toContain('<w:jc w:val="left"/>');
    expect(document).not.toContain('TOC \\o "1-5"');
  });

  it('prints the declared header and footer, with the cover free of both', async () => {
    const { header, footer, document } = await exportSrs(skeleton);
    const defaultHeader = header.find(xml => textOf(xml).includes('Especificación de requisitos de software'))!;
    expect(textOf(defaultHeader)).toContain('Rev. 0.1');
    expect(textOf(defaultHeader)).toContain('Pág.');
    expect(defaultHeader).toContain('PAGE');
    expect(defaultHeader).toContain('w:color="292929"');
    expect(defaultHeader).toContain('<w:color w:val="241A61"/>');
    expect(footer.some(xml => textOf(xml).includes('Descripción de requisitos del software'))).toBe(true);
    // first-page header/footer exist and are empty
    expect(header.filter(xml => textOf(xml) === '')).toHaveLength(1);
    expect(footer.filter(xml => textOf(xml) === '')).toHaveLength(1);
    expect(document).toContain('w:type="first"');
  });

  it('never invents header text the document did not declare', async () => {
    const { header, footer } = await exportSrs([
      { type: 'TitlePage', text: '', metadata: { title: 'Mi SRS', project: 'X' } },
      { type: 'Heading1', text: 'Introducción' },
    ]);
    const all = `${header.map(textOf).join('|')}${footer.map(textOf).join('|')}`;
    expect(all).not.toContain('Rev.');
    expect(all).not.toContain('Pág.');
    expect(all).not.toContain('Descripción de requisitos');
  });

  it('builds the cover from the template: rule, gray title, project and revision', async () => {
    const { document } = await exportSrs(skeleton);
    const title = paragraphOf(document, 'Especificación de requisitos de software');
    expect(title).toContain('<w:color w:val="5F5F5F"/>');
    expect(title).toContain('<w:sz w:val="30"/>');
    expect(title).toContain('<w:ind w:left="2880"/>');
    expect(title).toContain('<w:pBdr><w:top');
    expect(textOf(paragraphOf(document, 'Proyecto: Plataforma'))).toBe('Proyecto: Plataforma');
    expect(textOf(paragraphOf(document, 'Revisión 0.1'))).toBe('Revisión 0.1');
  });

  it('exports form tables with shaded labels, header rows, fixed widths and blank cells', async () => {
    const { document } = await exportSrs(skeleton);
    const [coverLogo, ...tables] = document.match(/<w:tbl>[\s\S]*?<\/w:tbl>/g)!;
    expect(tables).toHaveLength(6);

    // Without a HeaderImage the cover carries the template's "Logo" placeholder under a rule.
    expect(coverLogo).toContain('<w:drawing>');
    expect(coverLogo).toContain('w:w="2630"');

    const control = tables[0];
    expect(control).toContain('<w:tblHeader/>');
    expect(control).toContain('w:fill="E6E6E6"');
    expect(control).toContain('<w:tblLayout w:type="fixed"/>');
    const widths = [...control.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].map(match => Number(match[1]));
    expect(widths).toHaveLength(4);
    expect(widths.reduce((sum, width) => sum + width, 0)).toBe(8504);

    const signatures = tables[1];
    expect(signatures).toContain('<w:trHeight w:val="1440" w:hRule="atLeast"/>'); // 72 pt blank row for the signatures
    expect((signatures.match(/<w:tc>/g) ?? []).length).toBe(6); // blank cells are kept

    const personnel = tables[2];
    expect(personnel).toContain('w:fill="EAEAEA"');
    expect(personnel).not.toContain('<w:tblHeader/>');
    // Tables of a subsection are indented like its text, with the right edge at the margin.
    expect(personnel).toMatch(/<w:tblInd [^>]*w:w="703"/);
    expect([...personnel.matchAll(/<w:gridCol w:w="(\d+)"\/>/g)].reduce((sum, match) => sum + Number(match[1]), 0)).toBe(8504 - 703);
    expect(control).not.toContain('<w:tblInd');

    const requirement = tables[5];
    expect(requirement).toContain('Segoe UI Symbol');
    expect(textOf(requirement)).toContain('☐ Requisito');
    expect(requirement).toContain('w:color="808080"');
  });

  it('captions only the tables that declare a caption and numbers them in order', async () => {
    const blocks = [
      { type: 'Table', text: '| A | B |\n| --- | --- |\n| 1 | 2 |', metadata: {} },
      { type: 'Table', text: '| A | B |\n| --- | --- |\n| 1 | 2 |', metadata: { presentation: { caption: { label: 'Tabla', number: 'auto', title: 'Resultados', tocEntry: 'Tabla 1. Resultados' } } } },
      { type: 'Table', text: '| A | B |\n| --- | --- |\n| 3 | 4 |', metadata: { presentation: { caption: { label: 'Tabla', number: 'auto', title: 'Otros' } } } },
    ];
    const { document } = await exportSrs(blocks);
    expect(document).not.toContain('Tabla 3');
    expect(textOf(paragraphOf(document, 'Resultados'))).toContain('Tabla 1 Resultados');
    expect(textOf(paragraphOf(document, 'Otros'))).toContain('Tabla 2 Otros');
    expect(document).toContain('TC "Tabla 1. Resultados" \\f T \\l 9');
  });

  it('lists figures through visible TC fields at a level without the chapter capitals', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
    const blocks = [
      { type: 'TableOfFigures', metadata: { presentation: { tableOfFigures: { title: 'Tabla de figuras' } } } },
      { type: 'Figure', metadata: { src: png, presentation: { caption: { label: 'Figura', number: 'auto', title: 'Flujo', position: 'below' } } } },
    ];
    const { document, styles } = await exportSrs(blocks);
    expect(document).toContain('TOC \\f F \\h \\z');
    expect(document).toContain('TC "Figura 1 Flujo" \\f F \\l 9');
    // Word leaves hidden TC fields out of the list ("no se encontraron entradas").
    expect(document).not.toContain('<w:vanish/>');
    const toc9 = styles.match(/<w:style [^>]*w:styleId="TOC9"[\s\S]*?<\/w:style>/)![0];
    expect(toc9).toContain('<w:caps w:val="false"/>');
    expect(toc9).toContain('<w:ind w:left="0"/>');
  });

  it('renders bullet lists, body paragraphs indented by section depth and comments on them', async () => {
    const blocks = [
      { type: 'Heading1', text: 'Uno' },
      { type: 'Paragraph', text: 'Bajo uno.' },
      { type: 'Heading2', text: 'Dos' },
      { type: 'ListItem', text: 'Elemento de lista' },
      { type: 'Paragraph', text: 'Bajo dos con **negrita**.' },
    ];
    const { document, numbering } = await exportSrs(blocks, [{ text: 'Revisar', blockIndices: [4], selection: 'Bajo dos' }]);
    expect(paragraphOf(document, 'Bajo uno.')).toContain('<w:ind w:left="360"/>');
    const underTwo = paragraphOf(document, 'Bajo dos');
    expect(underTwo).toContain('<w:ind w:left="600"/>');
    expect(underTwo).toContain('<w:b/>'); // markdown bold is applied, not printed
    expect(underTwo).not.toContain('**');
    expect(underTwo).toContain('<w:commentRangeStart');
    expect(paragraphOf(document, 'Elemento de lista')).toMatch(/<w:numPr><w:ilvl w:val="2"\/>/);
    expect(numbering).toContain('▪');
  });

  it('keeps the reference list in the flow: APA references, no page break, annexes as sections', async () => {
    const blocks = [
      { type: 'Heading1', text: 'Cuerpo' },
      { type: 'Paragraph', text: 'Texto.' },
      { type: 'ReferenceHeading', text: 'Referencias bibliográficas', metadata: { presentation: { numbered: false } } },
      { type: 'Reference', text: 'Pérez, J. (2020). Libro. Editorial.', metadata: { type: 'Book', author: 'Pérez, J.', year: '2020', title: 'Libro', publisher: 'Editorial' } },
      { type: 'Appendix', text: 'Contenido del anexo.', metadata: { title: 'Anexo A' } },
    ];
    const { document, zip } = await exportSrs(blocks);
    expect(document).not.toContain('<w:br w:type="page"/>');
    expect(paragraphOf(document, 'Pérez, J. (2020)')).toContain('<w:pStyle w:val="Bibliography"/>');
    expect(zip.file('customXml/item1.xml')).not.toBeNull();
    const sources = await zip.file('customXml/item1.xml')!.async('string');
    expect(sources).toContain('APASeventhEdition.xsl');
  });

  it('keeps the SRS document-control page break and cover break exactly once each', async () => {
    const { document } = await exportSrs(skeleton);
    // cover, explicit break after the signatures, break after the table of contents
    expect((document.match(/<w:br w:type="page"\/>/g) ?? []).length).toBe(3);
  });

  it('embeds the format so a re-import restores it; APA and IEEE exports are unchanged', async () => {
    const { zip } = await exportSrs(skeleton);
    const state = await readEmbeddedEditorState(zip);
    expect(state?.documentFormat).toBe('ieee830');
    expect(state?.blocks).toHaveLength(skeleton.length);

    const apa = await JSZip.loadAsync(await generateDocxBuffer([{ type: 'Heading1', text: 'A' }, { type: 'TableOfContents', text: '' }], undefined, { citationStyle: 'apa7' }));
    expect((await readEmbeddedEditorState(apa))?.documentFormat).toBeUndefined();
  });

  it('honors a typography declared by the document instead of the template defaults', async () => {
    const blocks = [
      { type: 'TitlePage', text: '', metadata: { title: 'T', project: 'P', documentPresentation: { typography: { fontFamily: "'Calibri', sans-serif", fontSizePt: 11 } } } },
      { type: 'Heading1', text: 'Uno' },
      { type: 'Paragraph', text: 'Texto.' },
    ];
    const { styles, document } = await exportSrs(blocks);
    expect(styles).toMatch(/<w:docDefaults>[\s\S]*w:ascii="Calibri"[\s\S]*<w:sz w:val="22"\/>/);
    expect(paragraphOf(document, 'Texto.')).toContain('w:ascii="Calibri"');
  });

  it('applies the same declared typography to APA documents, which now match the Canvas', async () => {
    const blocks = [
      { type: 'TitlePage', text: '', metadata: { title: 'T', documentPresentation: { typography: { fontFamily: 'Georgia', fontSizePt: 11, lineHeight: 1.5 } } } },
      { type: 'Paragraph', text: 'Texto.' },
    ];
    const zip = await JSZip.loadAsync(await generateDocxBuffer(blocks, undefined, { citationStyle: 'apa7' }));
    const document = await zip.file('word/document.xml')!.async('string');
    const paragraph = paragraphOf(document, 'Texto.');
    expect(paragraph).toContain('w:ascii="Georgia"');
    expect(paragraph).toContain('<w:sz w:val="22"/>');
    expect(paragraph).toContain('w:line="360"');
  });

  it('exports the specific notes of a table after its general note, with superscript labels and citations', async () => {
    const blocks = [
      {
        type: 'Table',
        text: '| A | B |\n| --- | --- |\n| 1 | 2 |',
        metadata: {
          presentation: {
            note: { label: 'Nota.', text: 'Nota general.' },
            citations: [{ text: '(World Health Organization, 2023)', sourceId: 'who-2023' }],
          },
          specificNotes: [
            { sup: 'a', text: 'MK note' },
            { sup: 'b', text: 'Según (World Health Organization, 2023).' },
          ],
        },
      },
      {
        type: 'Reference',
        metadata: { type: 'Report', author: 'World Health Organization', year: '2023', title: 'Global health report', publisher: 'WHO', sourceId: 'who-2023' },
      },
    ];
    const { document } = await exportSrs(blocks);
    const general = paragraphOf(document, 'Nota general.');
    const first = paragraphOf(document, 'MK note');
    const second = paragraphOf(document, 'Según');
    expect(document.indexOf(general)).toBeLessThan(document.indexOf(first));
    expect(document.indexOf(first)).toBeLessThan(document.indexOf(second));
    expect(first).toMatch(/<w:vertAlign w:val="superscript"\/>[\s\S]*<w:t[^>]*>a<\/w:t>/);
    const sizeOf = (xml: string) => xml.match(/<w:sz w:val="(\d+)"\/>/)?.[1];
    expect(sizeOf(first)).toBe(sizeOf(general));
    expect(first).toContain('w:after="120"');
    expect(second).toContain('CITATION Ref');
  });
});
