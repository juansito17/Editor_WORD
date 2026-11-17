import React from 'react';
import Image from 'next/image';
import katex from 'katex';
import { TriangleAlert } from 'lucide-react';
import type { ApaPaperType, CitationStyle } from '@/lib/citationStyle';
import { getDocumentFormatProfile, type DocumentFormat } from '@/lib/documentFormat';
import { getReferenceCanvasWarnings } from '@/lib/referenceReview';
import { parseInlineMarks, type InlineSegment } from '@/lib/inlineMarks';
import { lookupListMarker } from '@/lib/listMarkers';
import { hasSrsPlaceholder, splitSrsPlaceholders } from '@/lib/srsTemplate';
import { applyPageLayoutOverride, resolvePageLayoutOverride } from '@/lib/pageLayout';
import { getHeaderRowCount, resolveTableLayout, type TableCell } from '@/lib/tableModel';
import { isApaLayoutSuppressed } from '@/lib/formatValidation';
import { getDataUrlImageDimensions } from '@/lib/imageDimensions';
import { resolveDocxFormatProfile } from '@/lib/docxFormatProfile';
import { PX_PER_PT, resolveFigureLayout, resolveFigureSizePx } from '@/lib/figureLayout';
import { getSemanticMetadataEntries, humanizeSemanticLabel, isReferenceSemanticBlock, stringifySemanticMetadata } from '@/lib/semanticBlockType';
import {
  resolveAppendixPresentation,
  resolveCaptionPresentation,
  resolveDocumentPresentation,
  resolveImageAlternativeText,
  resolveInlineHeadingPresentation,
  resolveNavigationInstruction,
  resolveNavigationTitle,
  resolveNotePresentation,
  resolvePresentationLabel,
  resolveReferencePresentationText,
} from '@/lib/modelPresentation';
import {
  getPaginationOptions,
  paginateBlocksWithHeights,
  sliceTocEntries,
  parsePipeTableRows,
  renderTitlePageValue,
} from './pageHelpers';
import { renderSrsBlock } from './renderSrsBlock';

interface RenderDocumentBlockArgs {
  block: any;
  index: number;
  allBlocks: any[];
  blockHeights: number[];
  /** Measured height of each Figure's image, so page numbers follow the figures pagination shrinks to fit. */
  figureImageHeights?: number[];
  tableNum?: number;
  figureNum?: number;
  diffPrevText?: string;
  citationStyle?: CitationStyle;
  /** Structure/presentation format; when omitted it is derived from `citationStyle`. */
  documentFormat?: DocumentFormat;
  apaPaperType?: ApaPaperType;
}

/** First-line indent of IEEE body text and run-in subsections (0.2 in in the conference template). */
const IEEE_INDENT = '0.2in';

const BUILT_IN_BLOCK_TYPES = new Set([
  'HeaderImage', 'PageBreak', 'TitlePage', 'Title',
  'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6',
  'Heading', 'SectionHeader', 'Subheading', 'Abstract', 'Keywords',
  'TableOfContents', 'TableOfFigures', 'TableOfTables', 'BlockQuote',
  'AuthorNote', 'Appendix', 'Footnote', 'Endnote', 'Note', 'Unsupported',
  'Reference', 'ReferenceHeading', 'ListItem', 'Table', 'TableCaption', 'Figure', 'FigureCaption',
  'Caption', 'Equation', 'Paragraph', 'Header', 'chart-request',
]);

function getModelDefinedBlockView(block: any): {
  label: string;
  text: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  metadataEntries: ReturnType<typeof getSemanticMetadataEntries>;
} {
  const metadata = block?.metadata && typeof block.metadata === 'object' && !Array.isArray(block.metadata)
    ? block.metadata as Record<string, unknown>
    : {};
  const explicitColumns = Array.isArray(metadata.columns)
    ? metadata.columns
        .map(column => typeof column === 'string'
          ? column.trim()
          : typeof column === 'object' && column
            ? String((column as Record<string, unknown>).key ?? (column as Record<string, unknown>).name ?? '').trim()
            : '')
        .filter(Boolean)
    : [];
  const rows = Array.isArray(metadata.rows)
    ? metadata.rows
        .filter(row => row && typeof row === 'object' && !Array.isArray(row))
        .map(row => row as Record<string, unknown>)
    : [];
  const inferredColumns = [...new Set(rows.flatMap(row => Object.keys(row)))];
  const text = String(
    block?.text
    ?? metadata.description
    ?? metadata.summary
    ?? metadata.content
    ?? '',
  ).trim();
  return {
    label: String(metadata.label ?? metadata.title ?? humanizeSemanticLabel(block?.type)).trim(),
    text,
    columns: explicitColumns.length > 0 ? explicitColumns : inferredColumns,
    rows,
    metadataEntries: getSemanticMetadataEntries(metadata),
  };
}

function renderInlineSegment(segment: InlineSegment, key: number): React.ReactNode {
  const hasFormatting = Object.keys(segment).length > 1;
  if (!hasFormatting) return segment.text;

  let node: React.ReactNode = segment.text;
  if (segment.superscript) node = <sup>{node}</sup>;
  if (segment.subscript) node = <sub>{node}</sub>;
  if (segment.italic) node = <em>{node}</em>;
  if (segment.bold) node = <strong>{node}</strong>;

  const style: React.CSSProperties = {};
  const decorations = [segment.underline ? 'underline' : '', segment.strike ? 'line-through' : ''].filter(Boolean);
  if (decorations.length > 0) style.textDecoration = decorations.join(' ');
  if (segment.color) style.color = `#${segment.color}`;
  if (segment.highlight) style.backgroundColor = segment.highlight === true ? '#ffff00' : `#${segment.highlight}`;
  if (Object.keys(style).length > 0) node = <span style={style}>{node}</span>;

  if (segment.href) {
    node = (
      <a
        href={segment.href}
        target="_blank"
        rel="noopener noreferrer"
        style={{
          color: segment.color ? `#${segment.color}` : '#0563C1',
          textDecoration: 'underline',
          overflowWrap: 'anywhere',
          wordBreak: 'break-all',
        }}
      >
        {node}
      </a>
    );
  }
  return <React.Fragment key={key}>{node}</React.Fragment>;
}

/** Same grammar as the Word exporter (see inlineMarks.ts): what the Canvas shows is what Word receives. */
function renderMarkedText(text: string): React.ReactNode {
  if (!text) return text;
  const segments = parseInlineMarks(text);
  if (segments.length === 1 && Object.keys(segments[0]).length === 1) return text;
  return segments.map((segment, i) => renderInlineSegment(segment, i));
}

/**
 * `[Completar: …]` markers are review alerts, not prose: the Canvas shows a
 * small badge (the hint is in its tooltip and in the sidebar «Revisión» list)
 * so the surrounding text reads clean.
 */
function PlaceholderBadge({ hint, standalone }: { hint: string; standalone: boolean }) {
  const title = hint ? `Por completar: ${hint}` : 'Dato por completar';
  return (
    <span
      data-srs-placeholder="true"
      title={title}
      aria-label={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '3px',
        verticalAlign: 'middle',
        margin: '0 2px',
        padding: standalone ? '0 6px' : '0 3px',
        borderRadius: '9999px',
        border: '1px solid rgb(252,211,77)',
        background: 'rgb(255,251,235)',
        color: 'rgb(180,83,9)',
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        fontSize: '8pt',
        fontWeight: 600,
        fontStyle: 'normal',
        lineHeight: 1.5,
        textIndent: 0,
        whiteSpace: 'nowrap',
        cursor: 'help',
        userSelect: 'none',
      }}
    >
      <TriangleAlert style={{ width: '10px', height: '10px' }} aria-hidden="true" />
      {standalone ? 'Por completar' : null}
    </span>
  );
}

/**
 * `allowLabel` lets a block whose whole text is a marker show the «Por completar»
 * label; table cells, captions and notes are narrow, so they keep the icon only.
 */
function renderWithPlaceholders(
  text: string,
  renderText: (part: string) => React.ReactNode,
  allowLabel = false,
): React.ReactNode {
  if (!text || !hasSrsPlaceholder(text)) return renderText(text);
  const parts = splitSrsPlaceholders(text);
  const standalone = allowLabel && parts.every(part => 'placeholder' in part || !part.text.trim());
  return parts.map((part, i) => (
    'placeholder' in part
      ? <PlaceholderBadge key={i} hint={part.placeholder} standalone={standalone} />
      : <React.Fragment key={i}>{renderText(part.text)}</React.Fragment>
  ));
}

function renderInline(text: string): React.ReactNode {
  return renderWithPlaceholders(text, renderMarkedText);
}

const DIFF_MARK_STYLE: React.CSSProperties = {
  background: 'rgba(79,70,229,0.2)',
  color: 'inherit',
  borderRadius: '2px',
  padding: '0 1px',
  textDecoration: 'none',
  fontStyle: 'inherit',
  fontWeight: 'inherit',
};

type VisibleText = { text: string; charSig: string[]; segments: InlineSegment[] };

/** Visible text plus, per character, a signature of the marks applied to it. */
function toVisibleText(source: string): VisibleText {
  const segments = parseInlineMarks(source);
  let text = '';
  const charSig: string[] = [];
  for (const segment of segments) {
    const { text: segmentText, ...marks } = segment;
    const sig = JSON.stringify(marks);
    text += segmentText;
    for (let i = 0; i < segmentText.length; i += 1) charSig.push(sig);
  }
  return { text, charSig, segments };
}

function visibleWords(visible: VisibleText): { key: string; start: number; end: number }[] {
  const words: { key: string; start: number; end: number }[] = [];
  const wordRegex = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = wordRegex.exec(visible.text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const sigs = [...new Set(visible.charSig.slice(start, end))].join('|');
    words.push({ key: `${match[0]}\u0000${sigs}`, start, end });
  }
  return words;
}

/**
 * Highlights the words that changed. The diff runs on the visible text (marks already parsed),
 * so a change inside `**bold**` never splits the markers and leaves stray asterisks on screen.
 */
function renderInlineWithDiff(newText: string, oldText: string): React.ReactNode {
  if (!oldText) return renderInline(newText);

  const next = toVisibleText(newText);
  const newWords = visibleWords(next);
  const oldWords = visibleWords(toVisibleText(oldText));
  const m = oldWords.length;
  const n = newWords.length;
  if (m * n > 250_000) {
    return (
      <mark style={{ backgroundColor: '#dcfce7', color: 'inherit', padding: 0 }}>
        {renderInline(newText)}
      </mark>
    );
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

  for (let ii = 1; ii <= m; ii += 1) {
    for (let jj = 1; jj <= n; jj += 1) {
      dp[ii][jj] =
        oldWords[ii - 1].key === newWords[jj - 1].key
          ? dp[ii - 1][jj - 1] + 1
          : Math.max(dp[ii - 1][jj], dp[ii][jj - 1]);
    }
  }

  const isNewChar = new Array<boolean>(next.text.length).fill(false);
  const commonWordIdx = new Set<number>();
  let ci = m;
  let cj = n;
  while (ci > 0 && cj > 0) {
    if (oldWords[ci - 1].key === newWords[cj - 1].key) {
      commonWordIdx.add(cj - 1);
      ci -= 1;
      cj -= 1;
    } else if (dp[ci - 1][cj] > dp[ci][cj - 1]) {
      ci -= 1;
    } else {
      cj -= 1;
    }
  }
  newWords.forEach((word, wi) => {
    if (commonWordIdx.has(wi)) return;
    for (let k = word.start; k < word.end; k += 1) isNewChar[k] = true;
  });
  // Spaces between two new words belong to the same highlighted run.
  for (let k = 1; k < isNewChar.length - 1; k += 1) {
    if (!isNewChar[k] && /\s/.test(next.text[k])) {
      let r = k;
      while (r < isNewChar.length && /\s/.test(next.text[r])) r += 1;
      if (isNewChar[k - 1] && isNewChar[r]) for (let s = k; s < r; s += 1) isNewChar[s] = true;
      k = r - 1;
    }
  }

  const nodes: React.ReactNode[] = [];
  let offset = 0;
  next.segments.forEach((segment, segIndex) => {
    let pieceStart = 0;
    while (pieceStart < segment.text.length) {
      const isNew = isNewChar[offset + pieceStart];
      let pieceEnd = pieceStart + 1;
      while (pieceEnd < segment.text.length && isNewChar[offset + pieceEnd] === isNew) pieceEnd += 1;
      const piece = renderInlineSegment({ ...segment, text: segment.text.slice(pieceStart, pieceEnd) }, 0);
      const key = `${segIndex}-${pieceStart}`;
      nodes.push(
        isNew
          ? <mark key={key} style={DIFF_MARK_STYLE}>{piece}</mark>
          : <React.Fragment key={key}>{piece}</React.Fragment>,
      );
      pieceStart = pieceEnd;
    }
    offset += segment.text.length;
  });
  return nodes;
}

export function renderDocumentBlock({
  block,
  index,
  allBlocks,
  blockHeights,
  figureImageHeights,
  tableNum,
  figureNum,
  diffPrevText,
  citationStyle = 'apa7',
  documentFormat,
  apaPaperType = 'student',
}: RenderDocumentBlockArgs): React.ReactNode {
  const formatProfile = getDocumentFormatProfile(documentFormat, citationStyle);
  const isIeee = formatProfile.family === 'ieee-paper';
  const isSrs = formatProfile.family === 'srs';
  const isProfessionalApa = formatProfile.family === 'apa' && apaPaperType === 'professional';
  const presentationContext = resolveDocumentPresentation(allBlocks);
  // The SRS keeps its template page; other formats use the page setup the document declares.
  const pageGeometry = isSrs
    ? formatProfile.page
    : applyPageLayoutOverride(formatProfile.page, resolvePageLayoutOverride(presentationContext.layout, presentationContext.word));
  const paginationOptions = { ...getPaginationOptions(formatProfile.id), geometry: pageGeometry, figureImageHeights };
  const declaredFontFamily = presentationContext.typography.fontFamily ?? presentationContext.word.fontFamily;
  const fontFamily = typeof declaredFontFamily === 'string' && declaredFontFamily.trim().length > 0
    ? declaredFontFamily
    : formatProfile.typography.fontFamily;
  const declaredFontSize = Number(presentationContext.typography.fontSizePt ?? presentationContext.word.fontSizePt);
  const fontSizePt = Number.isFinite(declaredFontSize) && declaredFontSize >= 6 && declaredFontSize <= 72
    ? declaredFontSize
    : formatProfile.typography.fontSizePt;
  const declaredLineHeight = Number(presentationContext.typography.lineHeight ?? presentationContext.word.lineHeight);
  const lineHeight = Number.isFinite(declaredLineHeight) && declaredLineHeight >= 0.8 && declaredLineHeight <= 4
    ? declaredLineHeight
    : formatProfile.typography.lineHeight;
  const ri = (text: string) =>
    diffPrevText !== undefined
      ? renderWithPlaceholders(text, part => renderInlineWithDiff(part, diffPrevText), true)
      : renderWithPlaceholders(text, renderMarkedText, true);

  const base: React.CSSProperties = {
    fontFamily,
    fontSize: `${fontSizePt}pt`,
    lineHeight,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    color: '#000',
  };

  // IEEE conference template: section headings centered in small caps, subsections in italics.
  const ieeeHeading1Style: React.CSSProperties = { ...base, fontVariant: 'small-caps', textAlign: 'center', marginTop: '8pt', marginBottom: '4pt' };
  const ieeeSubheadingStyle: React.CSSProperties = { ...base, fontStyle: 'italic', textAlign: 'left', marginTop: '6pt', marginBottom: '3pt' };

  if (!isIeee && isApaLayoutSuppressed(block)) return null;

  if (!BUILT_IN_BLOCK_TYPES.has(block.type) && !isReferenceSemanticBlock(block)) {
    const view = getModelDefinedBlockView(block);
    return (
      <section
        key={index}
        data-semantic-type={String(block.type)}
        style={{
          ...base,
          border: '1px solid #cbd5e1',
          borderRadius: '4px',
          padding: '12px',
          textIndent: 0,
        }}
      >
        <p style={{ ...base, fontWeight: 'bold', textIndent: 0 }}>{view.label}</p>
        {view.text ? <p style={{ ...base, textIndent: 0 }}>{ri(view.text)}</p> : null}
        {view.rows.length > 0 && view.columns.length > 0 ? (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: base.fontFamily, fontSize: base.fontSize }}>
            <thead>
              <tr>
                {view.columns.map(column => (
                  <th key={column} style={{ border: '1px solid #94a3b8', padding: '4px', textAlign: 'left' }}>{humanizeSemanticLabel(column)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {view.columns.map(column => (
                    <td key={column} style={{ border: '1px solid #cbd5e1', padding: '4px', verticalAlign: 'top' }}>
                      {stringifySemanticMetadata(row[column])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {view.metadataEntries.length > 0 ? (
          <table aria-label={`${view.label} metadata`} style={{ width: '100%', borderCollapse: 'collapse', marginTop: view.rows.length > 0 ? '8px' : 0, fontFamily: base.fontFamily, fontSize: base.fontSize }}>
            <tbody>
              {view.metadataEntries.map(entry => (
                <tr key={entry.key}>
                  <th scope="row" style={{ border: '1px solid #cbd5e1', padding: '4px', textAlign: 'left', verticalAlign: 'top' }}>{entry.label}</th>
                  <td style={{ border: '1px solid #cbd5e1', padding: '4px', verticalAlign: 'top', whiteSpace: 'pre-wrap' }}>{entry.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    );
  }

  if (isSrs && !isReferenceSemanticBlock(block)) {
    const srsNode = renderSrsBlock({
      block,
      index,
      allBlocks,
      blockHeights,
      tableNum,
      base,
      ri,
      renderInline,
      presentationContext,
      geometry: formatProfile.page,
      pagination: paginationOptions,
    });
    if (srsNode !== undefined) return srsNode;
  }

  switch (isReferenceSemanticBlock(block) ? 'Reference' : block.type) {
    case 'HeaderImage':
      return null;
    case 'PageBreak':
      return <div key={index} style={{ height: '0px' }} />;
    case 'TitlePage': {
      const metadata = block.metadata || {};
      const authorNote = renderTitlePageValue(
        metadata.authorNote ?? metadata.author_note ?? metadata.note,
      );
      const authorNoteLabel = String(
        metadata.authorNoteLabel
        ?? metadata.author_note_label
        ?? resolvePresentationLabel(block, presentationContext, 'authorNote'),
      ).trim();
      if (isIeee) {
        return (
          <div key={index} style={{ ...base, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0, marginBottom: '12pt' }}>
            <p style={{ ...base, fontSize: '24pt', lineHeight: 1.1, textAlign: 'center', whiteSpace: 'pre-line', marginBottom: '12pt' }}>
              {renderTitlePageValue(metadata.title) || ''}
            </p>
            <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>
              {renderTitlePageValue(metadata.author ?? metadata.authors) || ''}
            </p>
            <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>
              {renderTitlePageValue(metadata.affiliation ?? metadata.institution ?? metadata.university ?? metadata.organization) || ''}
            </p>
          </div>
        );
      }
      return (
        <div
          key={index}
          style={{
            ...base,
            paddingTop: 'calc(3 * 2 * 12pt)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 0,
          }}
        >
          <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', whiteSpace: 'pre-line' }}>
            {renderTitlePageValue(metadata.title) || ''}
          </p>
          <p style={{ ...base, textAlign: 'center' }}>&nbsp;</p>
          <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>
            {renderTitlePageValue(metadata.author ?? metadata.authors) || ''}
          </p>
          <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>
            {renderTitlePageValue(
              metadata.affiliation ??
                metadata.institution ??
                metadata.university ??
                metadata.organization,
            ) || ''}
          </p>
          {isProfessionalApa ? (
            authorNote ? (
              <>
                <p style={{ ...base, textAlign: 'center' }}>&nbsp;</p>
                {authorNoteLabel ? <p style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>{authorNoteLabel}</p> : null}
                <p style={{ ...base, textAlign: 'left', textIndent: '0.5in', whiteSpace: 'pre-line' }}>
                  {authorNote}
                </p>
              </>
            ) : null
          ) : (
            <>
              <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>
                {renderTitlePageValue(metadata.course ?? metadata.subject ?? metadata.class) || ''}
              </p>
              <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>
                {renderTitlePageValue(
                  metadata.instructor ??
                    metadata.teacher ??
                    metadata.professor ??
                    metadata.tutor,
                ) || ''}
              </p>
              <p style={{ ...base, textAlign: 'center', whiteSpace: 'pre-line' }}>
                {renderTitlePageValue(metadata.date ?? metadata.fecha) || ''}
              </p>
            </>
          )}
        </div>
      );
    }
    case 'Title':
    case 'Heading1':
    case 'ReferenceHeading':
      return (
        <p key={index} style={isIeee ? ieeeHeading1Style : { ...base, fontWeight: 'bold', textAlign: 'center' }}>
          {ri(block.text)}
        </p>
      );
    case 'Heading2':
      return (
        <p key={index} style={isIeee ? ieeeSubheadingStyle : { ...base, fontWeight: 'bold', textAlign: 'left' }}>
          {ri(block.text)}
        </p>
      );
    case 'Heading3':
      return (
        <p
          key={index}
          style={isIeee ? { ...ieeeSubheadingStyle, textIndent: IEEE_INDENT } : { ...base, fontWeight: 'bold', fontStyle: 'italic', textAlign: 'left' }}
        >
          {ri(block.text)}
        </p>
      );
    case 'Heading4': {
      const inlineHeading = resolveInlineHeadingPresentation(block);
      if (inlineHeading.declared) {
        return (
          <p key={index} style={{ ...base, textIndent: isIeee ? IEEE_INDENT : '0.5in' }}>
            <span style={isIeee ? { fontStyle: 'italic' } : { fontWeight: 'bold' }}>{ri(inlineHeading.heading)}</span>
            {ri(`${inlineHeading.separator}${inlineHeading.text}`)}
          </p>
        );
      }
      const dot = block.text?.indexOf('. ');
      if (dot > -1) {
        return (
          <p key={index} style={{ ...base, textIndent: isIeee ? IEEE_INDENT : '0.5in' }}>
            <span style={isIeee ? { fontStyle: 'italic' } : { fontWeight: 'bold' }}>{ri(block.text.slice(0, dot + 1))}</span>
            {ri(block.text.slice(dot + 1))}
          </p>
        );
      }
      return (
        <p key={index} style={isIeee ? { ...base, fontStyle: 'italic', textIndent: IEEE_INDENT } : { ...base, fontWeight: 'bold', textIndent: '0.5in' }}>
          {ri(block.text)}
        </p>
      );
    }
    case 'Heading5': {
      const inlineHeading = resolveInlineHeadingPresentation(block);
      if (inlineHeading.declared) {
        return (
          <p key={index} style={{ ...base, textIndent: isIeee ? IEEE_INDENT : '0.5in' }}>
            <span style={isIeee ? { fontStyle: 'italic' } : { fontWeight: 'bold', fontStyle: 'italic' }}>
              {ri(inlineHeading.heading)}
            </span>
            {ri(`${inlineHeading.separator}${inlineHeading.text}`)}
          </p>
        );
      }
      const dot = block.text?.indexOf('. ');
      if (dot > -1) {
        return (
          <p key={index} style={{ ...base, textIndent: isIeee ? IEEE_INDENT : '0.5in' }}>
            <span style={isIeee ? { fontStyle: 'italic' } : { fontWeight: 'bold', fontStyle: 'italic' }}>
              {ri(block.text.slice(0, dot + 1))}
            </span>
            {ri(block.text.slice(dot + 1))}
          </p>
        );
      }
      return (
        <p
          key={index}
          style={isIeee ? { ...base, fontStyle: 'italic', textIndent: IEEE_INDENT } : { ...base, fontWeight: 'bold', fontStyle: 'italic', textIndent: '0.5in' }}
        >
          {ri(block.text)}
        </p>
      );
    }
    case 'Abstract': {
      const keywords = block.metadata?.keywords;
      const abstractLabel = resolvePresentationLabel(block, presentationContext, 'abstract', { includeMetadataLabel: true });
      const keywordsLabel = resolvePresentationLabel(block, presentationContext, 'keywords');
      const keywordString = Array.isArray(keywords)
        ? keywords.join(', ')
        : typeof keywords === 'string'
          ? keywords
          : '';
      return (
        <div key={index}>
          {isIeee ? (
            <>
              <p style={{ ...base, textAlign: 'justify' }}>
                {abstractLabel ? <><strong>{abstractLabel}</strong>{' '}</> : null}{ri(block.text)}
              </p>
              {!block._isContinuation && keywordString && (
                <p style={{ ...base, textAlign: 'justify' }}>
                  {keywordsLabel ? <><strong>{keywordsLabel}</strong>{' '}</> : null}{keywordString}
                </p>
              )}
            </>
          ) : (
            <>
          {!block._isContinuation && abstractLabel && (
            <p style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>
              {abstractLabel}
            </p>
          )}
          <p style={{ ...base, textAlign: 'left', textIndent: 0 }}>{ri(block.text)}</p>
          {!block._isContinuation && keywordString && (
            <p style={{ ...base, textAlign: 'left', textIndent: 0 }}>
              {keywordsLabel ? <><em><strong>{keywordsLabel}</strong></em>{' '}</> : null}
              {keywordString}
            </p>
          )}
            </>
          )}
        </div>
      );
    }
    case 'TableOfContents': {
      const tocLabel = resolveNavigationTitle(block, presentationContext, 'tableOfContents');
      const tocInstruction = resolveNavigationInstruction(block, 'tableOfContents');
      const headingTypes = ['Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'];
      const getTocEntryText = (entry: any): string => {
        const inlineHeading = resolveInlineHeadingPresentation(entry);
        return inlineHeading.declared
          ? `${inlineHeading.heading}${inlineHeading.separator}${inlineHeading.text}`
          : String(entry?.text ?? '');
      };
      // A table of contents longer than a page is split: each part shows its own entries, the title only the first.
      const tocEntries = sliceTocEntries(block, allBlocks
        .map((entry, entryIdx) => ({ block: entry, idx: entryIdx, text: getTocEntryText(entry) }))
        .filter(({ block: entry, text: entryText }) => headingTypes.includes(entry?.type) && entryText.trim()));

      const pages = paginateBlocksWithHeights(allBlocks, blockHeights, paginationOptions);
      const blockToPage: Record<number, number> = {};
      pages.forEach((pageBlocks, pageIndex) => {
        pageBlocks.forEach(pageBlock => {
          const globalIdx = allBlocks.indexOf(pageBlock);
          if (globalIdx >= 0) blockToPage[globalIdx] = pageIndex + 1;
        });
      });

      const indentPx: Record<string, number> = {
        Heading1: 0,
        Heading2: 24,
        Heading3: 48,
        Heading4: 72,
        Heading5: 96,
      };

      return (
        <div key={index} style={{ width: '100%' }}>
          {tocLabel && !block._isContinuation ? <p
            style={{
              ...base,
              fontWeight: 'bold',
              textAlign: 'center',
              textIndent: 0,
              marginBottom: '4px',
            }}
          >
            {tocLabel}
          </p> : null}
          {tocEntries.length === 0 && tocInstruction ? (
            <p style={{ ...base, textIndent: 0, color: '#6b7280', fontStyle: 'italic' }}>
              {tocInstruction}
            </p>
          ) : tocEntries.length > 0 ? (
            tocEntries.map(({ block: entry, idx: entryIdx, text: entryText }, entryIndex) => {
              const pageNum = blockToPage[entryIdx];
              const leftPad = indentPx[entry.type] ?? 0;
              return (
                <div
                  key={entryIndex}
                  style={{
                    paddingLeft: `${leftPad}px`,
                    paddingRight: '28px',
                    lineHeight: '2',
                    fontFamily: "'Times New Roman', 'Times', serif",
                    fontSize: '12pt',
                    color: '#000',
                    position: 'relative',
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      bottom: '8px',
                      left: `${leftPad}px`,
                      right: 0,
                      borderBottom: '1px dotted #000',
                      zIndex: 0,
                    }}
                  />
                  <span
                    style={{
                      position: 'absolute',
                      bottom: 0,
                      right: 0,
                      zIndex: 2,
                      background: 'white',
                      paddingLeft: '4px',
                      lineHeight: '2',
                    }}
                  >
                    {pageNum ?? '•'}
                  </span>
                  <span
                    style={{
                      position: 'relative',
                      zIndex: 1,
                      background: 'white',
                      paddingRight: '2px',
                    }}
                  >
                    {entryText.trim()}
                  </span>
                </div>
              );
            })
          ) : null}
        </div>
      );
    }
    case 'TableOfFigures': {
      const tofLabel = resolveNavigationTitle(block, presentationContext, 'tableOfFigures');
      const tofInstruction = resolveNavigationInstruction(block, 'tableOfFigures');
      const figureEntries = allBlocks
        .map((entry, entryIdx) => ({ block: entry, idx: entryIdx }))
        .filter(({ block: entry }) => entry?.type === 'Figure');

      const pages = paginateBlocksWithHeights(allBlocks, blockHeights, paginationOptions);
      const blockToPage: Record<number, number> = {};
      pages.forEach((pageBlocks, pageIndex) => {
        pageBlocks.forEach(pageBlock => {
          const globalIdx = allBlocks.indexOf(pageBlock);
          if (globalIdx >= 0) blockToPage[globalIdx] = pageIndex + 1;
        });
      });

      return (
        <div key={index} style={{ width: '100%' }}>
          {tofLabel ? <p
            style={{
              ...base,
              fontWeight: 'bold',
              textAlign: 'center',
              textIndent: 0,
              marginBottom: '4px',
            }}
          >
            {tofLabel}
          </p> : null}
          {figureEntries.length === 0 && tofInstruction ? (
            <p style={{ ...base, textIndent: 0, color: '#6b7280', fontStyle: 'italic' }}>
              {tofInstruction}
            </p>
          ) : figureEntries.length > 0 ? (
            figureEntries.map(({ block: entry, idx: entryIdx }, entryIndex) => {
              const pageNum = blockToPage[entryIdx];
              const caption = resolveCaptionPresentation(entry, presentationContext, 'figure', entryIndex + 1);
              return (
                <div
                  key={entryIndex}
                  style={{
                    paddingRight: '28px',
                    lineHeight: '2',
                    fontFamily: "'Times New Roman', 'Times', serif",
                    fontSize: '12pt',
                    color: '#000',
                    position: 'relative',
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      bottom: '8px',
                      left: 0,
                      right: 0,
                      borderBottom: '1px dotted #000',
                      zIndex: 0,
                    }}
                  />
                  <span
                    style={{
                      position: 'absolute',
                      bottom: 0,
                      right: 0,
                      zIndex: 2,
                      background: 'white',
                      paddingLeft: '4px',
                      lineHeight: '2',
                    }}
                  >
                    {pageNum ?? ''}
                  </span>
                  <span
                    style={{
                      position: 'relative',
                      zIndex: 1,
                      background: 'white',
                      paddingRight: '2px',
                    }}
                  >
                    {caption.text ? <strong>{caption.text}</strong> : null}
                    {caption.title ? <>{caption.text ? ' ' : ''}<em>{caption.title}</em></> : null}
                  </span>
                </div>
              );
            })
          ) : null}
        </div>
      );
    }
    case 'TableOfTables': {
      const tableListLabel = resolveNavigationTitle(block, presentationContext, 'tableOfTables');
      const tableListInstruction = resolveNavigationInstruction(block, 'tableOfTables');
      const tableEntries = allBlocks
        .map((entry, entryIdx) => ({ block: entry, idx: entryIdx }))
        .filter(({ block: entry }) =>
          entry?.type === 'Table' ||
          (entry?.type === 'Paragraph' && parsePipeTableRows(String(entry?.text ?? ''))),
        );

      const pages = paginateBlocksWithHeights(allBlocks, blockHeights, paginationOptions);
      const blockToPage: Record<number, number> = {};
      pages.forEach((pageBlocks, pageIndex) => {
        pageBlocks.forEach(pageBlock => {
          const globalIdx = allBlocks.indexOf(pageBlock);
          if (globalIdx >= 0) blockToPage[globalIdx] = pageIndex + 1;
        });
      });

      return (
        <div key={index} style={{ width: '100%' }}>
          {tableListLabel ? <p
            style={{
              ...base,
              fontWeight: 'bold',
              textAlign: 'center',
              textIndent: 0,
              marginBottom: '4px',
            }}
          >
            {tableListLabel}
          </p> : null}
          {tableEntries.length === 0 && tableListInstruction ? (
            <p style={{ ...base, textIndent: 0, color: '#6b7280', fontStyle: 'italic' }}>
              {tableListInstruction}
            </p>
          ) : tableEntries.length > 0 ? (
            tableEntries.map(({ block: entry, idx: entryIdx }, entryIndex) => {
              const pageNum = blockToPage[entryIdx];
              const caption = resolveCaptionPresentation(entry, presentationContext, 'table', entryIndex + 1);
              return (
                <div
                  key={entryIndex}
                  style={{
                    paddingRight: '28px',
                    lineHeight: '2',
                    fontFamily: "'Times New Roman', 'Times', serif",
                    fontSize: '12pt',
                    color: '#000',
                    position: 'relative',
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      bottom: '8px',
                      left: 0,
                      right: 0,
                      borderBottom: '1px dotted #000',
                      zIndex: 0,
                    }}
                  />
                  <span
                    style={{
                      position: 'absolute',
                      bottom: 0,
                      right: 0,
                      zIndex: 2,
                      background: 'white',
                      paddingLeft: '4px',
                      lineHeight: '2',
                    }}
                  >
                    {pageNum ?? ''}
                  </span>
                  <span
                    style={{
                      position: 'relative',
                      zIndex: 1,
                      background: 'white',
                      paddingRight: '2px',
                    }}
                  >
                    {caption.text ? <strong>{caption.text}</strong> : null}
                    {caption.title ? <>{caption.text ? ' ' : ''}<em>{caption.title}</em></> : null}
                  </span>
                </div>
              );
            })
          ) : null}
        </div>
      );
    }
    case 'BlockQuote':
      return (
        <p key={index} style={{ ...base, paddingLeft: '0.5in', textAlign: 'left', textIndent: 0 }}>
          {ri(block.text)}
        </p>
      );
    case 'AuthorNote': {
      const authorNoteLabel = resolvePresentationLabel(block, presentationContext, 'authorNote', { includeMetadataLabel: true });
      return (
        <p key={index} style={{ ...base, textIndent: 0, textAlign: 'left' }}>
          {authorNoteLabel ? <><strong>{authorNoteLabel}</strong>{block.text ? ' ' : ''}</> : null}{block.text}
        </p>
      );
    }
    case 'Keywords': {
      const keywordsLabel = resolvePresentationLabel(block, presentationContext, 'keywords', { includeMetadataLabel: true });
      return (
        <p key={index} style={{ ...base, textIndent: 0 }}>
          {keywordsLabel ? <><em><strong>{keywordsLabel}</strong></em>{' '}</> : null}
          {ri(block.text || (Array.isArray(block.metadata?.keywords) ? block.metadata.keywords.join(', ') : String(block.metadata?.keywords || '')))}
        </p>
      );
    }
    case 'Appendix':
      {
        const appendixOrdinal = allBlocks
          .slice(0, index + 1)
          .filter(candidate => candidate?.type === 'Appendix').length;
        const appendix = resolveAppendixPresentation(block, presentationContext, appendixOrdinal);
        return (
          <div key={index} style={{ breakBefore: 'page' }}>
            {appendix.text ? <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', textIndent: 0 }}>{appendix.text}</p> : null}
            {appendix.title ? <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', textIndent: 0 }}>{appendix.title}</p> : null}
            {block.text ? <p style={{ ...base, textAlign: 'left' }}>{ri(block.text)}</p> : null}
          </div>
        );
      }
    case 'Footnote':
    case 'Endnote':
    case 'Note': {
      const noteLabel = resolvePresentationLabel(block, presentationContext, 'note', { includeMetadataLabel: true });
      return (
        <p key={index} style={{ ...base, fontSize: isIeee ? '8pt' : '10pt', textIndent: 0 }}>
          {noteLabel ? <strong>{noteLabel} </strong> : null}{ri(block.text)}
        </p>
      );
    }
    case 'Unsupported':
      return (
        <div key={index} style={{ ...base, border: '1px solid #f59e0b', background: '#fffbeb', padding: '8px', textIndent: 0 }}>
          <strong>Bloque no soportado ({block.metadata?.originalType || 'desconocido'})</strong>
          <p style={{ ...base, marginBottom: 0 }}>{ri(block.text)}</p>
        </div>
      );
    case 'Reference': {
      const displayText = resolveReferencePresentationText(block);
      const referenceWarnings = getReferenceCanvasWarnings({ ...(block.metadata ?? {}), text: displayText }, citationStyle);

      return (
        <div key={index}>
          <p
            style={{
              ...base,
              // IEEE sets the reference list in 8 pt with the [n] label hanging.
              ...(isIeee ? { fontSize: '8pt', textAlign: 'justify' as const } : {}),
              paddingLeft: isIeee ? '0.25in' : '0.5in',
              textIndent: block._isContinuation ? 0 : isIeee ? '-0.25in' : '-0.5in',
              overflowWrap: 'anywhere',
            }}
          >
            {ri(displayText)}
          </p>
          {referenceWarnings.map((warning, warningIndex) => (
            <p
              key={warningIndex}
              style={{
                ...base,
                paddingLeft: '0.5in',
                textIndent: 0,
                color: '#92400e',
                fontSize: '10pt',
              }}
            >
              {warning}
            </p>
          ))}
        </div>
      );
    }
    case 'ListItem': {
      const listInfo = lookupListMarker(block, index, allBlocks);
      return (
        <div key={index} style={{ ...base, display: 'flex', alignItems: 'flex-start', paddingLeft: listInfo?.level ? `${listInfo.level * 0.5}in` : undefined }}>
          <span style={{ width: '0.5in', flexShrink: 0 }}>{listInfo?.marker ?? '\u2022'}</span>
          <span style={{ flex: 1 }}>
            {ri(block.text.replace(/^[•-]\s*/, ''))}
          </span>
        </div>
      );
    }
    case 'Table': {
      const rows = parsePipeTableRows(String(block.text ?? ''));
      if (!rows || rows.length === 0) {
        return (
          <p key={index} style={{ ...base, textIndent: '0.5in' }}>
            {ri(block.text)}
          </p>
        );
      }

      const cellStyle: React.CSSProperties = {
        fontFamily: "'Times New Roman', Times, serif",
        fontSize: isIeee ? '8pt' : '12pt',
        lineHeight: isIeee ? '1.2' : '2',
        padding: isIeee ? '2px 5px' : '3px 8px',
        verticalAlign: 'top',
        color: '#000',
        wordBreak: 'break-word',
        overflowWrap: 'break-word',
      };
      const dataRows = rows.slice(1);
      const isNumericPattern =
        /^[-•]?[\d,]+(\.\d+)?(%|•)?$|^[-•]?\d+[•-]\d+$|^\.\d+$/;
      const numCols = rows[0].length;
      const isNumericCol = Array.from({ length: numCols }, (_, colIndex) => {
        if (colIndex === 0) return false;
        const filled = dataRows
          .map(row => (row[colIndex] ?? '').trim())
          .filter(
            value =>
              value !== '' &&
              value !== '•' &&
              value !== '-',
          );
        if (filled.length === 0) return false;
        return filled.filter(value => isNumericPattern.test(value)).length / filled.length >= 0.5;
      });

      const tableOrdinal = tableNum ?? allBlocks
        .slice(0, index + 1)
        .filter(candidate => candidate?.type === 'Table').length;
      const caption = resolveCaptionPresentation(block, presentationContext, 'table', tableOrdinal);
      const note = resolveNotePresentation(block, presentationContext);
      const specificNotes: Array<{ sup: string; text: string }> = Array.isArray(
        block?.metadata?.specificNotes,
      )
        ? block.metadata.specificNotes
        : [];

      const layout = resolveTableLayout(block, rows)!;
      const headerRowCount = getHeaderRowCount(layout);
      const tableCellNode = (cell: TableCell) => {
        const isHeader = cell.row < headerRowCount;
        const lastRow = cell.row + cell.rowSpan - 1;
        const style: React.CSSProperties = {
          ...cellStyle,
          textAlign: cell.align
            ?? (isNumericCol[cell.col] ? 'right' : cell.col === 0 ? 'left' : 'center'),
          ...(isHeader
            ? {
              fontWeight: 'bold',
              borderTop: cell.row === 0 ? '1.5px solid #000' : undefined,
              borderBottom: lastRow === headerRowCount - 1 ? '1.5px solid #000' : undefined,
            }
            : { borderBottom: lastRow === layout.rowCount - 1 ? '1.5px solid #000' : 'none' }),
          ...(cell.bold ? { fontWeight: 'bold' } : {}),
          ...(cell.italic ? { fontStyle: 'italic' } : {}),
          ...(cell.fill ? { background: `#${cell.fill}` } : {}),
          ...(cell.color ? { color: `#${cell.color}` } : {}),
        };
        const key = `${cell.row}:${cell.col}`;
        const props = {
          style,
          ...(cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
          ...(cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
        };
        return isHeader
          ? <th key={key} {...props}>{renderInline(cell.text)}</th>
          : <td key={key} {...props}>{renderInline(cell.text)}</td>;
      };
      const totalWidth = layout.widths.reduce((sum, width) => sum + width, 0);

      const captionPosition = caption.position === 'below' ? 'below' : 'above';
      const captionNode = (position: 'above' | 'below') => !block._isContinuation
        && captionPosition === position
        && (caption.text || caption.title) ? (
          <>
            {caption.text ? (
              <p style={{ ...base, fontWeight: 'bold', marginBottom: 0, textAlign: isIeee ? 'center' : 'left' }}>
                {caption.text}
              </p>
            ) : null}
            {caption.title ? (
              <p style={{ ...base, fontStyle: isIeee ? 'normal' : 'italic', marginBottom: '4pt', textAlign: isIeee ? 'center' : 'left' }}>
                {renderInline(caption.title)}
              </p>
            ) : null}
          </>
        ) : null;

      return (
        <div key={index} style={{ ...base, textIndent: 0, marginTop: '12pt', marginBottom: '6pt' }}>
          {captionNode('above')}
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              tableLayout: 'fixed',
              wordWrap: 'break-word',
            }}
          >
            {layout.widths.length === layout.columnCount ? (
              <colgroup>
                {layout.widths.map((width, columnIndex) => (
                  <col key={columnIndex} style={{ width: `${(width / totalWidth) * 100}%` }} />
                ))}
              </colgroup>
            ) : null}
            <thead>
              {layout.rows.slice(0, headerRowCount).map((row, rowIndex) => (
                <tr key={rowIndex}>{row.map(tableCellNode)}</tr>
              ))}
            </thead>
            <tbody>
              {layout.rows.slice(headerRowCount).map((row, rowIndex) => (
                <tr key={rowIndex}>{row.map(tableCellNode)}</tr>
              ))}
            </tbody>
          </table>
          {captionNode('below')}
          {note.text && (
            <p style={{ ...base, marginTop: '4pt' }}>
              {note.label ? <>{isIeee ? <strong>{note.label}</strong> : <em>{note.label}</em>}{' '}</> : null}
              {renderInline(note.text)}
            </p>
          )}
          {specificNotes.map((specificNote, noteIndex) => (
            <p
              key={noteIndex}
              style={{
                ...base,
                marginTop: noteIndex === 0 && !note.text ? '4pt' : '0',
              }}
            >
              <sup>
                {isIeee ? specificNote.sup : <em>{specificNote.sup}</em>}
              </sup>{' '}
              {renderInline(specificNote.text)}
            </p>
          ))}
        </div>
      );
    }
    case 'chart-request':
      {
        const statusText = String(block.metadata?.presentation?.statusText ?? block.metadata?.statusText ?? '').trim();
        if (!statusText) return null;
      return (
        <div
          key={index}
          style={{
            ...base,
            textIndent: 0,
            marginTop: '12pt',
            marginBottom: '6pt',
            textAlign: 'center',
            color: '#6b7280',
            fontStyle: 'italic',
          }}
        >
          {statusText}
        </div>
      );
      }
    case 'Figure': {
      const metadata = block.metadata || {};
      const figureOrdinal = figureNum ?? allBlocks
        .slice(0, index + 1)
        .filter(candidate => candidate?.type === 'Figure').length;
      const caption = resolveCaptionPresentation(block, presentationContext, 'figure', figureOrdinal);
      const note = resolveNotePresentation(block, presentationContext);
      const alternativeText = resolveImageAlternativeText(block);
      const errorText = String(metadata.error ?? metadata.presentation?.errorText ?? '').trim();
      const isErrorFigure = metadata.src == null && Boolean(errorText);
      const captionPosition = caption.position === 'below' ? 'below' : 'above';
      // Con las dimensiones reales, next/image recibe la proporción correcta y el
      // ancho fijo por CSS escala ambas medidas sin avisos de aspect ratio.
      const intrinsicSize = getDataUrlImageDimensions(metadata.src);
      // Same size and placement Word receives: the exporter's limits, capped by this page's text width.
      const figureLimits = resolveDocxFormatProfile(formatProfile.id, citationStyle, presentationContext).figure;
      const figureMaxWidthPx = Math.min(pageGeometry.contentWidthPx, figureLimits.maxWidthPx);
      const figureLayout = resolveFigureLayout(metadata, figureMaxWidthPx / PX_PER_PT);
      const fullFigureSize = resolveFigureSizePx(intrinsicSize, figureLayout, figureMaxWidthPx, figureLimits.maxHeightPx);
      // Pagination shrinks a figure slightly taller than the space left on its page (_fitScale).
      const fitScale = typeof block._fitScale === 'number' && block._fitScale > 0 && block._fitScale < 1 ? block._fitScale : 1;
      const figureSize = {
        width: Math.max(1, Math.floor(fullFigureSize.width * fitScale)),
        height: Math.max(1, Math.floor(fullFigureSize.height * fitScale)),
      };
      // The canvas shows a floating image at its horizontal position; text wrapping and the
      // vertical position only exist in Word, where the image is anchored to the page.
      const figureFloat = figureLayout.float;
      const figureAlign = figureFloat
        ? (figureFloat.offsetXPt !== undefined ? 'left' : figureFloat.h)
        : figureLayout.align;
      const figureLeftPx = figureFloat
        ? (figureFloat.offsetXPt !== undefined ? Math.max(0, figureFloat.offsetXPt * PX_PER_PT - pageGeometry.marginPx.left) : 0)
        : figureLayout.indentLeftPt * PX_PER_PT;
      const centeredCaptions = isIeee || isSrs;
      const captionNode = (position: 'above' | 'below') => captionPosition === position && (caption.text || caption.title) ? (
        <>
          {isIeee ? (
            // IEEE: "Fig. 1. Caption" on a single line.
            <p style={{ ...base, textAlign: 'center' }}>{[caption.text, caption.title].filter(Boolean).join(' ')}</p>
          ) : (
            <>
              {caption.text ? <p style={{ ...base, fontWeight: 'bold', textAlign: centeredCaptions ? 'center' : 'left' }}>{caption.text}</p> : null}
              {caption.title ? <p style={{ ...base, fontStyle: centeredCaptions ? 'normal' : 'italic', textAlign: centeredCaptions ? 'center' : 'left' }}>{caption.title}</p> : null}
            </>
          )}
        </>
      ) : null;
      return (
        <div key={index} style={{ ...base, textIndent: 0, marginTop: '12pt', marginBottom: '6pt' }}>
          {captionNode('above')}
          {metadata.src ? (
            <Image
              src={metadata.src}
              alt={alternativeText.description || alternativeText.title || caption.title || ''}
              width={intrinsicSize?.width ?? figureSize.width}
              height={intrinsicSize?.height ?? figureSize.height}
              unoptimized
              data-figure-image=""
              style={{
                width: `${figureSize.width}px`,
                maxWidth: '100%',
                height: 'auto',
                display: 'block',
                marginTop: 0,
                marginRight: figureAlign === 'right' ? 0 : 'auto',
                marginBottom: 0,
                marginLeft: figureAlign === 'left' ? `${figureLeftPx}px` : 'auto',
              }}
            />
          ) : isErrorFigure ? (
            <p style={{ ...base, textAlign: 'center', color: '#ef4444' }}>{errorText}</p>
          ) : null}
          {captionNode('below')}
          {note.text && !isErrorFigure && (
            <p style={{ ...base }}>
              {note.label ? <>{isIeee ? <strong>{note.label}</strong> : <em>{note.label}</em>}{' '}</> : null}
              {renderInline(note.text)}
            </p>
          )}
        </div>
      );
    }
    case 'Equation': {
      const equationText = String(block.text ?? '');
      const equationNumber = block.metadata?.number;
      const latexText = equationText
        .replace(/\*\*([^*]+)\*\*/g, '\\mathbf{$1}')
        .replace(/\*([^*\n]+)\*/g, '\\textit{$1}');
      const escapeHtml = (value: string) => value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
      let rendered = '';
      try {
        rendered = katex.renderToString(latexText, {
          displayMode: true,
          throwOnError: false,
          trust: false,
        });
      } catch {
        rendered = `<span style="color:red">${escapeHtml(equationText)}</span>`;
      }
      return (
        <div
          key={index}
          style={{
            ...base,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
            marginTop: '8px',
            marginBottom: '8px',
          }}
        >
          <div dangerouslySetInnerHTML={{ __html: rendered }} />
          {equationNumber != null && (
            <span style={{ ...base, position: 'absolute', right: 0, lineHeight: '2' }}>
              ({equationNumber})
            </span>
          )}
        </div>
      );
    }
    case 'Paragraph':
    default: {
      return (
        <p key={index} style={{ ...base, textAlign: isIeee ? 'justify' : 'left', textIndent: block._isContinuation ? 0 : isIeee ? IEEE_INDENT : '0.5in' }}>
          {ri(block.text)}
        </p>
      );
    }
  }
}
