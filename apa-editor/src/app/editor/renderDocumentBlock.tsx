import React from 'react';
import Image from 'next/image';
import katex from 'katex';
import type { ApaPaperType, CitationStyle } from '@/lib/citationStyle';
import { getReferenceCanvasWarnings } from '@/lib/referenceReview';
import { isApaLayoutSuppressed } from '@/lib/formatValidation';
import { getSemanticMetadataEntries, humanizeSemanticLabel, isReferenceSemanticBlock, stringifySemanticMetadata } from '@/lib/semanticBlockType';
import {
  PAGE_CONTENT_WIDTH,
  paginateBlocksWithHeights,
  parsePipeTableRows,
  renderTitlePageValue,
} from './pageHelpers';

interface RenderDocumentBlockArgs {
  block: any;
  index: number;
  allBlocks: any[];
  blockHeights: number[];
  tableNum?: number;
  figureNum?: number;
  diffPrevText?: string;
  citationStyle?: CitationStyle;
  apaPaperType?: ApaPaperType;
}

const BUILT_IN_BLOCK_TYPES = new Set([
  'HeaderImage', 'PageBreak', 'TitlePage', 'Title',
  'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6',
  'Heading', 'SectionHeader', 'Subheading', 'Abstract', 'Keywords',
  'TableOfContents', 'TableOfFigures', 'TableOfTables', 'BlockQuote',
  'AuthorNote', 'Appendix', 'Footnote', 'Endnote', 'Note', 'Unsupported',
  'Reference', 'ListItem', 'Table', 'TableCaption', 'Figure', 'FigureCaption',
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

function renderInline(text: string): React.ReactNode {
  if (!text) return text;
  const parts = text.split(
    /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*\n]+\*|_[^_\n]+_|\^[^^]+\^|https?:\/\/[^\s;)>\]]+)/,
  );
  if (parts.length === 1) return text;

  return parts.map((part, i) => {
    if (part.startsWith('***') && part.endsWith('***')) {
      return (
        <strong key={i}>
          <em>{part.slice(3, -3)}</em>
        </strong>
      );
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if (
      (part.startsWith('*') && part.endsWith('*')) ||
      (part.startsWith('_') && part.endsWith('_'))
    ) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    if (part.startsWith('^') && part.endsWith('^')) {
      return <sup key={i}>{part.slice(1, -1)}</sup>;
    }
    if (part.startsWith('http://') || part.startsWith('https://')) {
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            color: '#0563C1',
            textDecoration: 'underline',
            overflowWrap: 'anywhere',
            wordBreak: 'break-all',
          }}
        >
          {part}
        </a>
      );
    }
    return part;
  });
}

function renderInlineWithDiff(newText: string, oldText: string): React.ReactNode {
  if (!oldText) return renderInline(newText);

  const wordRegex = /\S+/g;
  const newWordMatches: { word: string; start: number; end: number }[] = [];
  let match: RegExpExecArray | null;
  while ((match = wordRegex.exec(newText)) !== null) {
    newWordMatches.push({ word: match[0], start: match.index, end: match.index + match[0].length });
  }

  const oldWords = oldText.match(/\S+/g) || [];
  const newWords = newWordMatches.map(word => word.word);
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
        oldWords[ii - 1] === newWords[jj - 1]
          ? dp[ii - 1][jj - 1] + 1
          : Math.max(dp[ii - 1][jj], dp[ii][jj - 1]);
    }
  }

  const commonWordIdx = new Set<number>();
  let ci = m;
  let cj = n;
  while (ci > 0 && cj > 0) {
    if (oldWords[ci - 1] === newWords[cj - 1]) {
      commonWordIdx.add(cj - 1);
      ci -= 1;
      cj -= 1;
    } else if (dp[ci - 1][cj] > dp[ci][cj - 1]) {
      ci -= 1;
    } else {
      cj -= 1;
    }
  }

  const segments: { text: string; isNew: boolean }[] = [];
  let cursor = 0;
  const push = (text: string, isNew: boolean) => {
    if (!text) return;
    const last = segments[segments.length - 1];
    if (last && last.isNew === isNew) last.text += text;
    else segments.push({ text, isNew });
  };

  for (let wi = 0; wi < newWordMatches.length; wi += 1) {
    const { start, end } = newWordMatches[wi];
    if (start > cursor) push(newText.slice(cursor, start), false);
    push(newText.slice(start, end), !commonWordIdx.has(wi));
    cursor = end;
  }
  if (cursor < newText.length) push(newText.slice(cursor), false);

  return segments.map((segment, index) =>
    segment.isNew ? (
      <mark
        key={index}
        style={{
          background: 'rgba(79,70,229,0.2)',
          color: 'inherit',
          borderRadius: '2px',
          padding: '0 1px',
          textDecoration: 'none',
          fontStyle: 'inherit',
          fontWeight: 'inherit',
        }}
      >
        {renderInline(segment.text)}
      </mark>
    ) : (
      <React.Fragment key={index}>{renderInline(segment.text)}</React.Fragment>
    ),
  );
}

function toRoman(value: number): string {
  const numerals: Array<[number, string]> = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let remaining = Math.max(1, Math.trunc(value));
  let result = '';
  for (const [amount, numeral] of numerals) {
    while (remaining >= amount) {
      result += numeral;
      remaining -= amount;
    }
  }
  return result;
}

export function renderDocumentBlock({
  block,
  index,
  allBlocks,
  blockHeights,
  tableNum,
  figureNum,
  diffPrevText,
  citationStyle = 'apa7',
  apaPaperType = 'student',
}: RenderDocumentBlockArgs): React.ReactNode {
  const isIeee = citationStyle === 'ieee';
  const isProfessionalApa = !isIeee && apaPaperType === 'professional';
  const ri = (text: string) =>
    diffPrevText !== undefined ? renderInlineWithDiff(text, diffPrevText) : renderInline(text);

  const base: React.CSSProperties = {
    fontFamily: "'Times New Roman', 'Times', serif",
    fontSize: isIeee ? '10pt' : '12pt',
    lineHeight: isIeee ? '1.2' : '2',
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
        ?? (metadata.lang === 'en' ? 'Author Note' : 'Nota del autor'),
      ).trim();
      if (isIeee) {
        return (
          <div key={index} style={{ ...base, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0 }}>
            <p style={{ ...base, fontSize: '12pt', fontWeight: 'bold', textAlign: 'center', whiteSpace: 'pre-line' }}>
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
                <p style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>{authorNoteLabel}</p>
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
      return (
        <p key={index} style={{ ...base, fontWeight: 'bold', textAlign: isIeee ? 'left' : 'center' }}>
          {ri(block.text)}
        </p>
      );
    case 'Heading2':
      return (
        <p key={index} style={{ ...base, fontWeight: 'bold', textAlign: 'left' }}>
          {ri(block.text)}
        </p>
      );
    case 'Heading3':
      return (
        <p
          key={index}
          style={{ ...base, fontWeight: 'bold', fontStyle: isIeee ? 'normal' : 'italic', textAlign: 'left' }}
        >
          {ri(block.text)}
        </p>
      );
    case 'Heading4': {
      const dot = block.text?.indexOf('. ');
      if (dot > -1) {
        return (
          <p key={index} style={{ ...base, textIndent: isIeee ? 0 : '0.5in' }}>
            <span style={{ fontWeight: 'bold' }}>{ri(block.text.slice(0, dot + 1))}</span>
            {ri(block.text.slice(dot + 1))}
          </p>
        );
      }
      return (
        <p key={index} style={{ ...base, fontWeight: 'bold', textIndent: isIeee ? 0 : '0.5in' }}>
          {ri(block.text)}
        </p>
      );
    }
    case 'Heading5': {
      const dot = block.text?.indexOf('. ');
      if (dot > -1) {
        return (
          <p key={index} style={{ ...base, textIndent: isIeee ? 0 : '0.5in' }}>
            <span style={{ fontWeight: 'bold', fontStyle: isIeee ? 'normal' : 'italic' }}>
              {ri(block.text.slice(0, dot + 1))}
            </span>
            {ri(block.text.slice(dot + 1))}
          </p>
        );
      }
      return (
        <p
          key={index}
          style={{ ...base, fontWeight: 'bold', fontStyle: isIeee ? 'normal' : 'italic', textIndent: isIeee ? 0 : '0.5in' }}
        >
          {ri(block.text)}
        </p>
      );
    }
    case 'Abstract': {
      const keywords = block.metadata?.keywords;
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
                <strong>{block.metadata?.label || 'Abstract'}-</strong> {ri(block.text)}
              </p>
              {!block._isContinuation && keywordString && (
                <p style={{ ...base, textAlign: 'justify' }}>
                  <strong>Index Terms-</strong> {keywordString}
                </p>
              )}
            </>
          ) : (
            <>
          {!block._isContinuation && (
            <p style={{ ...base, fontWeight: 'bold', textAlign: 'center' }}>
              {block.metadata?.label || 'Resumen'}
            </p>
          )}
          <p style={{ ...base, textAlign: 'left', textIndent: 0 }}>{ri(block.text)}</p>
          {!block._isContinuation && keywordString && (
            <p style={{ ...base, textAlign: 'left', textIndent: 0 }}>
              <em>
                <strong>Palabras clave:</strong>
              </em>{' '}
              {keywordString}
            </p>
          )}
            </>
          )}
        </div>
      );
    }
    case 'TableOfContents': {
      const tocLabel =
        block.text || (block.metadata?.lang === 'en' ? 'Table of Contents' : 'Tabla de contenido');
      const headingTypes = ['Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'];
      const tocEntries = allBlocks
        .map((entry, entryIdx) => ({ block: entry, idx: entryIdx }))
        .filter(({ block: entry }) => headingTypes.includes(entry?.type) && entry?.text?.trim());

      const pages = paginateBlocksWithHeights(allBlocks, blockHeights);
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
          <p
            style={{
              ...base,
              fontWeight: 'bold',
              textAlign: 'center',
              textIndent: 0,
              marginBottom: '4px',
            }}
          >
            {tocLabel}
          </p>
          {tocEntries.length === 0 ? (
            <p style={{ ...base, textIndent: 0, color: '#6b7280', fontStyle: 'italic' }}>
              [Agrega títulos al documento para generar la tabla de contenido]
            </p>
          ) : (
            tocEntries.map(({ block: entry, idx: entryIdx }, entryIndex) => {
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
                    {entry.text.trim()}
                  </span>
                </div>
              );
            })
          )}
        </div>
      );
    }
    case 'TableOfFigures': {
      const tofLabel =
        block.text || (block.metadata?.lang === 'en' ? 'Table of Figures' : 'Tabla de ilustraciones');
      const figureEntries = allBlocks
        .map((entry, entryIdx) => ({ block: entry, idx: entryIdx }))
        .filter(({ block: entry }) => entry?.type === 'Figure');

      const pages = paginateBlocksWithHeights(allBlocks, blockHeights);
      const blockToPage: Record<number, number> = {};
      pages.forEach((pageBlocks, pageIndex) => {
        pageBlocks.forEach(pageBlock => {
          const globalIdx = allBlocks.indexOf(pageBlock);
          if (globalIdx >= 0) blockToPage[globalIdx] = pageIndex + 1;
        });
      });

      return (
        <div key={index} style={{ width: '100%' }}>
          <p
            style={{
              ...base,
              fontWeight: 'bold',
              textAlign: 'center',
              textIndent: 0,
              marginBottom: '4px',
            }}
          >
            {tofLabel}
          </p>
          {figureEntries.length === 0 ? (
            <p style={{ ...base, textIndent: 0, color: '#6b7280', fontStyle: 'italic' }}>
              [Agrega ilustraciones al documento para generar la tabla]
            </p>
          ) : (
            figureEntries.map(({ block: entry, idx: entryIdx }, entryIndex) => {
              const pageNum = blockToPage[entryIdx];
              const figTitle = (entry.metadata?.title || entry.text || '').replace(
                /^(Figura|Figure)\s+\d+[\.:]?\s*/i,
                '',
              );
              const label = block.metadata?.lang === 'en' ? `Figure ${entryIndex + 1}` : `Figura ${entryIndex + 1}`;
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
                    <strong>{label}</strong>
                    {figTitle ? (
                      <>
                        . <em>{figTitle}</em>
                      </>
                    ) : null}
                  </span>
                </div>
              );
            })
          )}
        </div>
      );
    }
    case 'TableOfTables': {
      const tableListLabel =
        block.text || (block.metadata?.lang === 'en' ? 'List of Tables' : 'Lista de cuadros');
      const tableEntries = allBlocks
        .map((entry, entryIdx) => ({ block: entry, idx: entryIdx }))
        .filter(({ block: entry }) =>
          entry?.type === 'Table' ||
          (entry?.type === 'Paragraph' && parsePipeTableRows(String(entry?.text ?? ''))),
        );

      const pages = paginateBlocksWithHeights(allBlocks, blockHeights);
      const blockToPage: Record<number, number> = {};
      pages.forEach((pageBlocks, pageIndex) => {
        pageBlocks.forEach(pageBlock => {
          const globalIdx = allBlocks.indexOf(pageBlock);
          if (globalIdx >= 0) blockToPage[globalIdx] = pageIndex + 1;
        });
      });

      return (
        <div key={index} style={{ width: '100%' }}>
          <p
            style={{
              ...base,
              fontWeight: 'bold',
              textAlign: 'center',
              textIndent: 0,
              marginBottom: '4px',
            }}
          >
            {tableListLabel}
          </p>
          {tableEntries.length === 0 ? (
            <p style={{ ...base, textIndent: 0, color: '#6b7280', fontStyle: 'italic' }}>
              [Agrega cuadros o tablas al documento para generar la lista]
            </p>
          ) : (
            tableEntries.map(({ block: entry, idx: entryIdx }, entryIndex) => {
              const pageNum = blockToPage[entryIdx];
              const tableTitle = String(entry.metadata?.title || '').trim();
              const label = block.metadata?.lang === 'en' ? `Table ${entryIndex + 1}` : `Tabla ${entryIndex + 1}`;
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
                    <strong>{label}</strong>
                    {tableTitle ? (
                      <>
                        . <em>{tableTitle}</em>
                      </>
                    ) : null}
                  </span>
                </div>
              );
            })
          )}
        </div>
      );
    }
    case 'BlockQuote':
      return (
        <p key={index} style={{ ...base, paddingLeft: '0.5in', textAlign: 'left', textIndent: 0 }}>
          {ri(block.text)}
        </p>
      );
    case 'AuthorNote':
      return (
        <p key={index} style={{ ...base, textIndent: 0, textAlign: 'left' }}>
          <strong>{block.metadata?.label || (isIeee ? 'Author Information' : 'Nota del autor')}</strong>{block.text ? ` ${block.text}` : ''}
        </p>
      );
    case 'Keywords':
      return (
        <p key={index} style={{ ...base, textIndent: 0 }}>
          <em><strong>{block.metadata?.label || (isIeee ? 'Index Terms-' : 'Palabras clave:')}</strong></em>{' '}
          {ri(block.text || (Array.isArray(block.metadata?.keywords) ? block.metadata.keywords.join(', ') : String(block.metadata?.keywords || '')))}
        </p>
      );
    case 'Appendix':
      {
        const appendixOrdinal = allBlocks
          .slice(0, index + 1)
          .filter(candidate => candidate?.type === 'Appendix').length;
        const appendixCount = allBlocks.filter(candidate => candidate?.type === 'Appendix').length;
        const appendixBaseLabel = isIeee || block.metadata?.lang === 'en' ? 'Appendix' : 'Apéndice';
        const generatedAppendixLabel = appendixCount > 1
          ? `${appendixBaseLabel} ${String.fromCharCode(64 + appendixOrdinal)}`
          : appendixBaseLabel;
        const appendixLabel = block.metadata?.label || generatedAppendixLabel;
        const appendixTitle = String(block.metadata?.title ?? '').trim();
        return (
          <div key={index} style={{ breakBefore: 'page' }}>
            <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', textIndent: 0 }}>{appendixLabel}</p>
            {appendixTitle ? <p style={{ ...base, fontWeight: 'bold', textAlign: 'center', textIndent: 0 }}>{appendixTitle}</p> : null}
            {block.text ? <p style={{ ...base, textAlign: 'left' }}>{ri(block.text)}</p> : null}
          </div>
        );
      }
    case 'Footnote':
    case 'Endnote':
    case 'Note':
      return (
        <p key={index} style={{ ...base, fontSize: isIeee ? '8pt' : '10pt', textIndent: 0 }}>
          {block.metadata?.label ? <strong>{block.metadata.label} </strong> : null}{ri(block.text)}
        </p>
      );
    case 'Unsupported':
      return (
        <div key={index} style={{ ...base, border: '1px solid #f59e0b', background: '#fffbeb', padding: '8px', textIndent: 0 }}>
          <strong>Bloque no soportado ({block.metadata?.originalType || 'desconocido'})</strong>
          <p style={{ ...base, marginBottom: 0 }}>{ri(block.text)}</p>
        </div>
      );
    case 'Reference': {
      const referenceWarnings = getReferenceCanvasWarnings({ ...(block.metadata ?? {}), text: block.text }, citationStyle);
      let displayText = block.text ?? '';

      const urlToAppend =
        block.metadata?.url ||
        (block.metadata?.doi
          ? `https://doi.org/${block.metadata.doi.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')}`
          : null);

      if (urlToAppend) {
        const originalText = block._originalText ?? displayText;
        const cleanOriginal = originalText.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
        const cleanUrl = urlToAppend.toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
        const isUrlMissing = !cleanOriginal.includes(cleanUrl);

        if (isUrlMissing && (!block._originalText || block._isContinuation)) {
          displayText = displayText.replace(/\s*\.?\s*$/, '') + '. ' + urlToAppend;
        }
      }

      return (
        <div key={index}>
          <p
            style={{
              ...base,
              paddingLeft: '0.5in',
              textIndent: block._isContinuation ? 0 : '-0.5in',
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
    case 'ListItem':
      return (
        <div key={index} style={{ ...base, display: 'flex', alignItems: 'flex-start' }}>
          <span style={{ width: '0.5in', flexShrink: 0 }}>&bull;</span>
          <span style={{ flex: 1 }}>
            {ri(block.text.replace(/^[•-]\s*/, ''))}
          </span>
        </div>
      );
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

      const titleCaseAPA = (value: string): string => {
        const minor = new Set([
          'a',
          'an',
          'the',
          'and',
          'but',
          'or',
          'nor',
          'for',
          'so',
          'yet',
          'as',
          'at',
          'by',
          'in',
          'of',
          'on',
          'to',
          'up',
          'via',
          'per',
        ]);
        return value.replace(/\S+/g, (word, offset) => {
          const clean = word.replace(
            /[^a-zA-Z•]/g,
            '',
          );
          if (offset === 0 || !minor.has(clean.toLowerCase())) {
            return word.charAt(0).toUpperCase() + word.slice(1);
          }
          return word.toLowerCase();
        });
      };

      const rawTitle = String(block.metadata?.title ?? '')
        .replace(/^(Tabla|Table)\s+\d+\s*[.:\-]?\s*/i, '')
        .replace(/\*\*/g, '')
        .replace(/\*/g, '')
        .trim();
      const displayTitle = rawTitle ? (isIeee ? rawTitle.toUpperCase() : titleCaseAPA(rawTitle)) : '';
      const tableLabel = isIeee
        ? `TABLE ${toRoman(tableNum ?? 1)}`
        : `${block.metadata?.lang === 'en' ? 'Table' : 'Tabla'} ${tableNum ?? 1}`;
      const specificNotes: Array<{ sup: string; text: string }> = Array.isArray(
        block?.metadata?.specificNotes,
      )
        ? block.metadata.specificNotes
        : [];

      return (
        <div key={index} style={{ ...base, textIndent: 0, marginTop: '12pt', marginBottom: '6pt' }}>
          {!block._isContinuation && (
            <p style={{ ...base, fontWeight: 'bold', marginBottom: 0, textAlign: isIeee ? 'center' : 'left' }}>
              {tableLabel}
            </p>
          )}
          {displayTitle && (
            <p style={{ ...base, fontStyle: isIeee ? 'normal' : 'italic', marginBottom: '4pt', textAlign: isIeee ? 'center' : 'left' }}>
              {renderInline(displayTitle)}
            </p>
          )}
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              tableLayout: 'fixed',
              wordWrap: 'break-word',
            }}
          >
            <thead>
              <tr>
                {rows[0].map((cell, cellIndex) => (
                  <th
                    key={cellIndex}
                    style={{
                      ...cellStyle,
                      fontWeight: 'bold',
                      textAlign: isNumericCol[cellIndex]
                        ? 'right'
                        : cellIndex === 0
                          ? 'left'
                          : 'center',
                      borderTop: '1.5px solid #000',
                      borderBottom: '1.5px solid #000',
                    }}
                  >
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dataRows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      style={{
                        ...cellStyle,
                        textAlign: isNumericCol[cellIndex]
                          ? 'right'
                          : cellIndex === 0
                            ? 'left'
                            : 'center',
                        borderBottom: rowIndex === dataRows.length - 1 ? '1.5px solid #000' : 'none',
                      }}
                    >
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {block?.metadata?.note && (
            <p style={{ ...base, marginTop: '4pt' }}>
              {isIeee ? 'Note: ' : <><em>Nota.</em>{' '}</>}
              {renderInline(
                String(block.metadata.note)
                  .replace(/^(Nota|Note)\.?\s*/i, '')
                  .replace(/\*\*/g, '')
                  .replace(/\*/g, '')
                  .trim(),
              )}
            </p>
          )}
          {specificNotes.map((specificNote, noteIndex) => (
            <p
              key={noteIndex}
              style={{
                ...base,
                marginTop: noteIndex === 0 && !block?.metadata?.note ? '4pt' : '0',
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
          • Generando gráfica con Python/matplotlib•
        </div>
      );
    case 'Figure': {
      const metadata = block.metadata || {};
      const isErrorFigure =
        metadata.src == null &&
        typeof metadata.note === 'string' &&
        metadata.note.startsWith('Error al generar');
      return (
        <div key={index} style={{ ...base, textIndent: 0, marginTop: '12pt', marginBottom: '6pt' }}>
          {!isIeee && figureNum != null && <p style={{ ...base, fontWeight: 'bold' }}>{metadata.lang === 'en' ? 'Figure' : 'Figura'} {figureNum}</p>}
          {!isIeee && metadata.title && (
            <p style={{ ...base, fontStyle: 'italic' }}>
              {String(metadata.title).replace(/^Figura\s+\d+[\.:]?\s*/i, '').trim()}
            </p>
          )}
          {metadata.src ? (
            <Image
              src={metadata.src}
              alt={metadata.title || 'Figura'}
              width={PAGE_CONTENT_WIDTH}
              height={351}
              unoptimized
              style={{
                maxWidth: '100%',
                height: 'auto',
                display: 'block',
                marginTop: 0,
                marginRight: 'auto',
                marginBottom: 0,
                marginLeft: 'auto',
              }}
            />
          ) : isErrorFigure ? (
            <p style={{ ...base, textAlign: 'center', color: '#ef4444' }}>{metadata.note}</p>
          ) : (
            <p style={{ ...base, textAlign: 'center', color: '#9ca3af', fontStyle: 'italic' }}>
              [Imagen no disponible]
            </p>
          )}
          {metadata.note && !isErrorFigure && (
            <p style={{ ...base }}>
              {isIeee ? 'Note: ' : <><em>Nota.</em> </>}
              {renderInline(String(metadata.note).replace(/^(Nota|Note)\.?\s*/i, ''))}
            </p>
          )}
          {isIeee && metadata.title && figureNum != null && (
            <p style={{ ...base, textAlign: 'center' }}>
              Fig. {figureNum}. {String(metadata.title).replace(/^(Figura|Figure|Fig\.)\s+\d+[\.:]?\s*/i, '').trim()}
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
      const parsedTable = parsePipeTableRows(String(block.text ?? ''));
      if (parsedTable) {
        return renderDocumentBlock({
          block: { ...block, type: 'Table', text: String(block.text ?? '') },
          index,
          allBlocks,
          blockHeights,
          tableNum,
          citationStyle,
        });
      }

      const inlineBullets = block.text
        ?.split(/\s*•s*/)
        .filter((item: string) => item.trim());
      if (inlineBullets && inlineBullets.length > 1) {
        return (
          <div key={index}>
            {inlineBullets.map((item: string, itemIndex: number) => (
              <div key={itemIndex} style={{ ...base, display: 'flex', paddingLeft: '0.5in' }}>
                <span style={{ marginRight: '0.3em', flexShrink: 0 }}>&bull;</span>
                <span>{item}</span>
              </div>
            ))}
          </div>
        );
      }

      return (
        <p key={index} style={{ ...base, textAlign: isIeee ? 'justify' : 'left', textIndent: isIeee || block._isContinuation ? 0 : '0.5in' }}>
          {ri(block.text)}
        </p>
      );
    }
  }
}
