import React from 'react';
import Image from 'next/image';
import { FileText, MessageSquare } from 'lucide-react';
import { CommentCard } from '../CommentSidebar';
import {
  estimateBlockHeight,
  getPaginationOptions,
  collectFigureFitScales,
  paginateDocumentPages,
  type Comment,
} from './pageHelpers';
import type { ApaPaperType } from '@/lib/citationStyle';
import { getDocumentFormatProfile, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';
import { resolveDocumentPresentation, resolveImageAlternativeText } from '@/lib/modelPresentation';
import {
  applyPageLayoutOverride,
  geometryForOrientation,
  geometryOrientation,
  hasPageLayoutOverride,
  resolveBlockOrientation,
  resolvePageLayoutOverride,
} from '@/lib/pageLayout';
import { SrsPageFooter, SrsPageHeader } from './SrsPageChrome';
import { resolveSrsLogoSrc } from '@/lib/srsLogoPlaceholder';
import { PX_PER_PT, parseLengthPt } from '@/lib/figureLayout';

/** The SRS header band (logo + title) is taller than the top margin; Word pushes the body down by the same amount. */
const SRS_HEADER_ALLOWANCE_PX = 14;
/** Header/footer distance from the page edge (1.25 cm, as in the template). */
const SRS_HEADER_FOOTER_DISTANCE_PX = 47;

interface DocumentPagesProps {
  result: { blocks: any[] } | null;
  blockHeights: number[];
  blockMeasureRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
  comments: Comment[];
  selectedCommentId: string | null;
  highlightedBlocks: Set<number>;
  focusedReferenceWarningBlockIndex: number | null;
  /** Bloque del dato por completar seleccionado en «Revisión». */
  focusedPlaceholderBlockIndex?: number | null;
  /** Bloques señalados desde el panel de análisis inteligente ("Ver"). */
  focusedFindingBlockIndices?: number[];
  changedBlockTexts: Map<number, string>;
  autoResolvedIds: Set<string>;
  citationStyleLabel?: string;
  /** Document format; when omitted it is derived from `citationStyleLabel` for compatibility. */
  format?: DocumentFormat;
  apaPaperType?: ApaPaperType;
  /** Offered in the empty Canvas of a format that has a deterministic starting template. */
  onCreateTemplate?: () => void;
  renderBlock: (
    block: any,
    index: number,
    tableNum?: number,
    figureNum?: number,
    diffPrevText?: string,
  ) => React.ReactNode;
  onSelectComment: (comment: Comment) => void;
  onSolveComment: (comment: Comment) => void;
  onCompleteComment: (comment: Comment) => void;
  onDeleteComment?: (comment: Comment) => void;
  /** Receives the number of pages the Canvas lays out. */
  onPageCountChange?: (count: number) => void;
  /** Measured height of each Figure's image (by block index). */
  figureImageHeights?: number[];
  /** Scale of each figure shrunk to fit its page, by block index. */
  onFigureFitScalesChange?: (scales: Record<number, number>) => void;
  /**
   * Receives the visible pages container. The canvas zoom is applied to it directly (style.zoom and
   * data-zoomed); the hidden measuring copy stays at 100 % so pagination is unaffected.
   */
  pagesRef?: React.Ref<HTMLDivElement>;
}

export function getCommentsForBlock(block: any, globalIndex: number, comments: Comment[]): Comment[] {
  if (Array.isArray(block?.commentIds)) {
    return comments.filter(comment => block.commentIds.includes(comment.id));
  }
  return comments.filter(comment => comment.blockIndices.includes(globalIndex));
}

export function getPrimaryCommentsForBlock(block: any, globalIndex: number, comments: Comment[]): Comment[] {
  return getCommentsForBlock(block, globalIndex, comments).filter(
    comment => comment.blockIndices[0] === globalIndex || Array.isArray(block?.commentIds),
  );
}

export function resolveRenderedBlockIndex(block: any, pageBlock: any[], resultBlocks: any[]): number {
  if (typeof block?._globalIdx === 'number') return block._globalIdx;
  const directIndex = resultBlocks.indexOf(block);
  if (directIndex >= 0) return directIndex;
  return pageBlock.indexOf(block);
}

export function DocumentPages({
  result,
  blockHeights,
  blockMeasureRefs,
  comments,
  selectedCommentId,
  highlightedBlocks,
  focusedReferenceWarningBlockIndex,
  focusedPlaceholderBlockIndex,
  focusedFindingBlockIndices,
  changedBlockTexts,
  autoResolvedIds,
  citationStyleLabel = 'APA 7',
  format,
  apaPaperType = 'student',
  pagesRef,
  onCreateTemplate,
  renderBlock,
  onSelectComment,
  onSolveComment,
  onCompleteComment,
  onDeleteComment,
  onPageCountChange,
  figureImageHeights,
  onFigureFitScalesChange,
}: DocumentPagesProps) {
  const formatProfile = getDocumentFormatProfile(
    normalizeDocumentFormat(format, citationStyleLabel.toLowerCase() === 'ieee' ? 'ieee' : 'apa7'),
  );
  const isSrs = formatProfile.family === 'srs';
  const documentPresentation = resolveDocumentPresentation(result?.blocks ?? []);
  // The SRS keeps its template page; the other formats follow the page setup the document declares
  // (margins, paper size, orientation), the same values the Word export reads.
  const pageOverride = resolvePageLayoutOverride(documentPresentation.layout, documentPresentation.word);
  const customPage = !isSrs && hasPageLayoutOverride(pageOverride);
  const geometry = customPage ? applyPageLayoutOverride(formatProfile.page, pageOverride) : formatProfile.page;
  const paginationOptions = { ...getPaginationOptions(formatProfile.id), geometry, figureImageHeights };
  const pages = result?.blocks ? paginateDocumentPages(result.blocks, blockHeights, paginationOptions) : [];
  const pageCount = pages.length;
  React.useEffect(() => {
    onPageCountChange?.(pageCount);
  }, [pageCount, onPageCountChange]);
  // The Word export shrinks the same figures the canvas shrinks to fit their page.
  const figureFitScalesKey = JSON.stringify(collectFigureFitScales(pages));
  React.useEffect(() => {
    onFigureFitScalesChange?.(JSON.parse(figureFitScalesKey));
  }, [figureFitScalesKey, onFigureFitScalesChange]);
  const documentLanguage = documentPresentation.locale || undefined;
  const declaredColumns = Number(documentPresentation.layout.columns ?? documentPresentation.word.columns);
  const columnCount = Number.isSafeInteger(declaredColumns) && declaredColumns >= 1 && declaredColumns <= 4
    ? declaredColumns
    : 1;
  const declaredColumnGap = Number(documentPresentation.layout.columnGapInches ?? documentPresentation.word.columnGapInches);
  const columnGapInches = Number.isFinite(declaredColumnGap) && declaredColumnGap >= 0 && declaredColumnGap <= 2
    ? declaredColumnGap
    : 0.24;
  const declaredMargin = Number(documentPresentation.layout.marginInches ?? documentPresentation.word.marginInches);
  const hasDeclaredMargin = Number.isFinite(declaredMargin) && declaredMargin >= 0.2 && declaredMargin <= 3;
  // The SRS page margins come from the template (A4, 3 cm / 2.5 cm); the other formats keep the
  // declared margin or their own default (APA: 1 in; IEEE: the conference template margins).
  const pageMargins = pageOverride.margins ?? (hasDeclaredMargin
    ? { top: declaredMargin, right: declaredMargin, bottom: declaredMargin, left: declaredMargin }
    : {
      top: formatProfile.page.marginPx.top / 96,
      right: formatProfile.page.marginPx.right / 96,
      bottom: formatProfile.page.marginPx.bottom / 96,
      left: formatProfile.page.marginPx.left / 96,
    });
  const pagePadding = isSrs
    ? `${geometry.marginPx.top + SRS_HEADER_ALLOWANCE_PX}px ${geometry.marginPx.right}px ${geometry.marginPx.bottom}px ${geometry.marginPx.left}px`
    : `${pageMargins.top}in ${pageMargins.right}in ${pageMargins.bottom}in ${pageMargins.left}in`;
  const documentOrientation = geometryOrientation(geometry);
  const declaredFontSize = Number(documentPresentation.typography.fontSizePt ?? documentPresentation.word.fontSizePt);
  const fontSizePt = Number.isFinite(declaredFontSize) && declaredFontSize >= 6 && declaredFontSize <= 72
    ? declaredFontSize
    : formatProfile.typography.fontSizePt;
  const declaredLineHeight = Number(documentPresentation.typography.lineHeight ?? documentPresentation.word.lineHeight);
  const lineHeight = Number.isFinite(declaredLineHeight) && declaredLineHeight >= 0.8 && declaredLineHeight <= 4
    ? declaredLineHeight
    : formatProfile.typography.lineHeight;
  const declaredFontFamily = documentPresentation.typography.fontFamily ?? documentPresentation.word.fontFamily;
  const fontFamily = typeof declaredFontFamily === 'string' && declaredFontFamily.trim().length > 0
    ? declaredFontFamily
    : formatProfile.typography.fontFamily;
  const titlePageMetadata = result?.blocks?.find((block: any) => block.type === 'TitlePage')?.metadata ?? {};
  const runningHead = formatProfile.family === 'apa' && apaPaperType === 'professional'
    ? String(titlePageMetadata.runningHead ?? '')
    : '';
  if (!result?.blocks) {
    return (
      <div key="empty-canvas" ref={pagesRef} className="w-full max-w-204 pb-12" data-testid="empty-canvas">
        <div className="relative min-h-264 overflow-hidden border border-slate-200 bg-white shadow-[0_20px_60px_rgba(15,23,42,0.16)]">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-slate-200 via-indigo-200 to-slate-200" />
          <div className="flex min-h-264 items-start justify-center p-24">
            <div className="flex w-full flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/45 px-8 py-20 text-center">
              <span className="mb-5 flex h-14 w-14 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-300 shadow-sm">
                <FileText className="h-7 w-7" />
              </span>
              <p className="text-base font-semibold text-slate-500">El lienzo esta listo</p>
              <p className="mt-1 max-w-sm text-sm text-slate-400">
                Sube contenido o pega texto base para previsualizar el documento con estructura {citationStyleLabel}.
              </p>
              {onCreateTemplate ? (
                <button
                  type="button"
                  onClick={onCreateTemplate}
                  className="mt-5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800"
                >
                  Crear plantilla SRS
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const tableNumByIdx = new Map<number, number>();
  const figureNumByIdx = new Map<number, number>();
  let tableCount = 0;
  let figureCount = 0;

  for (let index = 0; index < result.blocks.length; index += 1) {
    const block = result.blocks[index];
    if (block.type === 'Table') {
      tableCount += 1;
      tableNumByIdx.set(index, tableCount);
    }
    if (block.type === 'Figure') {
      figureCount += 1;
      figureNumByIdx.set(index, figureCount);
    }
  }

  const headerBlock = result.blocks.find((block: any) => block.type === 'HeaderImage');
  const headerSrc = headerBlock?.metadata?.src;
  const headerAlternativeText = resolveImageAlternativeText(headerBlock);
  // Same rule as the Word header: 0.48in tall by default, or the declared width (pt) with proportional height.
  const headerWidthPt = parseLengthPt(headerBlock?.metadata?.width);
  const headerImageSize = headerWidthPt && headerWidthPt > 0
    ? { width: `${Math.round(headerWidthPt * PX_PER_PT)}px`, height: 'auto' }
    : { width: 'auto', height: '0.48in' };
  // The SRS cover page carries no header or footer; the first page is the
  // cover only when the document actually starts with a cover block.
  const hasSrsCover = isSrs && result.blocks.some((block: any) => block.type === 'TitlePage');
  const showSrsBands = (pageIndex: number) => isSrs && (!hasSrsCover || pageIndex > 0);
  const rotatedMeasureWidth = (block: any): React.CSSProperties => {
    const orientation = resolveBlockOrientation(block);
    return orientation && orientation !== documentOrientation
      ? { width: `${geometryForOrientation(geometry, orientation).contentWidthPx}px` }
      : {};
  };

  return (
    <>
      {/* Keyed so React never reuses the empty canvas node (which carries the canvas zoom) to measure. */}
      <div
        key="block-measure"
        style={{
          position: 'fixed',
          top: 0,
          left: '-9999px',
          visibility: 'hidden',
          pointerEvents: 'none',
          width: `${geometry.contentWidthPx}px`,
          fontFamily,
          fontSize: `${fontSizePt}pt`,
          lineHeight,
          color: '#000',
        }}
        aria-hidden="true"
        lang={documentLanguage}
      >
        {result.blocks.map((block, index) => (
          <div
            key={`measure-${index}`}
            ref={element => {
              blockMeasureRefs.current[index] = element;
            }}
            // SRS blocks carry vertical margins; without a block formatting context
            // they collapse through the wrapper and the measured height misses them.
            // A block on a rotated page (metadata.presentation.orientation) is measured at that page's width.
            style={{
              ...(isSrs ? { display: 'flow-root' } : {}),
              ...rotatedMeasureWidth(block),
            }}
          >
            {renderBlock(block, index, undefined)}
          </div>
        ))}
      </div>

      <div
        key="document-pages"
        ref={pagesRef}
        // Above 100 % the pages outgrow the canvas: the column widens to fit and starts at the left edge
        // so the overflow scrolls instead of being clipped on both sides by the centered layout.
        className="flex w-full flex-col items-center gap-10 pb-16 data-[zoomed=true]:w-max data-[zoomed=true]:min-w-full data-[zoomed=true]:self-start"
        data-testid="document-pages"
        lang={documentLanguage}
      >
      {pages.map(({ blocks: pageBlocks, orientation: pageOrientation, geometry: pageGeometry }, pageIndex: number) => {
        // A page turned against the document's orientation is drawn with its own box, like a custom page.
        const rotated = pageOrientation !== documentOrientation;
        const sizedPage = customPage || rotated;
        return (
        <div
          key={pageIndex}
          className={`grid w-full items-start gap-8 animate-in fade-in duration-500 max-xl:grid-cols-1 ${
            sizedPage
              ? (comments.length > 0 ? '' : 'grid-cols-1 justify-items-center')
              : comments.length > 0
                ? (isSrs ? 'max-w-[1158px] grid-cols-[minmax(0,794px)_minmax(0,320px)]' : 'max-w-[1180px] grid-cols-[minmax(0,816px)_minmax(0,320px)]')
                : (isSrs ? 'max-w-[794px] grid-cols-1 justify-items-center' : 'max-w-204 grid-cols-1 justify-items-center')
          }`}
          style={sizedPage
            ? (comments.length > 0
              ? { maxWidth: `${pageGeometry.widthPx + 320 + 32}px`, gridTemplateColumns: `minmax(0, ${pageGeometry.widthPx}px) minmax(0, 320px)` }
              : { maxWidth: `${pageGeometry.widthPx}px` })
            : undefined}
          data-testid={`document-page-${pageIndex + 1}`}
          data-page-orientation={pageOrientation}
        >
          <div className="flex flex-col items-center gap-3">
            <div
              className={`flex items-center justify-between px-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400 ${isSrs || sizedPage ? '' : 'w-204'}`}
              style={isSrs || sizedPage ? { width: `${pageGeometry.widthPx}px` } : undefined}
            >
              <span>Página {pageIndex + 1}</span>
              <span>{pageGeometry.sizeLabel}{pageOrientation === 'landscape' ? ' horizontal' : ''} - {citationStyleLabel}</span>
            </div>
          <div
            // An outline, not a border: a border would take 2 px off the writable box the blocks were measured in.
            className={`relative shrink-0 outline-1 outline-slate-200 bg-white shadow-[0_24px_70px_rgba(15,23,42,0.18)] ${isSrs || sizedPage ? '' : 'min-h-264 w-204'}`}
            style={isSrs || sizedPage
              ? { padding: pagePadding, width: `${pageGeometry.widthPx}px`, minHeight: `${pageGeometry.heightPx}px` }
              : { padding: pagePadding }}
            data-page-format={formatProfile.id}
          >
            {showSrsBands(pageIndex) ? (
              <SrsPageHeader
                top={SRS_HEADER_FOOTER_DISTANCE_PX}
                left={pageGeometry.marginPx.left}
                width={pageGeometry.contentWidthPx}
                logoSrc={!(pageIndex === 0 && headerBlock?.metadata?.excludeFirstPage) ? resolveSrsLogoSrc(result.blocks) : undefined}
                logoAlt={headerBlock ? headerAlternativeText.description : 'Logo'}
                title={typeof documentPresentation.header.title === 'string' ? documentPresentation.header.title : undefined}
                revisionLabel={typeof documentPresentation.header.revisionLabel === 'string' ? documentPresentation.header.revisionLabel : undefined}
                revision={typeof titlePageMetadata.revision === 'string' ? titlePageMetadata.revision : undefined}
                pageLabel={typeof documentPresentation.header.pageLabel === 'string' ? documentPresentation.header.pageLabel : undefined}
                pageNumber={pageIndex + 1}
                fontFamily={fontFamily}
              />
            ) : null}
            {showSrsBands(pageIndex) ? (
              <SrsPageFooter
                bottom={SRS_HEADER_FOOTER_DISTANCE_PX}
                left={pageGeometry.marginPx.left}
                width={pageGeometry.contentWidthPx}
                text={typeof documentPresentation.footer.text === 'string' ? documentPresentation.footer.text : undefined}
                fontFamily={fontFamily}
              />
            ) : null}
            {!isSrs && headerSrc &&
              !headerSrc.startsWith('__') &&
              !(pageIndex === 0 && headerBlock?.metadata?.excludeFirstPage) && (
                <Image
                  src={headerSrc}
                  alt={headerAlternativeText.description}
                  width={96}
                  height={46}
                  unoptimized
                  style={{
                    position: 'absolute',
                    top: '0.35in',
                    left: `${pageMargins.left}in`,
                    ...headerImageSize,
                    objectFit: 'contain',
                  }}
                />
              )}

            {!isSrs && typeof documentPresentation.footer.text === 'string' && documentPresentation.footer.text.trim() ? (
              <div
                style={{
                  position: 'absolute',
                  bottom: '0.4in',
                  left: `${pageMargins.left}in`,
                  right: `${pageMargins.right}in`,
                  textAlign: 'center',
                  fontFamily,
                  fontSize: `${fontSizePt}pt`,
                  lineHeight: '1',
                  color: '#000',
                }}
              >
                {documentPresentation.footer.text.trim()}
              </div>
            ) : null}

            {!isSrs && runningHead && (
              <div
                style={{
                  position: 'absolute',
                  top: '0.5in',
                  left: `${pageMargins.left}in`,
                  fontFamily,
                  fontSize: `${fontSizePt}pt`,
                  lineHeight: '1',
                  color: '#000',
                }}
              >
                {runningHead}
              </div>
            )}

            {!isSrs && (
            <div
              style={{
                position: 'absolute',
                top: '0.5in',
                right: `${pageMargins.right}in`,
                fontFamily,
                fontSize: `${fontSizePt}pt`,
                lineHeight: '1',
                color: '#000',
              }}
            >
              {pageIndex + 1}
            </div>
            )}

            <div className="w-full text-neutral-800 relative">
              <div
                className="space-y-0"
                data-layout={columnCount > 1 ? `${columnCount}-column` : 'single-column'}
                style={columnCount > 1 ? { columnCount, columnGap: `${columnGapInches}in` } : undefined}
              >
                {pageBlocks.map((block, index) => {
                  const globalIdx = resolveRenderedBlockIndex(block, pageBlocks, result.blocks);
                  const isHighlighted = highlightedBlocks.has(globalIdx);
                  const isReferenceWarningFocused = focusedReferenceWarningBlockIndex === globalIdx;
                  const isPlaceholderFocused = focusedPlaceholderBlockIndex === globalIdx;
                  const commentsInBlock = getCommentsForBlock(block, globalIdx, comments);
                  const isCommentSelected = commentsInBlock.some(comment => comment.id === selectedCommentId);
                  const isFindingFocused = focusedFindingBlockIndices?.includes(globalIdx) ?? false;

                  const blockStyle: React.CSSProperties | undefined = isFindingFocused
                    ? {
                        position: 'relative',
                        borderLeft: '3px solid rgb(139,92,246)',
                        paddingLeft: '10px',
                        marginLeft: '-13px',
                        background:
                          'linear-gradient(to right, rgba(139,92,246,0.10) 0%, rgba(139,92,246,0.03) 60%, transparent 100%)',
                        borderRadius: '0 4px 4px 0',
                      }
                    : isCommentSelected
                    ? {
                        position: 'relative',
                        borderLeft: '3px solid rgb(245,158,11)',
                        paddingLeft: '10px',
                        marginLeft: '-13px',
                        background:
                          'linear-gradient(to right, rgba(245,158,11,0.08) 0%, rgba(245,158,11,0.02) 60%, transparent 100%)',
                        borderRadius: '0 4px 4px 0',
                      }
                    : isReferenceWarningFocused
                      ? {
                          position: 'relative',
                          borderLeft: '3px solid rgb(239,68,68)',
                          paddingLeft: '10px',
                          marginLeft: '-13px',
                          background:
                            'linear-gradient(to right, rgba(239,68,68,0.10) 0%, rgba(239,68,68,0.03) 60%, transparent 100%)',
                          borderRadius: '0 4px 4px 0',
                        }
                      : isPlaceholderFocused
                        ? {
                            position: 'relative',
                            borderLeft: '3px solid rgb(245,158,11)',
                            paddingLeft: '10px',
                            marginLeft: '-13px',
                            background:
                              'linear-gradient(to right, rgba(245,158,11,0.10) 0%, rgba(245,158,11,0.03) 60%, transparent 100%)',
                            borderRadius: '0 4px 4px 0',
                          }
                      : isHighlighted
                        ? {
                            position: 'relative',
                            borderLeft: '4px solid rgb(217,119,6)',
                            paddingLeft: '10px',
                            marginLeft: '-14px',
                            background:
                              'linear-gradient(to right, rgba(251,191,36,0.35) 0%, rgba(251,191,36,0.18) 50%, rgba(251,191,36,0.04) 100%)',
                            borderRadius: '0 4px 4px 0',
                            boxShadow: 'inset 0 0 0 1px rgba(251,191,36,0.15)',
                          }
                        : undefined;

                  return (
                    <div
                      key={`blk-container-${pageIndex}-${index}`}
                      className="relative group"
                      style={block?.metadata?.presentation?.columnSpan === 'all'
                        ? { breakAfter: 'avoid', breakInside: 'avoid', columnSpan: 'all' as any }
                        : undefined}
                    >
                      {commentsInBlock.length > 0 && (
                        <div className="absolute -left-12 top-2 flex flex-col gap-1 z-20">
                          {commentsInBlock.map(comment => (
                            <button
                              key={`mark-${comment.id}`}
                              type="button"
                              aria-label={`Abrir comentario ${comment.id}`}
                              onClick={event => {
                                event.stopPropagation();
                                onSelectComment(comment);
                              }}
                              className={`w-7 h-7 rounded-full flex items-center justify-center transition-all shadow-sm hover:scale-110 active:scale-95 ${
                                selectedCommentId === comment.id
                                  ? 'bg-amber-500 text-white animate-pulse'
                                  : 'bg-white text-neutral-400 border border-neutral-200 hover:text-amber-500 hover:border-amber-200'
                              }`}
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                            </button>
                          ))}
                        </div>
                      )}

                      <div
                        id={`block-${globalIdx}`}
                        data-block-index={globalIdx}
                        data-highlighted={isHighlighted ? 'true' : undefined}
                        data-reference-warning={isReferenceWarningFocused ? 'true' : undefined}
                        style={blockStyle}
                      >
                        {renderBlock(
                          block,
                          index,
                          tableNumByIdx.get(globalIdx),
                          figureNumByIdx.get(globalIdx),
                          isHighlighted ? changedBlockTexts.get(globalIdx) : undefined,
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          </div>

          {comments.length > 0 && (
          <aside className="min-h-32 w-80 shrink-0 max-xl:w-204 max-md:w-full" style={{ paddingTop: '34px' }}>
            <div className="rounded-lg border border-slate-200 bg-white/80 p-3 shadow-sm backdrop-blur">
              <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2">
                <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-slate-500">Comentarios</span>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-500">
                  {comments.length}
                </span>
              </div>
              {pageBlocks.map((block, gutterIndex) => {
                const globalIdx = resolveRenderedBlockIndex(block, pageBlocks, result.blocks);
                const commentsInBlock = getPrimaryCommentsForBlock(block, globalIdx, comments);
                const gutterHeight =
                  typeof block._splitHeight === 'number'
                    ? block._splitHeight
                    : blockHeights[globalIdx] && blockHeights[globalIdx] > 0
                      ? blockHeights[globalIdx]
                      : estimateBlockHeight(block, pageGeometry, paginationOptions);

                return (
                  <div
                    key={`gutter-${pageIndex}-${gutterIndex}`}
                    style={{ minHeight: commentsInBlock.length > 0 ? `${Math.max(gutterHeight, 96)}px` : undefined }}
                    className="transition-all duration-300"
                  >
                    {commentsInBlock.map(comment => (
                      <CommentCard
                        key={comment.id}
                        comment={comment}
                        isSelected={selectedCommentId === comment.id}
                        onSelect={onSelectComment}
                        onSolve={onSolveComment}
                        onComplete={onCompleteComment}
                        onDelete={onDeleteComment}
                        isAutoResolved={autoResolvedIds.has(comment.id)}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          </aside>
          )}
        </div>
        );
      })}
      </div>
    </>
  );
}
