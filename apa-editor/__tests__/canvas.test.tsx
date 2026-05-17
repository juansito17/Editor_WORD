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
