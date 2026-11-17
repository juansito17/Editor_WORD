import React from 'react';
import type { PageGeometry } from '@/lib/documentFormat';
import {
  resolveCaptionPresentation,
  resolveNavigationInstruction,
  resolveNavigationTitle,
  resolveNotePresentation,
  type PresentationContext,
} from '@/lib/modelPresentation';
import {
  SRS_PARAGRAPH_SPACING_AFTER_TWIPS,
  buildSrsTocEntries,
  getSrsBodyIndentTwips,
  getSrsHeadingLayout,
  getSrsHeadingLevel,
  getSrsStructureCached,
  getSrsTableIndentTwips,
  twipsToPx,
} from '@/lib/srsNumbering';
import { resolveSrsLogoSrc } from '@/lib/srsLogoPlaceholder';
import { SRS_COVER_LOGO, SRS_PALETTE, hasDeclaredCaption, resolveSrsTablePresentation } from '@/lib/srsStyle';
import { isCustomListItem, lookupListMarker } from '@/lib/listMarkers';
import { resolveTableLayout, type TableCell } from '@/lib/tableModel';
import { paginateBlocksWithHeights, parsePipeTableRows, renderTitlePageValue, sliceTocEntries, type PaginationOptions } from './pageHelpers';

type SrsRenderArgs = {
  block: any;
  index: number;
  allBlocks: any[];
  blockHeights: number[];
  tableNum?: number;
  base: React.CSSProperties;
  ri: (text: string) => React.ReactNode;
  renderInline: (text: string) => React.ReactNode;
  presentationContext: PresentationContext;
  geometry: PageGeometry;
  pagination: PaginationOptions;
};

/** Canvas-only hint for an empty cover field; the Word export keeps it empty. */
function MissingCoverValue({ text }: { text: string }) {
  return <span style={{ fontWeight: 'normal', fontStyle: 'italic', color: '#9ca3af' }}>[{text}]</span>;
}

function globalIndexOf(block: any, index: number, allBlocks: any[]): number {
  if (typeof block?._globalIdx === 'number') return block._globalIdx;
  const direct = allBlocks.indexOf(block);
  return direct >= 0 ? direct : index;
}

/**
 * Canvas renderer for the IEEE 830 (SRS) format. It returns `undefined` for
 * block types the SRS does not restyle, so the shared renderer handles them
 * (figures, equations, references, page breaks, navigation lists…).
 */
export function renderSrsBlock({
  block,
  index,
  allBlocks,
  blockHeights,
  tableNum,
  base,
  ri,
  renderInline,
  presentationContext,
  geometry,
  pagination,
}: SrsRenderArgs): React.ReactNode | undefined {
  const type = String(block?.type ?? '');
  const globalIdx = globalIndexOf(block, index, allBlocks);
  const structure = getSrsStructureCached(allBlocks);
  const indentPx = twipsToPx(getSrsBodyIndentTwips(structure.depths[globalIdx] ?? 0));
  const spacingAfter = `${SRS_PARAGRAPH_SPACING_AFTER_TWIPS / 20}pt`;

  const headingLevel = getSrsHeadingLevel(block);
  if (headingLevel > 0) {
    const layout = getSrsHeadingLayout(headingLevel);
    const number = structure.numbers.get(globalIdx);
    return (
      <div
        key={index}
        data-srs-heading={headingLevel}
        style={{
          ...base,
          display: 'flex',
          alignItems: 'baseline',
          fontWeight: 'bold',
          fontSize: `${layout.fontSizePt}pt`,
          marginTop: '12pt',
          marginBottom: '3pt',
          paddingLeft: `${twipsToPx(layout.numberAtTwips)}px`,
          breakAfter: 'avoid',
        }}
      >
        {number ? (
          <span style={{ width: `${twipsToPx(layout.textAtTwips - layout.numberAtTwips)}px`, flexShrink: 0 }}>{number}</span>
        ) : null}
        <span style={{ flex: 1 }}>{ri(String(block.text ?? ''))}</span>
      </div>
    );
  }

  switch (type) {
    case 'TitlePage': {
      const metadata = block.metadata || {};
      const label = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
      const projectLabel = label(metadata.projectLabel);
      const revisionLabel = label(metadata.revisionLabel);
      const extraLines = [metadata.organization, metadata.author ?? metadata.authors, metadata.date ?? metadata.fecha]
        .map(renderTitlePageValue)
        .filter(Boolean);
      const logoSrc = resolveSrsLogoSrc(allBlocks);
      return (
        <div key={index} data-srs-cover style={{ ...base, paddingTop: '260px', paddingLeft: `${twipsToPx(2880)}px`, minHeight: `${geometry.contentHeightPx - 20}px` }}>
          <div style={{ width: `${twipsToPx(5764)}px`, borderTop: `1px solid ${SRS_PALETTE.rule}`, paddingTop: '8px' }}>
            <p style={{ ...base, fontSize: '15pt', fontWeight: 'bold', color: SRS_PALETTE.coverGray, whiteSpace: 'pre-line' }}>
              {renderTitlePageValue(metadata.title)}
            </p>
            <p style={{ ...base, fontSize: '11pt', fontWeight: 'bold', color: SRS_PALETTE.coverGray, marginTop: '6px' }}>
              {projectLabel ? `${projectLabel} ` : ''}{renderTitlePageValue(metadata.project) || <MissingCoverValue text="nombre del proyecto" />}
            </p>
            <p style={{ ...base, fontSize: '11pt', color: SRS_PALETTE.navy }}>
              {revisionLabel ? `${revisionLabel} ` : ''}{renderTitlePageValue(metadata.revision) || <MissingCoverValue text="revisión" />}
            </p>
            {extraLines.map((line, lineIndex) => (
              <p key={lineIndex} style={{ ...base, fontSize: '10pt', color: SRS_PALETTE.coverGray, whiteSpace: 'pre-line' }}>{line}</p>
            ))}
          </div>
          {logoSrc ? (
            <div
              data-srs-cover-logo
              style={{
                marginTop: `${twipsToPx(SRS_COVER_LOGO.spaceBeforeTwips)}px`,
                marginLeft: `${twipsToPx(SRS_COVER_LOGO.indentTwips - 2880)}px`,
                width: `${twipsToPx(SRS_COVER_LOGO.columnsTwips.reduce((sum, value) => sum + value, 0))}px`,
                borderTop: `1px solid ${SRS_PALETTE.rule}`,
                paddingTop: '8px',
              }}
            >
              <div style={{ width: `${twipsToPx(SRS_COVER_LOGO.columnsTwips[0])}px`, textAlign: 'center' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={logoSrc} alt="Logo" style={{ height: `${SRS_COVER_LOGO.heightPx}px`, width: 'auto', maxWidth: '100%', display: 'inline-block' }} />
              </div>
            </div>
          ) : null}
        </div>
      );
    }
    case 'Paragraph':
      return (
        <p key={index} style={{ ...base, textAlign: 'left', textIndent: 0, paddingLeft: `${indentPx}px`, marginBottom: spacingAfter }}>
          {ri(String(block.text ?? ''))}
        </p>
      );
    case 'ListItem': {
      // Numbered or nested items use the computed marker (same as Word); the plain bullet is unchanged.
      const listInfo = isCustomListItem(block) ? lookupListMarker(block, index, allBlocks) : undefined;
      const levelIndent = twipsToPx(360) * (listInfo?.level ?? 0);
      return (
        <div key={index} style={{ ...base, display: 'flex', alignItems: 'flex-start', paddingLeft: `${indentPx + levelIndent}px`, marginBottom: '2pt' }}>
          <span style={{ width: `${twipsToPx(360)}px`, flexShrink: 0 }}>{listInfo?.marker ?? '▪'}</span>
          <span style={{ flex: 1 }}>{ri(String(block.text ?? '').replace(/^[•▪-]\s*/, ''))}</span>
        </div>
      );
    }
    case 'Appendix': {
      const metadata = block.metadata || {};
      const title = typeof metadata.title === 'string' ? metadata.title : '';
      return (
        <div key={index} style={{ paddingLeft: `${indentPx}px` }}>
          {title ? <p style={{ ...base, fontWeight: 'bold', marginTop: '12pt' }}>{title}</p> : null}
          {block.text ? <p style={{ ...base, marginBottom: spacingAfter }}>{ri(String(block.text))}</p> : null}
        </div>
      );
    }
    case 'Table':
      return renderSrsTable({ block, index, allBlocks, tableNum, base, renderInline, presentationContext, indentPx: twipsToPx(getSrsTableIndentTwips(structure.depths[globalIdx] ?? 0)) });
    case 'TableOfContents':
      return renderSrsToc({ block, index, allBlocks, blockHeights, base, presentationContext, pagination });
    default:
      return undefined;
  }
}

function renderSrsTable({
  block,
  index,
  allBlocks,
  tableNum,
  base,
  renderInline,
  presentationContext,
  indentPx,
}: Pick<SrsRenderArgs, 'block' | 'index' | 'allBlocks' | 'tableNum' | 'base' | 'renderInline' | 'presentationContext'> & { indentPx: number }): React.ReactNode {
  const rows = parsePipeTableRows(String(block.text ?? ''));
  if (!rows || rows.length === 0) {
    return <p key={index} style={{ ...base, marginBottom: '6pt' }}>{renderInline(String(block.text ?? ''))}</p>;
  }
  const options = resolveSrsTablePresentation(block);
  const columnCount = rows[0].length;
  // Only tables that declare a caption are captioned and numbered (the template's form tables are not).
  const globalIdx = globalIndexOf(block, index, allBlocks);
  const tableOrdinal = allBlocks.slice(0, globalIdx + 1).filter(candidate => candidate?.type === 'Table' && hasDeclaredCaption(candidate)).length;
  const caption = hasDeclaredCaption(block)
    ? resolveCaptionPresentation(block, presentationContext, 'table', tableOrdinal)
    : { text: '', title: '', label: '', number: '', tocEntry: '', position: '' };
  const note = resolveNotePresentation(block, presentationContext);
  const captionPosition = caption.position === 'below' ? 'below' : 'above';
  const captionNode = (position: 'above' | 'below') => !block._isContinuation && captionPosition === position && (caption.text || caption.title) ? (
    <p style={{ ...base, fontSize: '9pt', textAlign: 'center', marginTop: position === 'above' ? 0 : '3pt', marginBottom: position === 'above' ? '3pt' : 0 }}>
      {caption.text ? <strong>{caption.text}</strong> : null}
      {caption.title ? <>{caption.text ? ' ' : ''}{renderInline(caption.title)}</> : null}
    </p>
  ) : null;

  const layout = resolveTableLayout(block, rows)!;
  const headerRowTotal = options.header === 'row' ? Math.max(1, layout.headerRows ?? 1) : 0;
  const border = `1px solid ${SRS_PALETTE.gridBorder}`;
  const cellStyle = (cell: TableCell): React.CSSProperties => {
    const isHeaderRow = cell.row < headerRowTotal;
    const isLabelCell = options.header === 'column' && cell.col === 0;
    return {
      ...base,
      border,
      padding: '3px 6px',
      height: '1.6em',
      verticalAlign: 'top',
      textAlign: cell.align ?? options.align[cell.col] ?? 'left',
      whiteSpace: 'pre-wrap',
      overflowWrap: 'anywhere',
      background: cell.fill ? `#${cell.fill}` : isHeaderRow ? SRS_PALETTE.headerShade : isLabelCell ? SRS_PALETTE.labelShade : undefined,
      // As in the template, the shaded label column is regular weight; only the header row is bold.
      fontWeight: cell.bold ?? isHeaderRow ? 'bold' : undefined,
      ...(cell.italic ? { fontStyle: 'italic' } : {}),
      ...(cell.color ? { color: `#${cell.color}` } : {}),
    };
  };

  return (
    <div key={index} data-srs-table={options.header} style={{ ...base, marginTop: '6pt', marginBottom: '8pt', marginLeft: `${indentPx}px` }}>
      {captionNode('above')}
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
        {options.widths.length === columnCount ? (
          <colgroup>
            {options.widths.map((width, columnIndex) => <col key={columnIndex} style={{ width: `${width}%` }} />)}
          </colgroup>
        ) : null}
        <tbody>
          {layout.rows.map((row, rowIndex) => (
            <tr key={rowIndex} style={options.rowHeightsPt[rowIndex] ? { height: `${options.rowHeightsPt[rowIndex]}pt` } : undefined}>
              {row.map(cell => (
                <td
                  key={cell.col}
                  colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                  rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                  style={cellStyle(cell)}
                >
                  {renderInline(cell.text)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {captionNode('below')}
      {note.text ? (
        <p style={{ ...base, fontSize: '9pt', marginTop: '3pt' }}>
          {note.label ? <strong>{note.label} </strong> : null}{renderInline(note.text)}
        </p>
      ) : null}
    </div>
  );
}

function renderSrsToc({
  block,
  index,
  allBlocks,
  blockHeights,
  base,
  presentationContext,
  pagination,
}: Pick<SrsRenderArgs, 'block' | 'index' | 'allBlocks' | 'blockHeights' | 'base' | 'presentationContext' | 'pagination'>): React.ReactNode {
  const title = resolveNavigationTitle(block, presentationContext, 'tableOfContents');
  const instruction = resolveNavigationInstruction(block, 'tableOfContents');
  const allEntries = buildSrsTocEntries(allBlocks);
  // A table of contents longer than a page is split: each part shows its own entries, the title only the first.
  const entries = sliceTocEntries(block, allEntries);

  const blockToPage: Record<number, number> = {};
  paginateBlocksWithHeights(allBlocks, blockHeights, pagination).forEach((pageBlocks, pageIndex) => {
    pageBlocks.forEach(pageBlock => {
      const globalIdx = typeof pageBlock?._globalIdx === 'number' ? pageBlock._globalIdx : allBlocks.indexOf(pageBlock);
      if (globalIdx >= 0 && blockToPage[globalIdx] === undefined) blockToPage[globalIdx] = pageIndex + 1;
    });
  });

  return (
    <div key={index} data-srs-toc style={{ width: '100%' }}>
      {title && !block._isContinuation ? <p style={{ ...base, fontSize: '16pt', fontWeight: 'bold', marginBottom: '8pt' }}>{title}</p> : null}
      {allEntries.length === 0 && instruction ? (
        <p style={{ ...base, color: '#6b7280', fontStyle: 'italic' }}>{instruction}</p>
      ) : entries.map(entry => (
        <div
          key={entry.index}
          style={{ ...base, display: 'flex', alignItems: 'baseline', gap: '4px', paddingLeft: `${(entry.level - 1) * 16}px`, lineHeight: 1.6 }}
        >
          {entry.number ? <span style={{ minWidth: `${20 + entry.level * 12}px`, flexShrink: 0 }}>{entry.number}</span> : null}
          <span style={{ textTransform: entry.level === 1 ? 'uppercase' : undefined }}>{entry.text}</span>
          <span style={{ flex: 1, borderBottom: `1px dotted ${SRS_PALETTE.text}`, transform: 'translateY(-3px)' }} />
          <span style={{ flexShrink: 0 }}>{blockToPage[entry.index] ?? ''}</span>
        </div>
      ))}
    </div>
  );
}
