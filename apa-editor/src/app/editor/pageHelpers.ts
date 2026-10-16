import { estimateBlockPageHeight, isStandalonePageBlock } from '@/lib/documentPageMetrics';
import { LETTER_PAGE_GEOMETRY, getDocumentFormatProfile, type PageGeometry } from '@/lib/documentFormat';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';
import { geometryForOrientation, geometryOrientation, resolveBlockOrientation, type PageOrientation } from '@/lib/pageLayout';
import {
  CODEX_MODEL_OPTIONS,
  DEFAULT_CODEX_MODEL_ID,
  DEFAULT_GEMINI_CLI_FALLBACK_MODELS,
  DEFAULT_GEMINI_REST_FALLBACK_MODELS,
  DEFAULT_WEB_SEARCH_PRIMARY_MODEL,
  DEEPSEEK_MODEL_OPTIONS,
  GEMINI_CLI_MODEL_OPTIONS,
  GEMINI_REST_MODEL_OPTIONS,
  WEB_SEARCH_MODEL_OPTIONS,
  ZAI_MODEL_OPTIONS,
  isWebSearchCompatibleModel,
  normalizeDeepSeekModelId,
  normalizeGeminiRestFallbackModels,
  normalizeZaiModelId,
} from '@/lib/llm/modelCatalog';

export type { CodexModelId, DeepSeekModelId, GeminiRestModelId, WebSearchModelId, ZaiModelId } from '@/lib/llm/modelCatalog';

export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type CodexTextVerbosity = 'low' | 'medium' | 'high';
export type CodexNativeWebSearchMode = 'cached' | 'live';
export type CodexNativeWebSearchContextSize = 'low' | 'medium' | 'high';
export type ZaiWebSearchBackend = 'gemini' | 'zai';
export const DEFAULT_CODEX_REASONING_EFFORT: CodexReasoningEffort = 'medium';
export const DEFAULT_CODEX_TEXT_VERBOSITY: CodexTextVerbosity = 'medium';
export const DEFAULT_ZAI_WEB_SEARCH_BACKEND: ZaiWebSearchBackend = 'zai';

export function buildOllamaModelOptions(currentModel: string, discoveredModels: string[]): string[] {
  const normalizedCurrent = currentModel.trim();
  const normalizedDiscovered = Array.from(
    new Set(
      discoveredModels
        .map(model => model.trim())
        .filter(Boolean),
    ),
  );

  if (!normalizedCurrent) return normalizedDiscovered;
  if (normalizedDiscovered.includes(normalizedCurrent)) return normalizedDiscovered;
  return [normalizedCurrent, ...normalizedDiscovered];
}

export interface Comment {
  id: string;
  text: string;
  blockIndices: number[];
  selection: string;
  status: 'pending' | 'completed';
  author?: string;
  date?: string;
}

export interface ReasoningStep {
  phase: 'plan' | 'skill_route' | 'execute' | 'verify' | 'reflect' | 'thought';
  stepIndex: number;
  label: string;
  detail: string;
  fullText?: string;
  status?: 'pending' | 'running' | 'completed' | 'failed';
  confidence?: number;
  toolName?: string;
  outcome?: 'ok' | 'partial' | 'skipped' | 'failed';
}

export interface TaskPlan {
  taskType: string;
  steps: string[];
  estimatedLoops: number;
  selectedSkills: string[];
}

export interface VerificationCheck {
  name: string;
  result: 'ok' | 'warning' | 'fail';
  detail: string;
}

export interface VerificationResult {
  passed: boolean;
  checks: VerificationCheck[];
  corrections: string[];
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  thoughts?: string[];
  thinkingStream?: string;
  selectionPreview?: string;
  images?: { name: string; data: string; mimeType: string }[];
  reasoningSteps?: ReasoningStep[];
  taskPlan?: TaskPlan;
  verificationResult?: VerificationResult;
  checkpoint?: { id: string; label: string };
}


export interface Checkpoint {
  id: string;
  label: string;
  createdAt: number;
  blocks: any[];
  comments: Comment[];
  chatThread: ChatMessage[];
  canvasHistory: CanvasRevision[];
  canvasHistoryIndex: number;
}

export interface ChatSession {
  id: string;
  title: string;
  docTitle: string;
  createdAt: number;
  lastMessageAt?: number;
  messageCount?: number;
  blocks: any[];
  chatThread: ChatMessage[];
  canvasHistory?: CanvasRevision[];
  canvasHistoryIndex?: number;
  comments?: Comment[];
  checkpoints?: Checkpoint[];
  rawContent?: string;
  favorite?: boolean;
  claudeCodeSessionId?: string;
}

export interface CanvasRevision {
  blocks: any[];
  comments: Comment[];
  source: 'import' | 'auto-structure' | 'chat';
  summary: string;
  createdAt: number;
}

export function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export { parsePipeTableRows } from '@/lib/pipeTable';

/** Serialized content of a block without its identity: a block that only gained an id has not changed. */
export function blockContentKey(block: any): string {
  if (block && typeof block === 'object' && !Array.isArray(block) && 'id' in block) {
    const { id: _id, ...content } = block;
    return JSON.stringify(content);
  }
  return JSON.stringify(block);
}

export function areBlockListsEqual(left: any[] | null | undefined, right: any[] | null | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return !left && !right;
  if (left.length !== right.length) return false;
  try {
    return left.every((block, index) => blockContentKey(block) === blockContentKey(right[index]));
  } catch {
    return false;
  }
}

/**
 * Blocks of `next` that differ from `previous`, with the text they replaced (for the Canvas diff).
 * Ids are identity, not content: the first edit of a document gives every block an id and must not
 * mark the whole document as changed.
 */
export function diffBlocks(previous: any[], next: any[]): { changed: Set<number>; prevTexts: Map<number, string> } {
  const changed = new Set<number>();
  const prevTexts = new Map<number, string>();

  if (next.length === previous.length) {
    // Nothing inserted or deleted: compare position by position.
    next.forEach((block, index) => {
      if (blockContentKey(previous[index]) !== blockContentKey(block)) {
        changed.add(index);
        prevTexts.set(index, previous[index]?.text ?? '');
      }
    });
    return { changed, prevTexts };
  }

  // Blocks were inserted or deleted: only the genuinely new or modified ones are flagged.
  const known = new Set(previous.map(blockContentKey));
  next.forEach((block, index) => {
    if (known.has(blockContentKey(block))) return;
    changed.add(index);
    // The previous block of the same type is the closest text to diff against.
    const sameType = previous.find((candidate: any) => candidate?.type === block?.type);
    prevTexts.set(index, sameType?.text ?? '');
  });
  return { changed, prevTexts };
}

/** What a chat answer changed in the document, kept on its message so the Canvas can mark it again. */
export interface DocumentChanges {
  /** Block id, or `#index` for a block without one. */
  keys: string[];
  previousTexts: Record<string, string>;
}

const documentChangeKey = (block: any, index: number): string =>
  typeof block?.id === 'string' && block.id ? block.id : `#${index}`;

export function recordDocumentChanges(blocks: any[], changed: Set<number>, prevTexts: Map<number, string>): DocumentChanges {
  const keys: string[] = [];
  const previousTexts: Record<string, string> = {};
  [...changed].sort((a, b) => a - b).forEach(index => {
    const key = documentChangeKey(blocks[index], index);
    keys.push(key);
    previousTexts[key] = prevTexts.get(index) ?? '';
  });
  return { keys, previousTexts };
}

/**
 * Positions in the current document of the blocks a message changed. Ids follow a block when later
 * edits move it; a block that was deleted since is left out.
 */
export function resolveDocumentChanges(blocks: any[], changes: DocumentChanges): { changed: Set<number>; prevTexts: Map<number, string> } {
  const changed = new Set<number>();
  const prevTexts = new Map<number, string>();
  const indexById = new Map<string, number>();
  blocks.forEach((block, index) => {
    if (typeof block?.id === 'string' && block.id) indexById.set(block.id, index);
  });
  for (const key of changes.keys) {
    const index = key.startsWith('#') ? Number(key.slice(1)) : indexById.get(key);
    if (index === undefined || !Number.isInteger(index) || index < 0 || index >= blocks.length) continue;
    changed.add(index);
    prevTexts.set(index, changes.previousTexts[key] ?? '');
  }
  return { changed, prevTexts };
}
import { splitTablePresentation } from '@/lib/tableModel';
import { MIN_FIGURE_FIT_SCALE } from '@/lib/figureLayout';

export { CODEX_MODEL_OPTIONS, DEFAULT_CODEX_MODEL_ID, DEEPSEEK_MODEL_OPTIONS, GEMINI_CLI_MODEL_OPTIONS, GEMINI_REST_MODEL_OPTIONS, WEB_SEARCH_MODEL_OPTIONS, ZAI_MODEL_OPTIONS, DEFAULT_GEMINI_CLI_FALLBACK_MODELS, DEFAULT_GEMINI_REST_FALLBACK_MODELS, DEFAULT_WEB_SEARCH_PRIMARY_MODEL, isWebSearchCompatibleModel, normalizeDeepSeekModelId, normalizeGeminiRestFallbackModels, normalizeZaiModelId };

export function repairVisibleText(value: string | null | undefined): string {
  if (!value) return '';
  let current = value;

  const tryLatin1Utf8 = (input: string) => {
    try {
      const bytes = Uint8Array.from(Array.from(input, char => char.charCodeAt(0) & 0xff));
      const decoded = new TextDecoder('utf-8').decode(bytes);
      return decoded && !decoded.includes('\uFFFD') ? decoded : input;
    } catch {
      return input;
    }
  };

  const tryEscapeDecode = (input: string) => {
    try {
      const decoded = decodeURIComponent(escape(input));
      return decoded && !decoded.includes('\uFFFD') ? decoded : input;
    } catch {
      return input;
    }
  };

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!/[ÃÂâ]/.test(current)) break;
    const decoded = tryEscapeDecode(tryLatin1Utf8(current));
    if (!decoded || decoded === current) break;
    current = decoded;
  }

  return current
    .replace(/Â·/g, '·')
    .replace(/â€¦/g, '...')
    .replace(/â€œ/g, '"')
    .replace(/â€/g, '"')
    .replace(/â€"/g, '-')
    .replace(/â€"/g, '-')
    .replace(/â€˜|â€™/g, "'")
    .replace(/Â/g, '');
}

export function normalizeChatSession(session: ChatSession): ChatSession {
  return {
    ...session,
    title: repairVisibleText(session.title),
    docTitle: repairVisibleText(session.docTitle) || session.docTitle || 'Sin documento',
  };
}

export function estimateBlockHeight(
  block: any,
  geometry: PageGeometry = LETTER_PAGE_GEOMETRY,
  options: { titlePageFillsPage?: boolean } = {},
): number {
  switch (block.type) {
    case 'TitlePage':
      // An IEEE paper opens with its title block on the first page, followed by the abstract.
      return options.titlePageFillsPage === false ? geometry.lineHeightPx * 8 : geometry.contentHeightPx;
    case 'PageBreak':
    case 'TableOfContents':
    case 'TableOfFigures':
    case 'TableOfTables':
      return geometry.contentHeightPx;
    default: {
      return estimateBlockPageHeight(block, geometry);
    }
  }
}

export type PaginationOptions = {
  geometry?: PageGeometry;
  /** APA starts the reference list on a new page; the SRS keeps it in the flow. */
  pageBreakBeforeReferences?: boolean;
  /** APA starts every appendix on a new page; the SRS numbers its annexes as ordinary sections. */
  pageBreakBeforeAppendix?: boolean;
  /** APA and the SRS give the title page a page of its own; an IEEE paper continues on the same page. */
  titlePageFillsPage?: boolean;
  /** Measured height of each Figure's image (by block index), used to shrink a figure into the space left on a page. */
  figureImageHeights?: number[];
};

/** Pagination rules of a document format (geometry and format-specific page breaks). */
export function getPaginationOptions(format?: unknown): PaginationOptions {
  const profile = getDocumentFormatProfile(format);
  // Only APA moves the reference list and each appendix to a new page; IEEE and the SRS keep them in the flow.
  const isApa = profile.family === 'apa';
  return {
    geometry: profile.page,
    pageBreakBeforeReferences: isApa,
    pageBreakBeforeAppendix: isApa,
    titlePageFillsPage: profile.family !== 'ieee-paper',
  };
}

export function paginateBlocksWithHeights(
  blocks: any[],
  measuredHeights: number[],
  options: PaginationOptions = {},
): any[][] {
  return paginateDocumentPages(blocks, measuredHeights, options).map(page => page.blocks);
}

export type PaginatedPage = { blocks: any[]; orientation: PageOrientation; geometry: PageGeometry };

/**
 * Pages of the Canvas with the orientation of each one. A block declaring another orientation
 * than the page it would land on (metadata.presentation.orientation) starts a new page with the
 * rotated page box, as the section break of the Word export does.
 */
export function paginateDocumentPages(
  blocks: any[],
  measuredHeights: number[],
  options: PaginationOptions = {},
): PaginatedPage[] {
  const documentGeometry = options.geometry ?? LETTER_PAGE_GEOMETRY;
  const documentOrientation = geometryOrientation(documentGeometry);
  const pageBreakBeforeReferences = options.pageBreakBeforeReferences !== false;
  const pageBreakBeforeAppendix = options.pageBreakBeforeAppendix !== false;
  const titlePageFillsPage = options.titlePageFillsPage !== false;
  const figureImageHeights = options.figureImageHeights ?? [];
  let orientation = documentOrientation;
  let geometry = documentGeometry;
  let pageHeight = geometry.contentHeightPx;
  let lineH = geometry.lineHeightPx;
  let cpl = geometry.charsPerLine;
  const pages: any[][] = [[]];
  const pageOrientations: PageOrientation[] = [orientation];
  let currentH = 0;
  // Every new page takes the orientation in force when it is opened.
  const pushPage = (page: any[]) => {
    const index = pages.push(page) - 1;
    pageOrientations[index] = orientation;
    return index;
  };

  const isHeadingBlock = (b: any): boolean =>
    ['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'ReferenceHeading'].includes(b?.type);
  const isListItemBlock = (b: any): boolean => b?.type === 'ListItem';
  const isStandaloneIndexBlock = (b: any): boolean =>
    isStandalonePageBlock(b) && b?.type !== 'PageBreak' && b?.type !== 'TitlePage';
  const isSplittable = (b: any): boolean =>
    ['Paragraph', 'BlockQuote', 'Abstract', 'Table'].includes(b?.type) || isReferenceSemanticBlock(b);
  const hasMeaningfulContent = (page: any[]): boolean =>
    page.some(
      b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()),
    );

  const findNextNonEmptyBlock = (fromIndex: number): any | null => {
    for (let j = fromIndex + 1; j < blocks.length; j++) {
      const candidate = blocks[j];
      if (
        candidate?.type === 'Paragraph' &&
        String(candidate?.text ?? '').trim().length === 0
      ) {
        continue;
      }
      return candidate;
    }
    return null;
  };

  const isReferencesHeading = (block: any, index: number): boolean => {
    if (!block || !isHeadingBlock(block)) return false;
    return isReferenceSemanticBlock(findNextNonEmptyBlock(index));
  };

  const getH = (block: any, originalIdx: number): number => {
    if (block?.type === 'TitlePage' && titlePageFillsPage) return pageHeight;
    if (isStandaloneIndexBlock(block)) return pageHeight;
    if (typeof block?._splitHeight === 'number') return block._splitHeight;
    const measured = measuredHeights[originalIdx];
    return measured && measured > 0 ? measured : estimateBlockHeight(block, geometry, { titlePageFillsPage });
  };

  const trySplit = (
    block: any,
    originalIdx: number,
    availableHeight: number,
  ): [any, any] | null => {
    if (!isSplittable(block)) return null;
    const text = String(block.text ?? '');
    if (!text.trim()) return null;

    if (block.type === 'Table') {
      const lines = text.split('\n');
      const overhead = 80;
      const tableTotalH = getH(block, originalIdx);
      const dataHeight = Math.max(10, tableTotalH - overhead);
      // A line of slack: rows estimated from the average height (the header row is usually taller)
      // must not reach past the bottom margin.
      const spaceForData = availableHeight - overhead - lineH;
      if (spaceForData < 20) return null;

      let sepIdx = -1;
      for (let i = 1; i < lines.length; i += 1) {
        if (lines[i].includes('|') && lines[i].replace(/[|\s:-]/g, '').length === 0) {
          sepIdx = i;
          break;
        }
      }
      if (sepIdx === -1) sepIdx = 1;

      // The header is line 0, the separator and any further header rows declared with headerRows:
      // the continuation repeats all of them, not just the first. A table labelled by its first
      // column (or with no header at all) has no header row: line 0 is data and is not repeated.
      const tableHeader = block.metadata?.presentation?.table?.header;
      const hasHeaderRow = tableHeader !== 'column' && tableHeader !== 'none';
      const headerRows = hasHeaderRow ? Math.max(1, Math.trunc(Number(block.metadata?.presentation?.table?.headerRows)) || 1) : 0;
      const headerLineCount = hasHeaderRow ? sepIdx + 1 + (headerRows - 1) : sepIdx + 1;
      if (headerLineCount >= lines.length) return null;

      // Without a header row, line 0 is the first data row and is counted with the rest.
      const dataRowsCount = Math.max(1, lines.length - headerLineCount + (hasHeaderRow ? 0 : 1));
      // A pipe table needs a row after its separator: without a header row each part keeps at
      // least two rows, so a lone row is moved to the next page with the one before it.
      const minRowsPerPart = hasHeaderRow ? 1 : 2;
      const rowsThatFit = Math.floor((spaceForData / dataHeight) * dataRowsCount);
      if (rowsThatFit >= dataRowsCount) return null;
      const rowsWeCanFit = Math.min(rowsThatFit, dataRowsCount - minRowsPerPart);
      if (rowsWeCanFit < minRowsPerPart) return null;

      const splitAt = hasHeaderRow ? headerLineCount + rowsWeCanFit : headerLineCount + rowsWeCanFit - 1;
      const firstPartLines = lines.slice(0, splitAt);
      // A pipe table needs a separator after its first line: the continuation's first data row
      // takes the place of the header line.
      const secondPartLines = hasHeaderRow
        ? [...lines.slice(0, headerLineCount), ...lines.slice(splitAt)]
        : [lines[splitAt], lines[sepIdx], ...lines.slice(splitAt + 1)];
      const firstH = availableHeight;
      // The rest keeps the rows that did not fit (rounding down leaves part of this page unused).
      const secondH = Math.max(50, overhead + dataHeight * ((dataRowsCount - rowsWeCanFit) / dataRowsCount));

      // Merges and per-cell styles are anchored to row numbers: the second part repeats the header
      // and continues with the remaining rows, so its decorations move with them.
      const [firstMetadata, secondMetadata] = splitTablePresentation(block.metadata, headerRows, rowsWeCanFit);
      const first = {
        ...block,
        text: firstPartLines.join('\n'),
        _globalIdx: originalIdx,
        _splitHeight: firstH,
        metadata: { ...firstMetadata, note: undefined },
      };
      const second = {
        ...block,
        text: secondPartLines.join('\n'),
        _globalIdx: originalIdx,
        _splitHeight: secondH,
        _isContinuation: true,
        metadata: { ...secondMetadata, title: undefined },
      };
      return [first, second];
    }

    const linesAvailable = Math.floor(availableHeight / lineH);
    if (linesAvailable < 2) return null;

    const charLimit = linesAvailable * cpl;
    if (charLimit >= text.length) return null;

    let splitPos = charLimit;
    while (splitPos > 0 && text[splitPos] !== ' ' && text[splitPos] !== '\n') {
      splitPos -= 1;
    }
    // A `[Completar: …]` marker cut in two no longer matches its pattern and both halves show as
    // prose: the cut moves before the marker, or after it when that leaves too little on this page.
    for (const marker of text.matchAll(/\[Completar(?::[^\]]*)?\]/g)) {
      const start = marker.index ?? 0;
      const end = start + marker[0].length;
      if (splitPos <= start || splitPos >= end) continue;
      splitPos = start >= Math.floor(cpl / 2) ? start : end;
      break;
    }
    if (splitPos < Math.floor(cpl / 2)) return null;

    const firstText = text.slice(0, splitPos).trimEnd();
    const secondText = text.slice(splitPos).trimStart();
    if (!firstText || !secondText) return null;

    const firstH = linesAvailable * lineH;
    const secondH = getH(block, originalIdx) - firstH;
    const first = {
      ...block,
      text: firstText,
      _globalIdx: originalIdx,
      _splitHeight: firstH,
      _originalText: text,
    };
    const second = {
      ...block,
      text: secondText,
      _globalIdx: originalIdx,
      _splitHeight: Math.max(secondH, lineH),
      _isContinuation: true,
      _originalText: text,
    };
    return [first, second];
  };

  // A figure a little taller than the space left on the page is shrunk to fit there (keeping its
  // proportions) rather than moved to the next page with the rest of this one left blank.
  const tryFitFigure = (block: any, originalIdx: number, h: number, available: number): any | null => {
    if (block?.type !== 'Figure' || !block.metadata?.src || block.metadata?.float) return null;
    const imageH = figureImageHeights[originalIdx];
    const excess = h - available;
    if (!(imageH > 0) || excess <= 0) return null;
    // One pixel of slack for the rounding of the rendered size.
    const scale = Math.floor(((imageH - excess - 1) / imageH) * 1000) / 1000;
    if (scale < MIN_FIGURE_FIT_SCALE) return null;
    return { ...block, _globalIdx: originalIdx, _splitHeight: h - imageH * (1 - scale), _fitScale: scale };
  };

  const queue: Array<{ block: any; originalIdx: number }> = blocks.map((block, i) => ({
    block,
    originalIdx: i,
  }));
  let qi = 0;

  while (qi < queue.length) {
    const { block, originalIdx } = queue[qi++];

    if (block?.type === 'HeaderImage') continue;

    // A change of orientation is a section break: the stretch starts on a page of its own.
    const blockOrientation = resolveBlockOrientation(blocks[originalIdx] ?? block) ?? documentOrientation;
    if (blockOrientation !== orientation) {
      orientation = blockOrientation;
      geometry = geometryForOrientation(documentGeometry, orientation);
      pageHeight = geometry.contentHeightPx;
      lineH = geometry.lineHeightPx;
      cpl = geometry.charsPerLine;
      const currentPage = pages[pages.length - 1];
      if (hasMeaningfulContent(currentPage)) {
        pushPage([]);
      } else {
        // Nothing but a page break (or nothing) on it yet: the page itself turns.
        pageOrientations[pages.length - 1] = orientation;
      }
      currentH = 0;
    }

    if (block?.type === 'PageBreak') {
      const currentPage = pages[pages.length - 1];
      if (hasMeaningfulContent(currentPage)) {
        pushPage([]);
        currentH = 0;
      }
      pages[pages.length - 1].push(block);
      continue;
    }

    // An Appendix is a semantic section, not a visual heading.  Start its
    // selected position on a fresh canvas page so that the preview matches the
    // page break emitted by the DOCX exporter without moving the block.
    if (block?.type === 'Appendix' && pageBreakBeforeAppendix) {
      const currentPage = pages[pages.length - 1];
      if (hasMeaningfulContent(currentPage)) {
        pushPage([]);
        currentH = 0;
      }
    }

    if (isStandaloneIndexBlock(block)) {
      const currentPage = pages[pages.length - 1];
      const hasMeaningful = currentPage.some(
        b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()),
      );
      if (hasMeaningful) {
        pushPage([]);
        currentH = 0;
      }
      // A table of contents longer than a page continues on the next one, as Word's does: each
      // part shows the share of entries its page holds (a line of slack for entries that wrap).
      const measured = measuredHeights[originalIdx];
      const capacity = pageHeight - lineH;
      const parts = block?.type === 'TableOfContents' && measured > pageHeight && capacity > 0
        ? Math.ceil(measured / capacity)
        : 1;
      for (let part = 0; part < parts; part += 1) {
        pages[pages.length - 1].push(parts === 1 ? block : {
          ...block,
          _globalIdx: originalIdx,
          _isContinuation: part > 0,
          _entrySlice: {
            start: (part * capacity) / measured,
            end: part === parts - 1 ? 1 : ((part + 1) * capacity) / measured,
          },
        });
        pushPage([]);
      }
      currentH = 0;
      continue;
    }

    // A model-selected references heading carries the usual format-specific
    // page break. A bare Reference remains at the position the model chose;
    // the renderer does not synthesize a bibliography section around it.
    if (pageBreakBeforeReferences && isReferencesHeading(block, originalIdx)) {
      const currentPage = pages[pages.length - 1];
      if (hasMeaningfulContent(currentPage)) {
        pushPage([]);
        currentH = 0;
      }
    }

    const h = getH(block, originalIdx);
    const nextItem = queue[qi];
    const nextBlock = nextItem?.block;
    const isHeading = isHeadingBlock(block);
    const isListItem = isListItemBlock(block);
    const needsCompanion =
      (isHeading || isListItem) && Boolean(nextBlock) && (isHeading || isListItemBlock(nextBlock));
    const needed = h + (needsCompanion ? getH(nextBlock, nextItem.originalIdx) : 0);

    if (currentH + needed > pageHeight && pages[pages.length - 1].length > 0) {
      const remaining = pageHeight - currentH;

      if (needsCompanion && nextItem) {
        const companionAvailable = remaining - h;
        if (companionAvailable >= lineH * 2) {
          const companionSplit = trySplit(nextBlock, nextItem.originalIdx, companionAvailable);
          if (companionSplit) {
            const [compFirst, compSecond] = companionSplit;
            pages[pages.length - 1].push(block);
            currentH += h;
            pages[pages.length - 1].push(compFirst);
            pushPage([]);
            currentH = 0;
            queue.splice(qi, 1, { block: compSecond, originalIdx: nextItem.originalIdx });
            continue;
          }
        }
      }

      const fitted = tryFitFigure(block, originalIdx, h, remaining);
      const split = fitted ? null : trySplit(block, originalIdx, remaining);
      if (fitted) {
        pages[pages.length - 1].push(fitted);
        currentH += fitted._splitHeight;
      } else if (split) {
        const [firstPart, secondPart] = split;
        pages[pages.length - 1].push(firstPart);
        pushPage([]);
        currentH = 0;
        queue.splice(qi, 0, { block: secondPart, originalIdx });
      } else {
        // On the next page the block is laid out again: taller than a page, it is split there.
        pushPage([]);
        currentH = 0;
        queue.splice(qi, 0, { block, originalIdx });
      }
    } else if (h > pageHeight && pages[pages.length - 1].length === 0) {
      // Alone on a page and still taller than it: a figure is shrunk to the page, the rest of a
      // long table is split again.
      const fitted = tryFitFigure(block, originalIdx, h, pageHeight);
      const split = fitted ? null : trySplit(block, originalIdx, pageHeight);
      if (fitted) {
        pages[pages.length - 1].push(fitted);
        currentH += fitted._splitHeight;
      } else if (split) {
        const [firstPart, secondPart] = split;
        pages[pages.length - 1].push(firstPart);
        pushPage([]);
        currentH = 0;
        queue.splice(qi, 0, { block: secondPart, originalIdx });
      } else {
        pages[pages.length - 1].push(block);
        currentH += h;
      }
    } else {
      pages[pages.length - 1].push(block);
      currentH += h;
    }
  }

  return pages.map((page, index) => {
    const pageOrientation = pageOrientations[index] ?? documentOrientation;
    return { blocks: page, orientation: pageOrientation, geometry: geometryForOrientation(documentGeometry, pageOrientation) };
  });
}

/** Scale given to each figure shrunk to fit its page, by block index (absent: shown at full size). */
export function collectFigureFitScales(pages: PaginatedPage[]): Record<number, number> {
  const scales: Record<number, number> = {};
  for (const page of pages) {
    for (const block of page.blocks) {
      if (typeof block?._fitScale === 'number' && typeof block._globalIdx === 'number') {
        scales[block._globalIdx] = block._fitScale;
      }
    }
  }
  return scales;
}

/** Blocks for the Word export, each shrunk figure carrying its canvas scale as `metadata.fitScale`. */
export function withFigureFitScales(blocks: any[], scales: Record<number, number>): any[] {
  return blocks.map((block, index) => {
    if (block?.type !== 'Figure') return block;
    const scale = scales[index];
    const { fitScale: _previous, ...metadata } = block.metadata ?? {};
    return { ...block, metadata: typeof scale === 'number' ? { ...metadata, fitScale: scale } : metadata };
  });
}

export function getDocTitle(blocks: any[]): string {
  if (!blocks || blocks.length === 0) return 'Sin documento';
  const titlePage = blocks.find(b => b.type === 'TitlePage');
  if (titlePage?.metadata?.title?.trim()) return titlePage.metadata.title.trim();
  const heading = blocks.find(b => b.type === 'Title' || b.type === 'Heading1');
  if (heading?.text?.trim()) return heading.text.trim();
  return 'Documento sin título';
}

export function renderTitlePageValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map(item => renderTitlePageValue(item))
      .filter(Boolean)
      .join('\n')
      .trim();
  }

  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const named = [record.name, record.fullName, record.full_name, record.displayName]
      .map(candidate => (typeof candidate === 'string' ? candidate.trim() : ''))
      .find(Boolean);
    if (named) return named;

    const family = typeof record.family === 'string' ? record.family.trim() : '';
    const given = typeof record.given === 'string' ? record.given.trim() : '';
    return [given, family].filter(Boolean).join(' ').trim();
  }

  return typeof value === 'string'
    ? value.replace(/\*\*/g, '').replace(/\*/g, '').trim()
    : '';
}

export function smartSessionTitle(thread: { role: string; content: string }[]): string {
  const userMsgs = thread.filter(
    m =>
      m.role === 'user' &&
      m.content &&
      m.content !== '__thinking__' &&
      m.content !== '__searching__' &&
      m.content !== '__verifying__' &&
      m.content !== '__checkpoint__',
  );
  if (userMsgs.length === 0) return 'Nueva sesión';

  let text = userMsgs[0].content.trim().replace(/[.!?\s]+$/, '');
  if (text.length < 22 && userMsgs[1]) {
    const extra = userMsgs[1].content.trim().replace(/[.!?\s]+$/, '');
    text = `${text} • ${extra}`;
  }
  if (text.length > 54) {
    const cut = text.lastIndexOf(' ', 54);
    text = (cut > 15 ? text.slice(0, cut) : text.slice(0, 54)) + '•';
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function cloneBlocks<T>(blocks: T): T {
  if (typeof structuredClone === 'function') return structuredClone(blocks);
  return JSON.parse(JSON.stringify(blocks)) as T;
}

export function areBlocksEqual(
  left: any[] | null | undefined,
  right: any[] | null | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return !left && !right;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

export function findRelatedComments(
  solvedComment: { id: string; blockIndices: number[]; status: string },
  allComments: { id: string; blockIndices: number[]; status: string }[],
): { id: string; blockIndices: number[]; status: string }[] {
  const solvedIndices = new Set(solvedComment.blockIndices);
  const minSolved = Math.min(...solvedComment.blockIndices);
  const maxSolved = Math.max(...solvedComment.blockIndices);
  const NEARBY_RANGE = 3;

  return allComments.filter(comment => {
    if (comment.id === solvedComment.id || comment.status !== 'pending') return false;
    const hasDirect = comment.blockIndices.some(index => solvedIndices.has(index));
    if (hasDirect) return true;
    const minComment = Math.min(...comment.blockIndices);
    const maxComment = Math.max(...comment.blockIndices);
    return maxComment >= minSolved - NEARBY_RANGE && minComment <= maxSolved + NEARBY_RANGE;
  });
}

export function embedCommentIdsInBlocks(blocks: any[], comments: Comment[]): any[] {
  return blocks.map((block, idx) => {
    const ids = comments.filter(comment => comment.blockIndices.includes(idx)).map(comment => comment.id);
    return ids.length > 0 ? { ...block, commentIds: ids } : block;
  });
}

export function syncCommentIndicesFromBlocks(comments: Comment[], blocks: any[]): Comment[] {
  if (!blocks || blocks.length === 0) return comments;
  const map = new Map<string, number>();
  blocks.forEach((block, idx) => {
    if (Array.isArray(block.commentIds)) {
      block.commentIds.forEach((id: string) => map.set(id, idx));
    }
  });
  return comments.map(comment => {
    const idx = map.get(comment.id);
    return idx !== undefined ? { ...comment, blockIndices: [idx] } : comment;
  });
}

export function remapCommentBlockIndices(comments: Comment[], blocks: any[]): Comment[] {
  if (!blocks || blocks.length === 0) return comments;
  if (blocks.some(block => Array.isArray(block.commentIds))) {
    return syncCommentIndicesFromBlocks(comments, blocks);
  }

  return comments.map(comment => {
    if (!comment.selection) return comment;
    const needle = comment.selection.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
    for (let i = 0; i < blocks.length; i += 1) {
      const blockText = String(blocks[i]?.text ?? '').replace(/\s+/g, ' ').toLowerCase();
      if (blockText.includes(needle)) {
        return { ...comment, blockIndices: [i] };
      }
    }

    if (needle.length >= 20) {
      const shortNeedle = needle.slice(0, 40);
      for (let i = 0; i < blocks.length; i += 1) {
        const blockText = String(blocks[i]?.text ?? '').replace(/\s+/g, ' ').toLowerCase();
        if (blockText.includes(shortNeedle)) {
          return { ...comment, blockIndices: [i] };
        }
      }
    }
    return comment;
  });
}

export function createCanvasRevision(
  blocks: any[],
  comments: Comment[],
  source: CanvasRevision['source'],
  summary: string,
): CanvasRevision {
  return {
    blocks: cloneBlocks(blocks),
    comments: JSON.parse(JSON.stringify(comments)),
    source,
    summary,
    createdAt: Date.now(),
  };
}

export function extractTextFromBlocks(blocks: any[]): string {
  return blocks
    .map((block: any) => {
      if (!block.text) return '';
      switch (block.type) {
        case 'ListItem':
          return `- ${block.text}`;
        case 'PageBreak':
        case 'HeaderImage':
        case 'Figure':
        case 'TitlePage':
        case 'Table':
        case 'chart-request':
          return '';
        default:
          return block.text;
      }
    })
    .filter(Boolean)
    .join('\n\n');
}

/** Entries a part of a table of contents split across pages shows (all of them when it is whole). */
export function sliceTocEntries<T>(block: any, entries: T[]): T[] {
  const slice = block?._entrySlice;
  if (!slice) return entries;
  const at = (fraction: number) => Math.min(entries.length, Math.max(0, Math.floor(entries.length * fraction)));
  return entries.slice(at(slice.start), slice.end >= 1 ? entries.length : at(slice.end));
}
