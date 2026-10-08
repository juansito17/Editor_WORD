import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { DocumentPages } from '../src/app/editor/DocumentPages';
import { getPaginationOptions, paginateBlocksWithHeights } from '../src/app/editor/pageHelpers';
import { renderDocumentBlock } from '../src/app/editor/renderDocumentBlock';
import { buildSrsSkeleton } from '../src/lib/srsTemplate';
import { A4_SRS_PAGE_GEOMETRY } from '../src/lib/documentFormat';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, layout: _layout, initial: _initial, animate: _animate, exit: _exit, ...props }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => (
      <div {...props}>{children}</div>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function renderSrsDocument(blocks: any[], extra: Record<string, unknown> = {}) {
  const heights = blocks.map(() => 0);
  const renderBlock = (block: any, index: number, tableNum?: number, figureNum?: number) =>
    renderDocumentBlock({
      block,
      index,
      allBlocks: blocks,
      blockHeights: heights,
      tableNum,
      figureNum,
      citationStyle: 'apa7',
      documentFormat: 'ieee830',
    });
  return renderToStaticMarkup(
    <DocumentPages
      result={{ blocks }}
      blockHeights={heights}
      blockMeasureRefs={{ current: [] }}
      comments={[]}
      selectedCommentId={null}
      highlightedBlocks={new Set()}
      focusedReferenceWarningBlockIndex={null}
      changedBlockTexts={new Map()}
      autoResolvedIds={new Set()}
      citationStyleLabel="IEEE 830 (SRS)"
      format="ieee830"
      renderBlock={renderBlock}
      onSelectComment={() => {}}
      onSolveComment={() => {}}
      onCompleteComment={() => {}}
      {...extra}
    />,
  );
}

describe('IEEE 830 canvas', () => {
  const skeleton = buildSrsSkeleton({ projectName: 'Plataforma de gestión', revision: '0.1', author: 'Ana', date: '2026-10-02' });

  it('renders A4 pages with the template geometry and format label', () => {
    const html = renderSrsDocument(skeleton);
    expect(html).toContain('data-page-format="ieee830"');
    expect(html).toContain(`width:${A4_SRS_PAGE_GEOMETRY.widthPx}px`);
    expect(html).toContain(`min-height:${A4_SRS_PAGE_GEOMETRY.heightPx}px`);
    expect(html).toContain('A4 - IEEE 830 (SRS)');
    expect(html).not.toContain('Carta');
    // 3 cm left/right margins from the template
    expect(html).toContain('padding:108px 113px 94px 113px');
  });

  it('has no header or footer on the cover and prints the declared ones afterwards', () => {
    const html = renderSrsDocument(skeleton);
    const firstPage = html.slice(html.indexOf('data-testid="document-page-1"'), html.indexOf('data-testid="document-page-2"'));
    expect(firstPage).not.toContain('data-srs-header');
    expect(firstPage).not.toContain('data-srs-footer');
    expect(firstPage).toContain('data-srs-cover');
    expect(firstPage).toContain('Plataforma de gestión');

    const rest = html.slice(html.indexOf('data-testid="document-page-2"'));
    expect(rest).toContain('data-srs-header');
    expect(rest).toContain('Especificación de requisitos de software');
    expect(rest).toContain('Rev. 0.1');
    expect(rest).toContain('Pág. 2');
    expect(rest).toContain('data-srs-footer');
    expect(rest).toContain('Descripción de requisitos del software');
  });

  it('never invents header text the document did not declare', () => {
    const bare = [
      { type: 'TitlePage', text: '', metadata: { title: 'Mi SRS', project: 'X' } },
      { type: 'Heading1', text: 'Introducción' },
      { type: 'Paragraph', text: 'Texto.' },
    ];
    const html = renderSrsDocument(bare);
    expect(html).not.toContain('Rev.');
    expect(html).not.toContain('Pág.');
    expect(html).not.toContain('Descripción de requisitos del software');
  });

  it('numbers headings automatically without storing the numbers in the text', () => {
    const blocks = [
      { type: 'Heading1', text: 'Introducción' },
      { type: 'Heading2', text: 'Propósito' },
      { type: 'Heading2', text: 'Alcance' },
      { type: 'Heading3', text: 'Detalle' },
      { type: 'Heading1', text: 'Referencias bibliográficas', metadata: { presentation: { numbered: false } } },
      { type: 'Heading1', text: 'Anexos' },
    ];
    const html = renderSrsDocument(blocks);
    // the hidden measuring copy renders every block too: look at the visible pages only
    const visible = html.slice(html.indexOf('data-testid="document-pages"'));
    const headings = [...visible.matchAll(/data-srs-heading="(\d)"[^>]*>(.*?)<\/div>/g)].map(match => match[0]);
    expect(headings).toHaveLength(6);
    expect(headings[0]).toContain('>1</span><span');
    expect(headings[1]).toContain('>1.1</span>');
    expect(headings[2]).toContain('>1.2</span>');
    expect(headings[3]).toContain('>1.2.1</span>');
    expect(headings[4]).not.toMatch(/>\d(\.\d)*<\/span><span/);
    expect(headings[5]).toContain('>2</span>');
    // template sizes: 16 / 14 / 13 pt bold
    expect(headings[0]).toContain('font-size:16pt');
    expect(headings[1]).toContain('font-size:14pt');
    expect(headings[3]).toContain('font-size:13pt');
  });

  it('renders Arial 10 pt body text indented by section depth', () => {
    const html = renderSrsDocument([
      { type: 'Heading1', text: 'A' },
      { type: 'Paragraph', text: 'Bajo uno.' },
      { type: 'Heading2', text: 'B' },
      { type: 'Paragraph', text: 'Bajo dos.' },
    ]);
    expect(html).toContain('font-family:Arial');
    expect(html).toContain('font-size:10pt');
    expect(html).toMatch(/padding-left:24px[^>]*>Bajo uno\./);
    expect(html).toMatch(/padding-left:40px[^>]*>Bajo dos\./);
    expect(html).not.toContain('text-indent:0.5in');
  });

  it('renders form tables with a shaded label column, header-row tables and plain grids', () => {
    const html = renderSrsDocument(skeleton);
    expect(html).toContain('data-srs-table="column"');
    expect(html).toContain('data-srs-table="row"');
    expect(html).toContain('data-srs-table="none"');
    expect(html).toContain('background:#EAEAEA');
    expect(html).toContain('background:#E6E6E6');
    expect(html).toContain('☐ Requisito');
    expect(html).toContain('height:72pt');
    expect(html).toContain('<col style="width:30%"/>');
  });

  it('renders the table of contents from the headings with numbers and page numbers', () => {
    const html = renderSrsDocument(skeleton);
    expect(html).toContain('data-srs-toc');
    expect(html).toContain('Contenido');
    const toc = html.slice(html.indexOf('data-srs-toc'), html.indexOf('data-srs-toc') + 6000);
    expect(toc).toContain('Ficha del documento');
    expect(toc).toContain('Introducción');
    expect(toc).toContain('1.1');
    expect(toc).toContain('text-transform:uppercase');
  });

  it('offers the deterministic template on an empty Canvas only when requested', () => {
    const empty = (onCreateTemplate?: () => void) => renderToStaticMarkup(
      <DocumentPages
        result={null}
        blockHeights={[]}
        blockMeasureRefs={{ current: [] }}
        comments={[]}
        selectedCommentId={null}
        highlightedBlocks={new Set()}
        focusedReferenceWarningBlockIndex={null}
        changedBlockTexts={new Map()}
        autoResolvedIds={new Set()}
        citationStyleLabel="IEEE 830 (SRS)"
        format="ieee830"
        onCreateTemplate={onCreateTemplate}
        renderBlock={() => null}
        onSelectComment={() => {}}
        onSolveComment={() => {}}
        onCompleteComment={() => {}}
      />,
    );
    expect(empty(() => {})).toContain('Crear plantilla SRS');
    expect(empty()).not.toContain('Crear plantilla SRS');
  });

  it('keeps the APA page geometry and chrome unchanged', () => {
    const html = renderToStaticMarkup(
      <DocumentPages
        result={{ blocks: [{ type: 'Paragraph', text: 'Hola' }] }}
        blockHeights={[32]}
        blockMeasureRefs={{ current: [] }}
        comments={[]}
        selectedCommentId={null}
        highlightedBlocks={new Set()}
        focusedReferenceWarningBlockIndex={null}
        changedBlockTexts={new Map()}
        autoResolvedIds={new Set()}
        citationStyleLabel="APA 7"
        renderBlock={block => <p>{block.text}</p>}
        onSelectComment={() => {}}
        onSolveComment={() => {}}
        onCompleteComment={() => {}}
      />,
    );
    expect(html).toContain('Carta - APA 7');
    expect(html).toContain('min-h-264 w-204');
    expect(html).not.toContain('data-srs-header');
  });
});

describe('IEEE 830 pagination', () => {
  const heightOf = (blocks: any[], value: number) => blocks.map(() => value);

  it('uses the A4 writable height instead of the Letter one', () => {
    const blocks = Array.from({ length: 12 }, (_, index) => ({ type: 'Paragraph', text: `Párrafo ${index}` }));
    const heights = heightOf(blocks, 200);
    const letter = paginateBlocksWithHeights(blocks, heights);
    const a4 = paginateBlocksWithHeights(blocks, heights, getPaginationOptions('ieee830'));
    // 864 px fit 4 blocks of 200 px; 920 px fit 4 as well but never fewer pages than needed
    expect(letter[0]).toHaveLength(4);
    expect(a4[0]).toHaveLength(4);
    const tall = heightOf(blocks, 230);
    expect(paginateBlocksWithHeights(blocks, tall)[0]).toHaveLength(3); // 3 * 230 = 690, 4 * 230 = 920 > 864
    expect(paginateBlocksWithHeights(blocks, tall, getPaginationOptions('ieee830'))[0]).toHaveLength(4); // 920 fits exactly
  });

  it('does not start the references or the appendices on a new page in an SRS', () => {
    const blocks = [
      { type: 'Paragraph', text: 'Cuerpo.' },
      { type: 'ReferenceHeading', text: 'Referencias bibliográficas' },
      { type: 'Reference', text: 'Autor, A. (2020). Título. Editorial.', metadata: {} },
      { type: 'Appendix', text: 'Contenido del anexo.', metadata: {} },
    ];
    const heights = [32, 32, 32, 32];
    expect(paginateBlocksWithHeights(blocks, heights)).toHaveLength(3);
    expect(paginateBlocksWithHeights(blocks, heights, getPaginationOptions('ieee830'))).toHaveLength(1);
  });

  it('keeps the cover, the explicit page break and the table of contents as their own pages', () => {
    const blocks = buildSrsSkeleton();
    const pages = paginateBlocksWithHeights(blocks, blocks.map(() => 0), getPaginationOptions('ieee830'));
    expect(pages[0].map(block => block.type)).toEqual(['TitlePage']);
    // document control (heading, table, paragraph, table) is page 2
    expect(pages[1][0].type).toBe('Heading1');
    expect(pages[1].some(block => block.type === 'Table')).toBe(true);
    // the contents are alone on their page (the explicit page break adds no content)
    expect(pages[2].filter(block => block.type !== 'PageBreak').map(block => block.type)).toEqual(['TableOfContents']);
    // the first numbered section starts the next page
    expect(pages[3][0]).toMatchObject({ type: 'Heading1', text: 'Introducción' });
  });
});

describe('SRS placeholders in the Canvas', () => {
  it('shows [Completar] markers as badges instead of prose', () => {
    const block = { type: 'Paragraph', text: 'Alcance definido. [Completar: audiencia destinataria] Fin.' };
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block,
      index: 0,
      allBlocks: [block],
      blockHeights: [0],
      citationStyle: 'apa7',
      documentFormat: 'ieee830',
    })}</>);
    expect(html).not.toContain('[Completar');
    expect(html).toContain('data-srs-placeholder="true"');
    expect(html).toContain('title="Por completar: audiencia destinataria"');
    expect(html).toContain('Alcance definido.');
  });
});
