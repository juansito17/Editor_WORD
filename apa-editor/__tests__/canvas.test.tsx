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
    expect(html).toContain('Página 1');
    expect(html).toContain('Carta');
    expect(html).toContain('data-highlighted="true"');
    expect(html).toContain('Comentarios');
    expect(html).toContain('Revisar cita');
  });

  it('declares the model-selected document language and header-image alternative text', () => {
    const html = renderToStaticMarkup(
      <DocumentPages
        result={{
          blocks: [
            {
              type: 'HeaderImage',
              metadata: {
                src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==',
                presentation: { altText: { description: 'ヘッダーの識別画像' } },
              },
            },
            {
              type: 'Paragraph',
              text: '本文',
              metadata: { documentPresentation: { locale: 'ja-JP' } },
            },
          ],
        }}
        blockHeights={[32, 32]}
        blockMeasureRefs={createMeasureRef()}
        comments={[]}
        selectedCommentId={null}
        highlightedBlocks={new Set()}
        focusedReferenceWarningBlockIndex={null}
        changedBlockTexts={new Map()}
        autoResolvedIds={new Set()}
        renderBlock={block => <p>{block.text}</p>}
        onSelectComment={() => {}}
        onSolveComment={() => {}}
        onCompleteComment={() => {}}
      />,
    );

    expect(html).toContain('lang="ja-JP"');
    expect(html).toContain('alt="ヘッダーの識別画像"');
    expect(html).not.toContain('Logo encabezado');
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
        pageCount={4}
        wordCount={1250}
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
        historyEntries={[]}
        historyIndex={-1}
        previewReturnIndex={null}
        onPreviewRevision={() => {}}
        onGoToLatest={() => {}}
      />,
    );

    expect(html).toContain('4 páginas');
    expect(html).toContain(`${(1250).toLocaleString('es')} palabras`);
    expect(html).toContain('12 bloques');
    expect(html).toContain('3 comentarios');
    expect(html).not.toContain('tablas');
    expect(html).not.toContain('figuras');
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
        historyEntries={[]}
        historyIndex={-1}
        previewReturnIndex={null}
        onPreviewRevision={() => {}}
        onGoToLatest={() => {}}
      />,
    );

    expect(html).toContain('Vista estructural IEEE');
    expect(html).toContain('2 alertas IEEE');
    expect(html).not.toContain('comentarios');
    expect(html).not.toContain('pendientes');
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
    expect(pages).toContain('data-layout="single-column"');
    expect(pages).not.toContain('column-count:2');
  });

  it.each(['layout', 'word'] as const)('renderiza las columnas declaradas en documentPresentation.%s', presentationKey => {
    const pages = renderToStaticMarkup(
      <DocumentPages
        result={{ blocks: [{
          type: 'Paragraph',
          text: 'Texto [1].',
          metadata: { documentPresentation: { [presentationKey]: { columns: 2, columnGapInches: 0.3 } } },
        }] }}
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

    expect(pages).toContain('data-layout="2-column"');
    expect(pages).toContain('column-count:2');
    expect(pages).toContain('column-gap:0.3in');
  });

  it('solo muestra el running head profesional declarado y conserva su texto literal', () => {
    const baseProps = {
      blockHeights: [32],
      blockMeasureRefs: createMeasureRef(),
      comments: [],
      selectedCommentId: null,
      highlightedBlocks: new Set<number>(),
      focusedReferenceWarningBlockIndex: null,
      changedBlockTexts: new Map<number, string>(),
      autoResolvedIds: new Set<string>(),
      citationStyleLabel: 'APA 7',
      apaPaperType: 'professional' as const,
      renderBlock: () => null,
      onSelectComment: () => {},
      onSolveComment: () => {},
      onCompleteComment: () => {},
    };
    const withoutRunningHead = renderToStaticMarkup(
      <DocumentPages
        {...baseProps}
        result={{ blocks: [{ type: 'TitlePage', metadata: { title: 'Título del documento' } }] }}
      />,
    );
    const withRunningHead = renderToStaticMarkup(
      <DocumentPages
        {...baseProps}
        result={{ blocks: [{ type: 'TitlePage', metadata: { title: 'Título del documento', runningHead: 'cabecera explícita' } }] }}
      />,
    );

    expect(withoutRunningHead).not.toContain('left:1in');
    expect(withRunningHead).toContain('cabecera explícita');
    expect(withRunningHead).not.toContain('CABECERA EXPLÍCITA');
    expect(withRunningHead).toContain('left:1in');
  });

  it('renderiza bloques del canvas con reglas visuales IEEE', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const blocks = [
      {
        type: 'Abstract',
        text: 'Summary [1].',
        metadata: {
          keywords: ['IEEE', 'canvas'],
          documentPresentation: {
            labels: { abstract: 'Abstract-', keywords: 'Index Terms-' },
          },
        },
      },
      { type: 'Heading1', text: 'Introduction' },
      { type: 'Paragraph', text: 'Body text [1].' },
      {
        type: 'Table',
        text: '| Metric | Value |\n| --- | --- |\n| Accuracy | 95 |',
        metadata: { presentation: { caption: { label: 'TABLE', number: 'I', title: 'RESULTS' } } },
      },
      { type: 'Heading1', text: 'References' },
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

  it('renderiza una referencia con rol semántico definido por el modelo sin cambiar su tipo', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const block = {
      type: 'LegalAuthority',
      text: 'Example v. Sample, 123 U.S. 456 (2020).',
      metadata: { role: 'reference', sourceType: 'Case', court: 'Supreme Court' },
    };
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block,
      index: 0,
      allBlocks: [block],
      blockHeights: [],
    })}</>);

    expect(html).toContain('Example v. Sample, 123 U.S. 456 (2020).');
    expect(html).toContain('padding-left:0.5in');
    expect(html).toContain('text-indent:-0.5in');
  });

  it('muestra bloques semánticos personalizados y metadata-only sin convertirlos', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const block = {
      type: 'RequirementMatrix',
      text: '',
      metadata: {
        title: 'Matriz de requisitos',
        rows: [{ id: 'RF-01', priority: 'high' }],
      },
    };
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block,
      index: 0,
      allBlocks: [block],
      blockHeights: [],
    })}</>);

    expect(html).toContain('data-semantic-type="RequirementMatrix"');
    expect(html).toContain('Matriz de requisitos');
    expect(html).toContain('RF-01');
    expect(html).toContain('high');
    expect(html).toContain('<table');
  });

  it('muestra metadata arbitraria de un bloque elegido por el modelo', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const block = {
      type: 'Traceability Map',
      metadata: {
        title: 'Trazabilidad',
        approval: { status: 'draft', owner: 'Arquitectura' },
        sources: ['RF-01', 'UC-03'],
      },
    };
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block,
      index: 0,
      allBlocks: [block],
      blockHeights: [],
    })}</>);

    expect(html).toContain('Approval');
    expect(html).toContain('Status: draft; Owner: Arquitectura');
    expect(html).toContain('RF-01; UC-03');
  });

  it('distingue la portada APA profesional de la portada estudiantil', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const html = renderToStaticMarkup(
      <>{renderDocumentBlock({
        block: {
          type: 'TitlePage',
          metadata: {
            title: 'Professional Paper',
            author: 'A. Author',
            affiliation: 'Example University',
            course: 'Student course',
            instructor: 'Student instructor',
            date: 'Student date',
            authorNote: 'No conflicts of interest.',
            presentation: { labels: { authorNote: 'Author Note' } },
          },
        },
        index: 0,
        allBlocks: [],
        blockHeights: [],
        citationStyle: 'apa7',
        apaPaperType: 'professional',
      })}</>,
    );

    expect(html).toContain('Author Note');
    expect(html).toContain('No conflicts of interest.');
    expect(html).not.toContain('Student course');
    expect(html).not.toContain('Student instructor');
    expect(html).not.toContain('Student date');
  });

  it('mantiene en canvas la numeración de tablas/figuras y los apéndices como Word', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const blocks = [
      {
        type: 'Table',
        text: '| Metric | Value |\n| --- | --- |\n| Accuracy | 95 |',
        metadata: {
          documentPresentation: { labels: { table: 'Tabla', figure: 'Figura' }, numbering: { table: 'auto', figure: 'auto' } },
        },
      },
      { type: 'Figure', metadata: {} },
      { type: 'Appendix', text: 'Datos A', metadata: { presentation: { appendix: { text: 'Apéndice A' } } } },
      { type: 'Appendix', text: 'Datos B', metadata: { presentation: { appendix: { text: 'Apéndice B' } } } },
    ];
    const html = renderToStaticMarkup(
      <>{blocks.map((block, index) => renderDocumentBlock({
        block,
        index,
        allBlocks: blocks,
        blockHeights: [],
        tableNum: block.type === 'Table' ? 1 : undefined,
        figureNum: block.type === 'Figure' ? 1 : undefined,
        citationStyle: 'apa7',
      }))}</>,
    );

    expect(html).toContain('Tabla 1');
    expect(html).toContain('Figura 1');
    expect(html).toContain('Apéndice A');
    expect(html).toContain('Apéndice B');
  });

  it('interpreta etiquetas Unicode decididas por el modelo sin traducirlas', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const blocks = [
      {
        type: 'Abstract',
        text: '本稿の要約です。',
        metadata: {
          keywords: ['検証', '相互運用性'],
          documentPresentation: {
            locale: 'ja-JP',
            labels: { abstract: '要旨', keywords: 'キーワード：', table: '表', figure: '図', note: '注.' },
            numbering: { table: 'auto', figure: 'auto' },
          },
        },
      },
      {
        type: 'Table',
        text: '| 指標 | 値 |\n| --- | --- |\n| 精度 | 95 |',
        metadata: { presentation: { caption: { title: '評価結果' }, note: { text: 'モデルが選択した注記。' } } },
      },
      { type: 'Figure', metadata: { presentation: { caption: { title: '構成' } } } },
    ];
    const html = renderToStaticMarkup(
      <>{blocks.map((block, index) => renderDocumentBlock({
        block,
        index,
        allBlocks: blocks,
        blockHeights: [],
        citationStyle: 'apa7',
      }))}</>,
    );

    expect(html).toContain('要旨');
    expect(html).toContain('キーワード：');
    expect(html).toContain('表 1');
    expect(html).toContain('図 1');
    expect(html).toContain('注.');
    expect(html).toContain('評価結果');
    expect(html).not.toContain('Tabla');
    expect(html).not.toContain('Table');
  });

  it('uses model-declared Unicode alternative text for images in Canvas', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const block = {
      type: 'Figure',
      metadata: {
        src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==',
        presentation: { altText: { description: '多言語の代替テキスト' } },
      },
    };
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block,
      index: 0,
      allBlocks: [block],
      blockHeights: [],
      citationStyle: 'apa7',
    })}</>);

    expect(html).toContain('alt="多言語の代替テキスト"');
  });

  it('sizes and places figures in Canvas the way Word exports them', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
    const render = (metadata: Record<string, unknown>) => {
      const block = { type: 'Figure', metadata: { src, ...metadata } };
      return renderToStaticMarkup(<>{renderDocumentBlock({ block, index: 0, allBlocks: [block], blockHeights: [], citationStyle: 'apa7' })}</>);
    };

    expect(render({})).toContain('width:1px');
    expect(render({})).toContain('margin-left:auto');
    const indented = render({ width: 150, indentLeft: '1in' });
    expect(indented).toContain('width:200px');
    expect(indented).toContain('margin-left:96px');
    expect(render({ align: 'right' })).toContain('margin-right:0');
  });

  it('renders a model-declared inline heading without assuming a period separator', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const block = {
      type: 'Heading4',
      text: 'legacy text is not the presentation source',
      metadata: {
        presentation: {
          inlineHeading: {
            heading: '検証項目：',
            separator: '　',
            text: '本文はモデルが決定した文字列。',
          },
        },
      },
    };
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block,
      index: 0,
      allBlocks: [block],
      blockHeights: [],
      citationStyle: 'apa7',
    })}</>);

    expect(html).toContain('検証項目：');
    expect(html).toContain('　本文はモデルが決定した文字列。');
    expect(html).not.toContain('legacy text is not the presentation source');
  });

  it('uses an inline-heading JSON literal in the Canvas table of contents', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const blocks = [
      { type: 'TableOfContents', metadata: { presentation: { tableOfContents: { title: '目次' } } } },
      {
        type: 'Heading4',
        text: '',
        metadata: {
          presentation: {
            inlineHeading: { heading: '検証：', separator: ' ', text: '相互運用性' },
          },
        },
      },
    ];
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block: blocks[0],
      index: 0,
      allBlocks: blocks,
      blockHeights: [],
      citationStyle: 'apa7',
    })}</>);

    expect(html).toContain('目次');
    expect(html).toContain('検証： 相互運用性');
  });

  it('keeps an explicit citation literal unchanged while Word receives its source link', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const visibleCitation = '〔١〕';
    const block = {
      type: 'Paragraph',
      text: `تؤكد الدراسة ${visibleCitation} النتيجة.`,
      metadata: {
        presentation: {
          citations: [{ text: visibleCitation, sourceIds: ['arabic-study'] }],
        },
      },
    };
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block,
      index: 0,
      allBlocks: [block],
      blockHeights: [],
      citationStyle: 'ieee',
    })}</>);

    expect(html).toContain(visibleCitation);
    expect(html).not.toContain('[1]');
  });

  it('conserva una AuthorNote independiente en el cuerpo cuando el modelo no creó TitlePage', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const block = { type: 'AuthorNote', text: 'Independent model-selected note.', metadata: { label: 'Author Note' } };
    const html = renderToStaticMarkup(<>{renderDocumentBlock({
      block,
      index: 0,
      allBlocks: [block],
      blockHeights: [],
      citationStyle: 'apa7',
      apaPaperType: 'professional',
    })}</>);

    expect(html).toContain('Independent model-selected note.');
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
