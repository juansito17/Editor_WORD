import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { CanvasChangeBanner, CanvasProcessingOverlay, CanvasToolbar } from '../src/app/editor/CanvasControls';
import {
  DocumentPages,
  getCommentsForBlock,
  getPrimaryCommentsForBlock,
  resolveRenderedBlockIndex,
} from '../src/app/editor/DocumentPages';
import type { Comment } from '../src/app/editor/pageHelpers';

function createMeasureRef(): React.MutableRefObject<(HTMLDivElement | null)[]> {
  return { current: [] };
}

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, layout: _layout, initial: _initial, animate: _animate, exit: _exit, ...props }: React.HTMLAttributes<HTMLDivElement> & Record<string, unknown>) => (
      <div {...props}>{children}</div>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const comments: Comment[] = [
  {
    id: 'c1',
    text: 'Revisar cita',
    blockIndices: [1],
    selection: 'texto citado',
    status: 'pending',
  },
  {
    id: 'c2',
    text: 'Pulir estilo',
    blockIndices: [2],
    selection: 'frase larga',
    status: 'completed',
  },
];

describe('canvas workspace', () => {
  it('renderiza un estado vacio profesional y accionable', () => {
    const html = renderToStaticMarkup(
      <DocumentPages
        result={null}
        blockHeights={[]}
        blockMeasureRefs={createMeasureRef()}
        comments={[]}
        selectedCommentId={null}
        highlightedBlocks={new Set()}
        focusedReferenceWarningBlockIndex={null}
        changedBlockTexts={new Map()}
        autoResolvedIds={new Set()}
        renderBlock={() => null}
        onSelectComment={() => {}}
        onSolveComment={() => {}}
        onCompleteComment={() => {}}
      />,
    );

    expect(html).toContain('data-testid="empty-canvas"');
    expect(html).toContain('El lienzo esta listo');
    expect(html).toContain('estructura APA 7');
  });

  it('renderiza paginas con metadatos, bloques y gutter de comentarios', () => {
    const html = renderToStaticMarkup(
      <DocumentPages
        result={{
          blocks: [
            { type: 'Title', text: 'Titulo' },
            { type: 'Paragraph', text: 'Parrafo con una cita', commentIds: ['c1'] },
          ],
        }}
        blockHeights={[32, 32]}
        blockMeasureRefs={createMeasureRef()}
        comments={comments}
        selectedCommentId="c1"
        highlightedBlocks={new Set([1])}
        focusedReferenceWarningBlockIndex={null}
        changedBlockTexts={new Map([[1, 'Texto anterior']])}
        autoResolvedIds={new Set()}
        renderBlock={block => <p>{block.text}</p>}
        onSelectComment={() => {}}
        onSolveComment={() => {}}
        onCompleteComment={() => {}}
      />,
    );

    expect(html).toContain('data-testid="document-pages"');
    expect(html).toContain('Pagina 1');
    expect(html).toContain('Carta');
    expect(html).toContain('data-highlighted="true"');
    expect(html).toContain('Comentarios');
    expect(html).toContain('Revisar cita');
  });

  it('resuelve comentarios por ids embebidos y por indices heredados', () => {
    expect(getCommentsForBlock({ commentIds: ['c1'] }, 9, comments).map(comment => comment.id)).toEqual(['c1']);
    expect(getCommentsForBlock({}, 2, comments).map(comment => comment.id)).toEqual(['c2']);
    expect(getPrimaryCommentsForBlock({}, 1, comments).map(comment => comment.id)).toEqual(['c1']);
  });

  it('conserva el indice global de bloques paginados o divididos', () => {
    const original = [{ type: 'Paragraph', text: 'A' }];
    const pageOnlyBlock = { type: 'Paragraph', text: 'B' };
    expect(resolveRenderedBlockIndex({ _globalIdx: 7 }, [], original)).toBe(7);
    expect(resolveRenderedBlockIndex(original[0], [], original)).toBe(0);
    expect(resolveRenderedBlockIndex(pageOnlyBlock, [pageOnlyBlock], original)).toBe(0);
  });

  it('expone controles de canvas con estados y contadores', () => {
    const html = renderToStaticMarkup(
      <CanvasToolbar
        blockCount={12}
        commentCount={3}
        pendingCommentCount={2}
        referenceWarningCount={1}
        canUndo={false}
        canRedo
        hasResult
        onUndo={() => {}}
        onRedo={() => {}}
        onDownload={() => {}}
      />,
    );

    expect(html).toContain('12 bloques');
    expect(html).toContain('3 comentarios');
    expect(html).toContain('Exportar a Word');
    expect(html).toContain('disabled=""');
  });

  it('muestra el estilo activo en la barra de canvas', () => {
    const html = renderToStaticMarkup(
      <CanvasToolbar
        citationStyleLabel="IEEE"
        citationStyleShortLabel="IEEE"
        blockCount={1}
        commentCount={0}
        pendingCommentCount={0}
        referenceWarningCount={2}
        canUndo={false}
        canRedo={false}
        hasResult={false}
        onUndo={() => {}}
        onRedo={() => {}}
        onDownload={() => {}}
      />,
    );

    expect(html).toContain('Vista estructural IEEE');
    expect(html).toContain('2 alertas IEEE');
  });

  it('propaga el estilo activo al estado vacio y metadatos del canvas', () => {
    const empty = renderToStaticMarkup(
      <DocumentPages
        result={null}
        blockHeights={[]}
        blockMeasureRefs={createMeasureRef()}
        comments={[]}
        selectedCommentId={null}
        highlightedBlocks={new Set()}
        focusedReferenceWarningBlockIndex={null}
        changedBlockTexts={new Map()}
        autoResolvedIds={new Set()}
        citationStyleLabel="IEEE"
        renderBlock={() => null}
        onSelectComment={() => {}}
        onSolveComment={() => {}}
        onCompleteComment={() => {}}
      />,
    );

    const pages = renderToStaticMarkup(
      <DocumentPages
        result={{ blocks: [{ type: 'Paragraph', text: 'Texto [1].' }] }}
        blockHeights={[32]}
        blockMeasureRefs={createMeasureRef()}
        comments={[]}
        selectedCommentId={null}
        highlightedBlocks={new Set()}
        focusedReferenceWarningBlockIndex={null}
        changedBlockTexts={new Map()}
        autoResolvedIds={new Set()}
        citationStyleLabel="IEEE"
        renderBlock={block => <p>{block.text}</p>}
        onSelectComment={() => {}}
        onSolveComment={() => {}}
        onCompleteComment={() => {}}
      />,
    );

    expect(empty).toContain('estructura IEEE');
    expect(pages).toContain('Carta - IEEE');
    expect(pages).toContain('data-layout="ieee-two-column"');
    expect(pages).toContain('column-count:2');
  });

  it('renderiza bloques del canvas con reglas visuales IEEE', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const blocks = [
      { type: 'Abstract', text: 'Summary [1].', metadata: { keywords: ['IEEE', 'canvas'] } },
      { type: 'Heading1', text: 'Introduction' },
      { type: 'Paragraph', text: 'Body text [1].' },
      { type: 'Table', text: '| Metric | Value |\n| --- | --- |\n| Accuracy | 95 |', metadata: { title: 'Table 1. Results' } },
      { type: 'Reference', text: '[1] A. Author, "Title," Journal, 2024.' },
    ];

    const html = renderToStaticMarkup(
      <>
        {blocks.map((block, index) =>
          renderDocumentBlock({
            block,
            index,
            allBlocks: blocks,
            blockHeights: [],
            tableNum: block.type === 'Table' ? 1 : undefined,
            autoRefHeading: block.type === 'Reference',
            citationStyle: 'ieee',
          }),
        )}
      </>,
    );

    expect(html).toContain('Abstract-');
    expect(html).toContain('Index Terms-');
    expect(html).toContain('TABLE I');
    expect(html).toContain('RESULTS');
    expect(html).toContain('References');
    expect(html).toContain('font-size:10pt');
    expect(html).toContain('line-height:1.2');
    expect(html).toContain('font-size:8pt');
    expect(html).toContain('text-align:justify');
    expect(html).not.toContain('Referencias');
    expect(html).not.toContain('text-indent:0.5in');
  });

  it('muestra banner de cambios y overlay de procesamiento cuando aplica', () => {
    const banner = renderToStaticMarkup(<CanvasChangeBanner count={2} onDismiss={() => {}} />);
    const overlay = renderToStaticMarkup(
      <CanvasProcessingOverlay visible progressStatus="Estructurando documento" />,
    );

    expect(banner).toContain('2 bloques modificados');
    expect(overlay).toContain('role="status"');
    expect(overlay).toContain('Estructurando documento');
  });
});
