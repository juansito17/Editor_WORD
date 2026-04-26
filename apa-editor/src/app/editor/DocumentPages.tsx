import React from 'react';
import Image from 'next/image';
import { FileText, MessageSquare } from 'lucide-react';
import { CommentCard } from '../CommentSidebar';
import {
  PAGE_CONTENT_WIDTH,
  estimateBlockHeight,
  paginateBlocksWithHeights,
  parsePipeTableRows,
  type Comment,
} from './pageHelpers';

interface DocumentPagesProps {
  result: { blocks: any[] } | null;
  blockHeights: number[];
  blockMeasureRefs: React.MutableRefObject<(HTMLDivElement | null)[]>;
  comments: Comment[];
  selectedCommentId: string | null;
  highlightedBlocks: Set<number>;
  focusedReferenceWarningBlockIndex: number | null;
  changedBlockTexts: Map<number, string>;
  autoResolvedIds: Set<string>;
  renderBlock: (
    block: any,
    index: number,
    tableNum?: number,
    figureNum?: number,
    autoRefHeading?: boolean,
    diffPrevText?: string,
  ) => React.ReactNode;
  onSelectComment: (comment: Comment) => void;
  onSolveComment: (comment: Comment) => void;
  onCompleteComment: (comment: Comment) => void;
}

export function DocumentPages({
  result,
  blockHeights,
  blockMeasureRefs,
  comments,
  selectedCommentId,
  highlightedBlocks,
  focusedReferenceWarningBlockIndex,
  changedBlockTexts,
  autoResolvedIds,
  renderBlock,
  onSelectComment,
  onSolveComment,
  onCompleteComment,
}: DocumentPagesProps) {
  if (!result?.blocks) {
    return (
      <div
        className="w-full max-w-204 min-h-264 bg-white shadow-[0_4px_24px_rgba(0,0,0,0.45)] border border-neutral-300 relative mb-8"
        style={{ padding: '1in' }}
      >
        <div className="flex flex-col items-center justify-center text-neutral-300 border-2 border-dashed border-neutral-100 rounded-xl py-64">
          <FileText className="w-16 h-16 mb-4 opacity-20" />
          <p className="text-lg font-medium">El lienzo esta listo</p>
          <p className="text-sm opacity-60 mt-1">Sube contenido para iniciar la magia APA</p>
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
    if (block.type === 'Table' || (block.type === 'Paragraph' && parsePipeTableRows(String(block.text ?? '')))) {
      tableCount += 1;
      tableNumByIdx.set(index, tableCount);
    }
    if (block.type === 'Figure') {
      figureCount += 1;
      figureNumByIdx.set(index, figureCount);
    }
  }

  const refsHeadingRegex = /^(referencias|references|bibliografia|bibliography)$/i;
  let firstRefGlobalIdx = -1;
  for (let index = 0; index < result.blocks.length; index += 1) {
    if (result.blocks[index].type !== 'Reference') continue;
    const prev = index > 0 ? result.blocks[index - 1] : null;
    const prevIsRefHeading =
      prev &&
      ['Heading1', 'Title'].includes(prev.type) &&
      refsHeadingRegex.test((prev.text || '').trim());
    if (!prevIsRefHeading) firstRefGlobalIdx = index;
    break;
  }

  const headerBlock = result.blocks.find((block: any) => block.type === 'HeaderImage');
  const headerSrc = headerBlock?.metadata?.src;
  const pages = paginateBlocksWithHeights(result.blocks, blockHeights);

  return (
    <>
      <div
        style={{
          position: 'fixed',
          top: 0,
          left: '-9999px',
          visibility: 'hidden',
          pointerEvents: 'none',
          width: `${PAGE_CONTENT_WIDTH}px`,
          fontFamily: "'Times New Roman', 'Times', serif",
          fontSize: '12pt',
          lineHeight: '2',
          color: '#000',
        }}
        aria-hidden="true"
      >
        {result.blocks.map((block, index) => (
          <div
            key={`measure-${index}`}
            ref={element => {
              blockMeasureRefs.current[index] = element;
            }}
          >
            {renderBlock(block, index, undefined)}
          </div>
        ))}
      </div>

      {pages.map((pageBlocks: any[], pageIndex: number) => (
        <div
          key={pageIndex}
          className="flex gap-12 mb-12 animate-in fade-in duration-500"
        >
          <div
            className="w-204 min-h-264 bg-white shadow-[0_4px_32px_rgba(0,0,0,0.15)] border border-neutral-200 relative shrink-0"
            style={{ padding: '1in' }}
          >
            {headerSrc &&
              !headerSrc.startsWith('__') &&
              !(pageIndex === 0 && headerBlock?.metadata?.excludeFirstPage) && (
                <Image
                  src={headerSrc}
                  alt="Logo encabezado"
                  width={96}
                  height={46}
                  unoptimized
                  style={{
                    position: 'absolute',
                    top: '0.35in',
                    left: '1in',
                    height: '0.48in',
                    width: 'auto',
                    objectFit: 'contain',
                  }}
                />
              )}

            <div
              style={{
                position: 'absolute',
                top: '0.5in',
                right: '1in',
                fontFamily: "'Times New Roman', serif",
                fontSize: '12pt',
                lineHeight: '1',
                color: '#000',
              }}
            >
              {pageIndex + 1}
            </div>

            <div className="w-full text-neutral-800 relative">
              <div className="space-y-0">
                {pageBlocks.map((block, index) => {
                  const globalIdx =
                    typeof block._globalIdx === 'number' ? block._globalIdx : result.blocks.indexOf(block);
                  const isHighlighted = highlightedBlocks.has(globalIdx);
                  const isReferenceWarningFocused = focusedReferenceWarningBlockIndex === globalIdx;
                  const commentsInBlock = Array.isArray(block.commentIds)
                    ? comments.filter(comment => block.commentIds.includes(comment.id))
                    : comments.filter(comment => comment.blockIndices.includes(globalIdx));
                  const isCommentSelected = commentsInBlock.some(comment => comment.id === selectedCommentId);

                  const blockStyle: React.CSSProperties | undefined = isCommentSelected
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
                    <div key={`blk-container-${pageIndex}-${index}`} className="relative group">
                      {commentsInBlock.length > 0 && (
                        <div className="absolute -left-12 top-2 flex flex-col gap-1 z-20">
                          {commentsInBlock.map(comment => (
                            <button
                              key={`mark-${comment.id}`}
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
                        style={blockStyle}
                      >
                        {renderBlock(
                          block,
                          index,
                          tableNumByIdx.get(globalIdx),
                          figureNumByIdx.get(globalIdx),
                          globalIdx === firstRefGlobalIdx && !block._isContinuation,
                          isHighlighted ? changedBlockTexts.get(globalIdx) : undefined,
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {comments.length > 0 && (
            <div className="w-80 shrink-0" style={{ paddingTop: '1in' }}>
              {pageBlocks.map((block, gutterIndex) => {
                const globalIdx =
                  typeof block._globalIdx === 'number' ? block._globalIdx : result.blocks.indexOf(block);
                const commentsInBlock = Array.isArray(block.commentIds)
                  ? comments.filter(comment => block.commentIds.includes(comment.id) && comment.blockIndices[0] === globalIdx)
                  : comments.filter(comment => comment.blockIndices[0] === globalIdx);
                const gutterHeight =
                  typeof block._splitHeight === 'number'
                    ? block._splitHeight
                    : blockHeights[globalIdx] && blockHeights[globalIdx] > 0
                      ? blockHeights[globalIdx]
                      : estimateBlockHeight(block);

                return (
                  <div
                    key={`gutter-${pageIndex}-${gutterIndex}`}
                    style={{ minHeight: `${gutterHeight}px` }}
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
                        isAutoResolved={autoResolvedIds.has(comment.id)}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ))}
    </>
  );
}
