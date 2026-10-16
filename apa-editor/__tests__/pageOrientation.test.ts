import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { generateDocxBuffer } from '../src/lib/docxGenerator';
import { A4_SRS_PAGE_GEOMETRY, LETTER_PAGE_GEOMETRY } from '../src/lib/documentFormat';
import {
  geometryForOrientation,
  resolveBlockOrientation,
  resolveOrientationSections,
  setBlocksOrientation,
} from '../src/lib/pageLayout';
import { paginateDocumentPages } from '../src/app/editor/pageHelpers';
import { handleSingleLoopSetPageOrientation } from '../src/lib/chat-edit/singleLoopToolHandlers';
import { getAvailableToolDeclarations } from '../src/lib/chat-edit/plannerToolDeclarations';
import { toolStepInfo } from '../src/lib/chat-edit/toolStepPresentation';

const wideTable = [
  '| Identificador | Requisito | Fuente | Prioridad | Escenario |',
  '| --- | --- | --- | --- | --- |',
  '| RNF-01 | Rendimiento | SRS | Alta | CP-RNF-01 |',
].join('\n');

const landscape = { presentation: { orientation: 'landscape' } };

const blocks = () => [
  { type: 'Heading1', text: 'Requisitos funcionales' },
  { type: 'Paragraph', text: 'Texto vertical antes.' },
  { type: 'Heading2', text: 'Requisitos no funcionales', metadata: landscape },
  { type: 'Table', text: wideTable, metadata: { ...landscape, title: 'Requisitos no funcionales' } },
  { type: 'Paragraph', text: 'Texto vertical después.' },
];

async function exportDocx(input: any[], documentFormat: 'apa7' | 'ieee830' = 'apa7') {
  const buffer = await generateDocxBuffer(input, undefined, { citationStyle: 'apa7', documentFormat });
  const zip = await JSZip.loadAsync(buffer);
  const document = await zip.file('word/document.xml')!.async('string');
  const headers = await Promise.all(Object.keys(zip.files).filter(name => /^word\/header\d+\.xml$/.test(name)).map(name => zip.file(name)!.async('string')));
  return { document, headers };
}

const sections = (xml: string) => [...xml.matchAll(/<w:sectPr[\s>][\s\S]*?<\/w:sectPr>/g)].map(match => match[0]);
const pageSize = (sectPr: string) => sectPr.match(/<w:pgSz [^>]*\/>/)?.[0] ?? '';
const textOf = (xml: string) => [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map(match => match[1]).join('');

describe('page orientation model', () => {
  it('reads the orientation a block declares', () => {
    expect(resolveBlockOrientation({ metadata: landscape })).toBe('landscape');
    expect(resolveBlockOrientation({ metadata: { presentation: { orientation: 'sideways' } } })).toBeUndefined();
    expect(resolveBlockOrientation({ type: 'Paragraph' })).toBeUndefined();
  });

  it('groups consecutive blocks into sections', () => {
    expect(resolveOrientationSections(blocks(), 'portrait')).toEqual([
      { start: 0, end: 1, orientation: 'portrait' },
      { start: 2, end: 3, orientation: 'landscape' },
      { start: 4, end: 4, orientation: 'portrait' },
    ]);
  });

  it('sets and clears the orientation of a range without touching other metadata', () => {
    const input = blocks();
    const turned = setBlocksOrientation(input, 0, 1, 'landscape', 'portrait');
    expect(turned[0].metadata).toEqual(landscape);
    expect(turned[4]).toBe(input[4]);

    const back = setBlocksOrientation(blocks(), 2, 3, 'portrait', 'portrait');
    expect(back[2].metadata).toEqual({});
    expect(back[3].metadata).toEqual({ title: 'Requisitos no funcionales' });
  });

  it('rotates the page box keeping margins and the header allowance', () => {
    const rotated = geometryForOrientation(A4_SRS_PAGE_GEOMETRY, 'landscape');
    expect(rotated.widthPx).toBe(A4_SRS_PAGE_GEOMETRY.heightPx);
    expect(rotated.heightPx).toBe(A4_SRS_PAGE_GEOMETRY.widthPx);
    expect(rotated.marginPx).toEqual(A4_SRS_PAGE_GEOMETRY.marginPx);
    const widthAllowance = 794 - 113 - 113 - A4_SRS_PAGE_GEOMETRY.contentWidthPx;
    expect(rotated.contentWidthPx).toBe(1123 - 113 - 113 - widthAllowance);
    expect(rotated.contentHeightPx).toBe(A4_SRS_PAGE_GEOMETRY.contentHeightPx - (1123 - 794));
    expect(geometryForOrientation(LETTER_PAGE_GEOMETRY, 'portrait')).toBe(LETTER_PAGE_GEOMETRY);
  });
});

describe('Canvas pagination by orientation', () => {
  it('gives the landscape stretch pages of its own with the rotated geometry', () => {
    const pages = paginateDocumentPages(blocks(), [40, 40, 40, 120, 40], { geometry: LETTER_PAGE_GEOMETRY });
    expect(pages.map(page => page.orientation)).toEqual(['portrait', 'landscape', 'portrait']);
    expect(pages.map(page => page.blocks.map((block: any) => block.type))).toEqual([
      ['Heading1', 'Paragraph'],
      ['Heading2', 'Table'],
      ['Paragraph'],
    ]);
    expect(pages[1].geometry.widthPx).toBe(1056);
    expect(pages[0].geometry).toBe(LETTER_PAGE_GEOMETRY);
  });

  it('turns a page that only holds a page break instead of leaving it blank', () => {
    const input = [
      { type: 'Paragraph', text: 'Antes.' },
      { type: 'PageBreak' },
      { type: 'Table', text: wideTable, metadata: landscape },
    ];
    const pages = paginateDocumentPages(input, [40, 0, 120], { geometry: LETTER_PAGE_GEOMETRY });
    expect(pages.map(page => page.orientation)).toEqual(['portrait', 'landscape']);
    expect(pages[1].blocks.map((block: any) => block.type)).toEqual(['PageBreak', 'Table']);
  });

  it('keeps a document without orientation marks on one orientation', () => {
    const pages = paginateDocumentPages([{ type: 'Paragraph', text: 'Hola' }], [40], { geometry: LETTER_PAGE_GEOMETRY });
    expect(pages).toHaveLength(1);
    expect(pages[0].orientation).toBe('portrait');
  });
});

describe('Word export of landscape sections', () => {
  it('writes one section per stretch with the landscape page swapped', async () => {
    const { document } = await exportDocx(blocks());
    const found = sections(document);
    expect(found).toHaveLength(3);
    expect(pageSize(found[0])).toBe('<w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/>');
    expect(pageSize(found[1])).toBe('<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>');
    expect(pageSize(found[2])).toBe('<w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/>');
    // The landscape table and its heading sit between the first and the second section break.
    const firstBreak = document.indexOf(found[0]);
    const secondBreak = document.indexOf(found[1]);
    const tableAt = document.indexOf('<w:tbl>', firstBreak);
    expect(tableAt).toBeGreaterThan(firstBreak);
    expect(tableAt).toBeLessThan(secondBreak);
    expect(textOf(document.slice(0, firstBreak))).not.toContain('Requisitos no funcionales');
    expect(textOf(document.slice(secondBreak))).toContain('Texto vertical después.');
  });

  it('spans SRS tables and the header band over the landscape text width', async () => {
    const { document, headers } = await exportDocx(blocks(), 'ieee830');
    const found = sections(document);
    expect(found).toHaveLength(3);
    expect(pageSize(found[1])).toBe('<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>');
    expect(pageSize(found[0])).toBe('<w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>');
    // Landscape text width: 16838 - 1701 - 1701 = 13436, the table keeps its section indent.
    const tableWidth = Number(document.match(/<w:tblW w:type="dxa" w:w="(\d+)"\/>/)?.[1]);
    const tableIndent = Number(document.match(/<w:tblInd w:type="dxa" w:w="(\d+)"\/>/)?.[1] ?? 0);
    expect(tableWidth + tableIndent).toBe(13436);
    expect(headers.some(header => header.includes('w:w="13436"'))).toBe(true);
    expect(headers.some(header => header.includes('w:w="8504"'))).toBe(true);
  });

  it('does not add a blank page for a page break next to the section break', async () => {
    const input = [
      { type: 'Paragraph', text: 'Antes.' },
      { type: 'PageBreak' },
      { type: 'Table', text: wideTable, metadata: landscape },
    ];
    const { document } = await exportDocx(input);
    expect(sections(document)).toHaveLength(2);
    expect(document).not.toContain('w:type="page"');
  });

  it('drops the page break an index leaves before a landscape section', async () => {
    const input = [
      { type: 'TableOfContents' },
      { type: 'Table', text: wideTable, metadata: landscape },
    ];
    const { document } = await exportDocx(input);
    expect(sections(document)).toHaveLength(2);
    expect(document).not.toMatch(/<w:br w:type="page"\/><\/w:r><\/w:p><w:p><w:pPr><w:sectPr/);
  });

  it('keeps a single section when nothing is turned', async () => {
    const { document } = await exportDocx([{ type: 'Paragraph', text: 'Hola' }]);
    expect(sections(document)).toHaveLength(1);
  });
});

describe('set_page_orientation tool', () => {
  const srsDocument = () => [
    { id: 'b-intro', type: 'Heading1', text: 'Requisitos específicos' },
    { id: 'b-text', type: 'Paragraph', text: 'Texto en vertical.' },
    { id: 'b-rnf', type: 'Heading2', text: 'Requisitos no funcionales' },
    { id: 'b-table', type: 'Table', text: wideTable, metadata: { presentation: { table: { header: 'row' } } } },
    { id: 'b-after', type: 'Heading2', text: 'Otros requisitos' },
  ];
  const run = (args: Record<string, unknown>, input = srsDocument()) => handleSingleLoopSetPageOrientation({
    callArgs: args,
    blocks: input,
    sessionId: undefined,
    snapshotMessage: '',
    documentFormat: 'ieee830',
    info: () => {},
  });

  it('turns the requested range by ids and keeps the rest and the table metadata', () => {
    const result = run({ orientation: 'landscape', fromId: 'b-rnf', toId: 'b-table' });
    expect(result.modified).toBe(true);
    expect(result.blocks.map(block => resolveBlockOrientation(block) ?? null)).toEqual([null, null, 'landscape', 'landscape', null]);
    expect(result.blocks[3].metadata.presentation.table).toEqual({ header: 'row' });
    expect(result.blocks[3].text).toBe(wideTable);
    expect(result.message).toContain('[2–3]');
  });

  it('turns it back to portrait without leaving the key behind', () => {
    const turned = run({ orientation: 'landscape', from: 2, to: 3 }).blocks;
    const back = run({ orientation: 'portrait', from: 2, to: 3 }, turned);
    expect(back.modified).toBe(true);
    expect(back.blocks[2].metadata).toEqual({});
    expect(back.blocks[3].metadata).toEqual({ presentation: { table: { header: 'row' } } });
  });

  it('rejects an unknown orientation or a range outside the document', () => {
    expect(run({ orientation: 'sideways', from: 0 }).modified).toBe(false);
    expect(run({ orientation: 'landscape', from: 3, to: 9 }).message).toContain('fuera del documento');
    expect(run({ orientation: 'landscape', fromId: 'b-nope' }).message).toContain('b-nope');
  });

  it('reports an unchanged range instead of editing', () => {
    const result = run({ orientation: 'portrait', from: 0, to: 4 });
    expect(result.modified).toBe(false);
  });

  it('is declared for the agent and shown as «Cambiar orientación»', () => {
    const declarations = getAvailableToolDeclarations({ documentFormat: 'ieee830', includeSrsTemplateTool: true });
    const tool = declarations.find(declaration => declaration.name === 'set_page_orientation');
    expect(tool?.parameters.required).toEqual(['orientation']);
    expect(getAvailableToolDeclarations({ documentFormat: 'apa7' }).some(declaration => declaration.name === 'set_page_orientation')).toBe(false);
    expect(toolStepInfo('set_page_orientation', { orientation: 'landscape', from: 2, to: 3 })).toEqual({ label: 'Cambiar orientación', detail: 'horizontal · bloques 2–3' });
  });
});

describe('Canvas pagination of long tables', () => {
  const rows = Array.from({ length: 6 }, (_, i) => `| RNF-0${i} | a | b | c | d |`);
  const tallTable = ['| A | B | C | D | E |', '| --- | --- | --- | --- | --- |', ...rows].join('\n');

  it('splits again the rest of a table that is still taller than a page', () => {
    const input = [
      { type: 'Heading1', text: 'x' },
      { type: 'Paragraph', text: 'y' },
      { type: 'Table', text: tallTable },
    ];
    const pages = paginateDocumentPages(input, [60, 60, 1500], { geometry: LETTER_PAGE_GEOMETRY });
    const tableParts = pages.flatMap(page => page.blocks.filter((block: any) => block.type === 'Table'));
    expect(tableParts.length).toBeGreaterThanOrEqual(3);
    for (const page of pages) {
      const used = page.blocks.reduce((sum: number, block: any) => sum + (block._splitHeight ?? 60), 0);
      expect(used).toBeLessThanOrEqual(LETTER_PAGE_GEOMETRY.contentHeightPx);
    }
    // Every data row appears exactly once across the parts.
    const dataRows = tableParts.flatMap((part: any) => part.text.split('\n').filter((line: string) => line.startsWith('| RNF')));
    expect(dataRows).toEqual(rows);
  });
});
