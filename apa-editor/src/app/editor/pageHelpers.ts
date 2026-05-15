export type GeminiRestModelId =
  | 'gemini-3-flash-preview'
  | 'gemini-2.5-flash-lite'
  | 'gemini-2.5-pro'
  | 'gemini-3-pro-preview'
  | 'gemini-3.1-pro-preview'
  | 'gemini-3.1-flash-lite-preview'
  | 'gemini-2.5-flash'
  | 'gemma-4-31b-it';

export type WebSearchModelId =
  | 'gemini-3-flash-preview'
  | 'gemini-2.5-flash-lite'
  | 'gemini-3.1-flash-lite-preview'
  | 'gemini-2.5-flash'
  | 'gemini-3.1-pro-preview';

export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type CodexTextVerbosity = 'low' | 'medium' | 'high';
export type CodexNativeWebSearchMode = 'cached' | 'live';
export type CodexNativeWebSearchContextSize = 'low' | 'medium' | 'high';
export const CODEX_MODEL_OPTIONS = [
  'gpt-5.5',
  'gpt-5.5-pro',
  'gpt-5.4',
  'gpt-5.4-mini',
  'gpt-5.3-codex',
  'gpt-5.3-codex-spark',
  'gpt-5.3',
  'gpt-5.2-codex',
  'gpt-5.2',
  'o3',
] as const;
export type ZaiWebSearchBackend = 'gemini' | 'zai';

export const ZAI_MODEL_OPTIONS = [
  'glm-5.1',
  'glm-5',
  'glm-5-turbo',
  'glm-4.7',
  'glm-4.7-flash',
  'glm-4.7-flashx',
] as const;

export type ZaiModelId = typeof ZAI_MODEL_OPTIONS[number];

export const DEEPSEEK_MODEL_OPTIONS = [
  'deepseek-v4-flash',
  'deepseek-v4-pro',
  'deepseek-chat',
  'deepseek-reasoner',
] as const;

export type DeepSeekModelId = typeof DEEPSEEK_MODEL_OPTIONS[number];

export const GEMINI_REST_MODEL_OPTIONS: GeminiRestModelId[] = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite-preview',
  'gemma-4-31b-it',
];

export const GEMINI_CLI_MODEL_OPTIONS: GeminiRestModelId[] =
  GEMINI_REST_MODEL_OPTIONS.filter(model => model !== 'gemma-4-31b-it');

export const DEFAULT_GEMINI_CLI_FALLBACK_MODELS: GeminiRestModelId[] = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite-preview',
];

export const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-3-flash-preview',
  'gemini-3-pro-preview',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-lite-preview',
  'gemma-4-31b-it',
];

export const WEB_SEARCH_MODEL_OPTIONS: WebSearchModelId[] = [
  'gemini-3-flash-preview',
  'gemini-3.1-pro-preview',
  'gemini-2.5-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-2.5-flash',
];

export const DEFAULT_WEB_SEARCH_PRIMARY_MODEL: WebSearchModelId = 'gemini-2.5-flash';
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

export type DisplayStepState = 'running' | 'pending' | 'completed' | 'failed';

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

export const PAGE_CONTENT_HEIGHT = 864;
export const PAGE_CONTENT_WIDTH = 624;

export function inferMemoryCategory(key: string, value: string): string {
  const k = key.toLowerCase();
  const v = value.toLowerCase();
  if (/institución|universidad|facultad|carrera|curso|docente|instructor|sede/.test(k + v)) {
    return 'project_fact';
  }
  if (/cita|referencia|apa|bibliograf|formato/.test(k + v)) return 'reference_style';
  if (/no |evita|siempre|nunca|prefiero|prefer/.test(k + v)) return 'feedback';
  return 'preference';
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

function splitPipeCells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return [];
  const normalized = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return normalized
    .split('|')
    .map(cell => cell.trim())
    .filter(Boolean);
}

function isMarkdownSeparatorCell(cell: string): boolean {
  const trimmed = cell.trim();
  if (!trimmed) return false;
  const withoutColons = trimmed.replace(/:/g, '');
  return withoutColons.length >= 3 && [...withoutColons].every(ch => ch === '-');
}

export function parsePipeTableRows(text: string): string[][] | null {
  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && line.includes('|'));

  if (lines.length >= 2) {
    const header = splitPipeCells(lines[0]);
    const separatorIndex = lines.findIndex((line, index) => {
      if (index === 0) return false;
      const cells = splitPipeCells(line);
      if (cells.length === 0) return false;
      return cells.every(isMarkdownSeparatorCell);
    });

    if (header.length >= 2 && separatorIndex > 0) {
      const rows = lines
        .slice(separatorIndex + 1)
        .map(splitPipeCells)
        .filter(row => row.length >= header.length)
        .map(row => row.slice(0, header.length));

      if (rows.length > 0) {
        return [header, ...rows];
      }
    }
  }

  const compactTokens = text
    .split('|')
    .map(token => token.trim())
    .filter(Boolean);
  const firstSeparatorIndex = compactTokens.findIndex(isMarkdownSeparatorCell);
  if (firstSeparatorIndex <= 1) return null;

  const header = compactTokens.slice(0, firstSeparatorIndex);
  let cursor = firstSeparatorIndex;
  while (cursor < compactTokens.length && isMarkdownSeparatorCell(compactTokens[cursor])) {
    cursor += 1;
  }

  const dataTokens = compactTokens.slice(cursor);
  if (header.length < 2 || dataTokens.length < header.length) return null;

  const rows: string[][] = [header];
  for (let i = 0; i + header.length <= dataTokens.length; i += header.length) {
    rows.push(dataTokens.slice(i, i + header.length));
  }

  return rows.length > 1 ? rows : null;
}

export function isWebSearchCompatibleModel(model: GeminiRestModelId): model is WebSearchModelId {
  return (
    model === 'gemini-3-flash-preview' ||
    model === 'gemini-2.5-flash-lite' ||
    model === 'gemini-3.1-flash-lite-preview' ||
    model === 'gemini-2.5-flash' ||
    model === 'gemini-3.1-pro-preview'
  );
}

export function getDisplayStepState(
  step: ReasoningStep,
  msgFinished: boolean,
): DisplayStepState {
  if (msgFinished) return step.outcome === 'failed' ? 'failed' : 'completed';
  if (step.outcome === 'failed' || step.status === 'failed') return 'failed';
  if (step.status === 'completed') return 'completed';
  if (step.status === 'running') return 'running';
  return 'pending';
}

export function getProcessSummary(
  steps: ReasoningStep[],
  msgFinished: boolean,
  taskPlan?: TaskPlan,
) {
  const counts = { running: 0, pending: 0, completed: 0, failed: 0 };
  for (const step of steps) {
    counts[getDisplayStepState(step, msgFinished)] += 1;
  }

  const activeStep = !msgFinished
    ? steps.find(step => getDisplayStepState(step, false) === 'running')
    : undefined;
  const queuedCount = counts.pending;
  const totalCount = steps.length;
  const completedCount = counts.completed + counts.failed;
  const planCount = taskPlan?.steps?.length ?? 0;

  const headerLabel = activeStep
    ? activeStep.label
    : queuedCount > 0
      ? `Preparando ${queuedCount} paso${queuedCount !== 1 ? 's' : ''}`
      : totalCount > 0
        ? `${completedCount} de ${totalCount} pasos completados`
        : planCount > 0
          ? `Plan previsto: ${planCount} paso${planCount !== 1 ? 's' : ''}`
          : 'Ver proceso';

  return {
    counts,
    activeStep,
    headerLabel,
    totalCount,
    completedCount,
  };
}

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

export function estimateBlockHeight(block: any): number {
  const lineH = 32;
  const cpl = 78;
  switch (block.type) {
    case 'PageBreak':
    case 'TableOfContents':
    case 'TableOfFigures':
    case 'TitlePage':
      return PAGE_CONTENT_HEIGHT;
    case 'Title':
    case 'Heading1':
    case 'Heading2':
      return lineH;
    case 'Abstract':
    case 'Heading4':
    case 'Heading5': {
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / cpl));
      return lines * lineH;
    }
    case 'ListItem': {
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / (cpl - 4)));
      return lines * lineH;
    }
    case 'Reference': {
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / cpl));
      return Math.min(lines, 6) * lineH;
    }
    case 'Table': {
      const tableLineH = 19;
      const rows = parsePipeTableRows(String(block.text ?? '')) || [['', '']];
      return rows.length * tableLineH + 2 * lineH + 16;
    }
    default: {
      const lines = Math.max(1, Math.ceil((block.text?.length || 0) / cpl));
      return lines * lineH;
    }
  }
}

export function paginateBlocksWithHeights(
  blocks: any[],
  measuredHeights: number[],
): any[][] {
  const lineH = 32;
  const cpl = 76;
  const pages: any[][] = [[]];
  let currentH = 0;
  let referencesSectionStarted = false;

  const isHeadingBlock = (b: any): boolean =>
    ['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'].includes(b?.type);
  const isListItemBlock = (b: any): boolean => b?.type === 'ListItem';
  const isSplittable = (b: any): boolean =>
    ['Paragraph', 'BlockQuote', 'Abstract', 'Reference', 'Table'].includes(b?.type);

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
    return findNextNonEmptyBlock(index)?.type === 'Reference';
  };

  const getH = (block: any, originalIdx: number): number => {
    if (block?.type === 'TitlePage') return PAGE_CONTENT_HEIGHT;
    if (typeof block?._splitHeight === 'number') return block._splitHeight;
    const measured = measuredHeights[originalIdx];
    return measured && measured > 0 ? measured : estimateBlockHeight(block);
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
      const spaceForData = availableHeight - overhead;
      if (spaceForData < 20) return null;

      let sepIdx = -1;
      for (let i = 1; i < lines.length; i += 1) {
        if (lines[i].includes('|') && lines[i].replace(/[|\s:-]/g, '').length === 0) {
          sepIdx = i;
          break;
        }
      }
      if (sepIdx === -1) sepIdx = 1;

      const dataRowsCount = Math.max(1, lines.length - (sepIdx + 1));
      const rowsWeCanFit = Math.floor((spaceForData / dataHeight) * dataRowsCount);
      if (rowsWeCanFit < 1 || rowsWeCanFit >= dataRowsCount) return null;

      const splitAt = sepIdx + 1 + rowsWeCanFit;
      const firstPartLines = lines.slice(0, splitAt);
      const secondPartLines = [...lines.slice(0, sepIdx + 1), ...lines.slice(splitAt)];
      const firstH = availableHeight;
      const secondH = Math.max(50, tableTotalH - spaceForData + overhead * 0.5);

      const first = {
        ...block,
        text: firstPartLines.join('\n'),
        _globalIdx: originalIdx,
        _splitHeight: firstH,
        metadata: { ...block.metadata, note: undefined },
      };
      const second = {
        ...block,
        text: secondPartLines.join('\n'),
        _globalIdx: originalIdx,
        _splitHeight: secondH,
        _isContinuation: true,
        metadata: { ...block.metadata, title: undefined },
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

  const queue: Array<{ block: any; originalIdx: number }> = blocks.map((block, i) => ({
    block,
    originalIdx: i,
  }));
  let qi = 0;

  while (qi < queue.length) {
    const { block, originalIdx } = queue[qi++];

    if (block?.type === 'HeaderImage') continue;

    if (block?.type === 'PageBreak') {
      const currentPage = pages[pages.length - 1];
      const hasMeaningful = currentPage.some(
        b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()),
      );
      if (hasMeaningful) {
        pages.push([]);
        currentH = 0;
      }
      pages[pages.length - 1].push(block);
      continue;
    }

    if (block?.type === 'TableOfContents') {
      const currentPage = pages[pages.length - 1];
      const hasMeaningful = currentPage.some(
        b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()),
      );
      if (hasMeaningful) {
        pages.push([]);
        currentH = 0;
      }
      pages[pages.length - 1].push(block);
      pages.push([]);
      currentH = 0;
      continue;
    }

    const startsRef =
      !referencesSectionStarted &&
      (isReferencesHeading(block, originalIdx) || block?.type === 'Reference');
    if (startsRef) {
      referencesSectionStarted = true;
      const currentPage = pages[pages.length - 1];
      const hasMeaningful = currentPage.some(
        b => b.type !== 'PageBreak' && !(b.type === 'Paragraph' && !b.text?.trim()),
      );
      if (hasMeaningful) {
        pages.push([]);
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

    if (currentH + needed > PAGE_CONTENT_HEIGHT && pages[pages.length - 1].length > 0) {
      const remaining = PAGE_CONTENT_HEIGHT - currentH;

      if (needsCompanion && nextItem) {
        const companionAvailable = remaining - h;
        if (companionAvailable >= lineH * 2) {
          const companionSplit = trySplit(nextBlock, nextItem.originalIdx, companionAvailable);
          if (companionSplit) {
            const [compFirst, compSecond] = companionSplit;
            pages[pages.length - 1].push(block);
            currentH += h;
            pages[pages.length - 1].push(compFirst);
            pages.push([]);
            currentH = 0;
            queue.splice(qi, 1, { block: compSecond, originalIdx: nextItem.originalIdx });
            continue;
          }
        }
      }

      const split = trySplit(block, originalIdx, remaining);
      if (split) {
        const [firstPart, secondPart] = split;
        pages[pages.length - 1].push(firstPart);
        pages.push([]);
        currentH = 0;
        queue.splice(qi, 0, { block: secondPart, originalIdx });
      } else {
        pages.push([]);
        currentH = 0;
        pages[pages.length - 1].push(block);
        currentH += h;
      }
    } else {
      pages[pages.length - 1].push(block);
      currentH += h;
    }
  }

  return pages;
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
