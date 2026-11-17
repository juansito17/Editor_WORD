"use client";

// generateId() requires a secure context (HTTPS/localhost).
// This fallback works on plain HTTP (e.g. local network access via IP).
function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import 'katex/dist/katex.min.css';
import { FileText, CheckCircle, FolderPlus, Loader2, Upload, MessageSquare, X, Settings, SquarePen, Menu } from 'lucide-react';
import { type ChatInputAreaHandle } from './editor/ChatInputArea';
import { CanvasChangeBanner, CanvasHistoryPreviewBanner, CanvasProcessingOverlay, CanvasToolbar, CanvasZoomControls } from './editor/CanvasControls';
import { useCanvasZoom } from './editor/useCanvasZoom';
import { DocumentPages } from './editor/DocumentPages';
import { RestoreCheckpointDialog } from './editor/RestoreCheckpointDialog';
import { SettingsModal } from './editor/SettingsModal';
import { AssistantSidebar } from './editor/AssistantSidebar';
import { MediaPanel } from './editor/MediaPanel';
import { readOfficialConfig, readSearchConfig, uploadMediaFile } from '@/lib/media/clientConfig';
import { normalizeSearchEngine, type SearchEngine } from '@/lib/media/searchEngine';
import type { MediaAttachment } from '@/lib/media/types';
import { isSidebarMenuClick, resolveSessionLastMessageAt, SessionJobBadge, type SidebarFolder } from './editor/EditorSidebarHistory';
import { SidebarHistoryTree } from './editor/EditorSidebarFolders';
import { SidebarNavButton } from './editor/SidebarNavButton';
import { SidebarReviewCard } from './editor/SidebarReviewCard';
import { DocumentAnalysisPanel, type AnalysisStatus, type FindingState } from './editor/DocumentAnalysisPanel';
import type { AnalysisFinding, DocumentAnalysis, SavedDocumentAnalysis } from '@/lib/documentAnalysis';
import { selectedProviderModel } from '@/lib/llm/modelSelection';
import { clearAnalysisHighlight, highlightExcerptInBlocks } from './editor/textHighlight';
import { renderDocumentBlock } from './editor/renderDocumentBlock';
import { checkpointContext, createSessionBaseline, diffSession, isEmptyDelta, SESSION_COLLECTIONS, type SessionBaseline } from './editor/sessionDelta';
import { getReferenceCanvasWarnings } from '@/lib/referenceReview';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';
import { countWords } from '@/lib/textSegmentation';
import { notifyCreditsExhausted } from './AccountPrompt';
import { normalizeMemoryCategory } from '@/lib/userMemory';
import {
  CITATION_STYLE_STORAGE_KEY,
  APA_PAPER_TYPE_STORAGE_KEY,
  DEFAULT_APA_PAPER_TYPE,
  getCitationStyleProfile,
  normalizeApaPaperType,
  type ApaPaperType,
  type CitationStyle,
} from '@/lib/citationStyle';
import {
  DEFAULT_DOCUMENT_FORMAT,
  DOCUMENT_FORMAT_STORAGE_KEY,
  getCitationStyleForFormat,
  getDocumentFormatProfile,
  isSrsFormat,
  normalizeDocumentFormat,
  type DocumentFormat,
} from '@/lib/documentFormat';
import { normalizeApaLayoutBlocks, validateFormatting, type FormatIssue } from '@/lib/formatValidation';
import { describeDocxExportFailure } from '@/lib/docxExportError';
import { buildSrsSkeleton, extractSrsPlaceholders } from '@/lib/srsTemplate';
import {
  DEFAULT_GITHUB_COPILOT_MODEL,
  DEFAULT_GITHUB_COPILOT_REASONING_EFFORT,
  GITHUB_COPILOT_MODEL_OPTIONS,
  normalizeGitHubCopilotReasoningEffort,
  supportsGitHubCopilotReasoningEffort,
  type GitHubCopilotModelId,
  type GitHubCopilotReasoningEffort,
} from '@/lib/githubCopilotModels';
import { DEFAULT_CLAUDE_CODE_MODEL, normalizeClaudeCodeModel, type ClaudeCodeModelId } from '@/lib/claudeCodeModels';
import { DEFAULT_PROVIDER_ID, isCommercialEdition, isProviderAvailable } from '@/lib/edition';
import { BRAND } from '@/lib/brand';
import { GuestSignInButton } from './editor/GuestSignInButton';
import { useSampleDocument } from './editor/sampleDocuments';
import { CONTINUE_PROMPT, repairVisibleText, toHistoryEntry, type ChatMessage, type ReasoningStep } from './editor/chatSidebarShared';
import {
  DEFAULT_GEMINI_CLI_FALLBACK_MODELS,
  DEFAULT_GEMINI_REST_FALLBACK_MODELS,
  DEFAULT_WEB_SEARCH_PRIMARY_MODEL,
  GEMINI_CLI_MODEL_OPTIONS,
  WEB_SEARCH_MODEL_OPTIONS,
  isWebSearchCompatibleModel,
  normalizeDeepSeekModelId,
  normalizeGeminiRestFallbackModels,
  normalizeZaiModelId,
  DEFAULT_CODEX_MODEL_ID,
  areBlockListsEqual,
  diffBlocks,
  recordDocumentChanges,
  resolveDocumentChanges,
  withFigureFitScales,
  type DocumentChanges,
  type DeepSeekModelId,
  type GeminiRestModelId,
  type WebSearchModelId,
  type ZaiModelId,
} from './editor/pageHelpers';

/** The commercial edition shows its brand (src/lib/brand.ts). */
const APP_NAME = isCommercialEdition() ? BRAND.name : 'APA Editor';

type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
type CodexTextVerbosity = 'low' | 'medium' | 'high';
type CodexNativeWebSearchMode = 'cached' | 'live';
type CodexNativeWebSearchContextSize = 'low' | 'medium' | 'high';
type ZaiWebSearchBackend = 'gemini' | 'zai';
const DEFAULT_CODEX_REASONING_EFFORT: CodexReasoningEffort = 'medium';
const DEFAULT_CODEX_TEXT_VERBOSITY: CodexTextVerbosity = 'medium';
const DEFAULT_ZAI_WEB_SEARCH_BACKEND: ZaiWebSearchBackend = 'zai';

interface Comment {
  id: string;
  text: string;
  blockIndices: number[];
  selection: string;
  status: 'pending' | 'completed';
  author?: string;
  date?: string;
}


function normalizeChatSession(session: ChatSession): ChatSession {
  return {
    ...session,
    documentFormat: normalizeDocumentFormat(session.documentFormat, session.citationStyle),
    citationStyle: getCitationStyleForFormat(session.documentFormat, session.citationStyle),
    apaPaperType: normalizeApaPaperType(session.apaPaperType),
    checkpoints: session.checkpoints?.map(checkpoint => ({
      ...checkpoint,
      documentFormat: normalizeDocumentFormat(
        checkpoint.documentFormat ?? session.documentFormat,
        checkpoint.citationStyle ?? session.citationStyle,
      ),
      citationStyle: getCitationStyleForFormat(
        checkpoint.documentFormat ?? session.documentFormat,
        checkpoint.citationStyle ?? session.citationStyle,
      ),
      apaPaperType: normalizeApaPaperType(checkpoint.apaPaperType ?? session.apaPaperType),
    })),
    title: repairVisibleText(session.title),
    docTitle: repairVisibleText(session.docTitle) || session.docTitle || 'Sin documento',
  };
}

interface Checkpoint {
  id: string;
  label: string;
  createdAt: number;
  blocks: any[];
  comments: Comment[];
  chatThread: ChatMessage[];
  canvasHistory: CanvasRevision[];
  canvasHistoryIndex: number;
  citationStyle?: CitationStyle;
  documentFormat?: DocumentFormat;
  apaPaperType?: ApaPaperType;
}

interface ChatSession {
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
  citationStyle?: CitationStyle;
  documentFormat?: DocumentFormat;
  apaPaperType?: ApaPaperType;
  rawContent?: string;
  favorite?: boolean;
  /** Sidebar folder of the chat; null or unknown ids mean it is not in a folder. */
  folderId?: string | null;
  isRenamed?: boolean;
  claudeCodeSessionId?: string;
  codexSessionId?: string;
  totalCost?: number;
  /** Último análisis inteligente del documento y el estado de sus hallazgos. */
  documentAnalysis?: SavedDocumentAnalysis;
}

interface CanvasRevision {
  blocks: any[];
  comments: Comment[];
  source: 'import' | 'auto-structure' | 'chat';
  summary: string;
  createdAt: number;
}

// • Paginación estilo Word •
// Hoja carta a 96 dpi: 816•1056px; márgenes 1in (96px) en todos los lados
// área de contenido: 624•864px
function getDocTitle(blocks: any[]): string {
  if (!blocks || blocks.length === 0) return 'Sin documento';
  const tp = blocks.find(b => b.type === 'TitlePage');
  if (tp?.metadata?.title?.trim()) return tp.metadata.title.trim();
  const h = blocks.find(b => b.type === 'Title' || b.type === 'Heading1');
  if (h?.text?.trim()) return h.text.trim();
  return 'Documento sin título';
}

function smartSessionTitle(thread: { role: string; content: string }[]): string {
  const userMsgs = thread.filter(m => m.role === 'user' && m.content && m.content !== '__thinking__' && m.content !== '__searching__' && m.content !== '__verifying__' && m.content !== '__checkpoint__');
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

function parseCodexAllowedDomainsInput(value: string): string[] | undefined {
  const domains = value
    .split(/[\n,]/)
    .map(item => item.trim())
    .filter(Boolean);
  return domains.length > 0 ? Array.from(new Set(domains)) : undefined;
}

function cloneBlocks<T>(blocks: T): T {
  if (typeof structuredClone === 'function') return structuredClone(blocks);
  return JSON.parse(JSON.stringify(blocks)) as T;
}

const areBlocksEqual = areBlockListsEqual;

function summarizeTimelineThought(value: string): string {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (compact.length <= 140) return compact;
  return `${compact.slice(0, 139).trimEnd()}...`;
}

function findRelatedComments(solvedComment: { id: string; blockIndices: number[]; status: string }, allComments: { id: string; blockIndices: number[]; status: string }[]): { id: string; blockIndices: number[]; status: string }[] {
  const solvedIndices = new Set(solvedComment.blockIndices);
  const minSolved = Math.min(...solvedComment.blockIndices);
  const maxSolved = Math.max(...solvedComment.blockIndices);
  const NEARBY_RANGE = 3;
  return allComments.filter(c => {
    if (c.id === solvedComment.id || c.status !== 'pending') return false;
    const hasDirect = c.blockIndices.some(i => solvedIndices.has(i));
    if (hasDirect) return true;
    const minC = Math.min(...c.blockIndices);
    const maxC = Math.max(...c.blockIndices);
    return maxC >= minSolved - NEARBY_RANGE && minC <= maxSolved + NEARBY_RANGE;
  });
}

// Embebe los IDs de comentarios directamente en cada bloque al importar
function embedCommentIdsInBlocks(blocks: any[], comments: Comment[]): any[] {
  return blocks.map((block, idx) => {
    const ids = comments.filter(c => c.blockIndices.includes(idx)).map(c => c.id);
    if (ids.length > 0) return { ...block, commentIds: ids };
    return block;
  });
}

// Sincroniza comment.blockIndices leyendo block.commentIds (O(n), sin búsqueda de texto)
function syncCommentIndicesFromBlocks(comments: Comment[], blocks: any[]): Comment[] {
  if (!blocks || blocks.length === 0) return comments;
  const map = new Map<string, number>();
  blocks.forEach((block, idx) => {
    if (Array.isArray(block.commentIds)) {
      block.commentIds.forEach((id: string) => map.set(id, idx));
    }
  });
  return comments.map(c => {
    const idx = map.get(c.id);
    return idx !== undefined ? { ...c, blockIndices: [idx] } : c;
  });
}

// Fallback por texto: solo se usa si los bloques no tienen commentIds embebidos
function remapCommentBlockIndices(comments: Comment[], blocks: any[]): Comment[] {
  if (!blocks || blocks.length === 0) return comments;
  // Si los bloques tienen commentIds, usar sincronización directa
  if (blocks.some(b => Array.isArray(b.commentIds))) {
    return syncCommentIndicesFromBlocks(comments, blocks);
  }
  return comments.map(comment => {
    if (!comment.selection) return comment;
    const needle = comment.selection.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
    for (let i = 0; i < blocks.length; i++) {
      const blockText = String(blocks[i]?.text ?? '').replace(/\s+/g, ' ').toLowerCase();
      if (blockText.includes(needle)) {
        return { ...comment, blockIndices: [i] };
      }
    }
    if (needle.length >= 20) {
      const shortNeedle = needle.slice(0, 40);
      for (let i = 0; i < blocks.length; i++) {
        const blockText = String(blocks[i]?.text ?? '').replace(/\s+/g, ' ').toLowerCase();
        if (blockText.includes(shortNeedle)) {
          return { ...comment, blockIndices: [i] };
        }
      }
    }
    return comment;
  });
}

function createCanvasRevision(blocks: any[], comments: Comment[], source: CanvasRevision['source'], summary: string): CanvasRevision {
  return {
    blocks: cloneBlocks(blocks),
    comments: JSON.parse(JSON.stringify(comments)),
    source,
    summary,
    createdAt: Date.now(),
  };
}
// • ChatInputArea: componente aislado para evitar re-renders al escribir •
// •

function extractTextFromBlocks(blocks: any[]): string {
  return blocks
    .map((b: any) => {
      if (!b.text) return '';
      switch (b.type) {
        case 'ListItem': return `- ${b.text}`;
        case 'PageBreak':
        case 'HeaderImage':
        case 'Figure':
        case 'TitlePage':
        case 'Table':
        case 'chart-request': return '';
        default: return b.text;
      }
    })
    .filter(Boolean)
    .join('\n\n');
}


const MAX_RATE_LIMIT_RETRIES = 2;

type SessionJobStatus = 'running' | 'done' | 'error';
// Chats that finished in the background and have not been opened since.
const UNSEEN_JOB_STATUS_STORAGE_KEY = 'apa-unseen-chat-jobs';
const PENDING_ASSISTANT_CONTENTS = new Set(['__thinking__', '__searching__', '__verifying__']);
const MAX_JOB_RECONNECTS = 5;

/** What the client needs to replay a chat turn that is running on the server. */
interface ChatJobReplayContext {
  sessionId: string;
  userMsg: string;
  baseMsg: string;
  message: string;
  chatMode: 'plan' | 'edit';
  solvingCommentId?: string;
}

interface ServerChatJob {
  id: string;
  sessionId: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  context?: ChatJobReplayContext;
}

function isPendingAssistantMessage(message: ChatMessage | undefined): boolean {
  return message?.role === 'assistant' && (!message.content || PENDING_ASSISTANT_CONTENTS.has(message.content));
}

function pruneCheckpointsForThread(checkpoints: Checkpoint[], thread: ChatMessage[]): Checkpoint[] {
  const referencedIds = new Set(thread.flatMap(m => m.checkpoint?.id ? [m.checkpoint.id] : []));
  return checkpoints.filter(cp => referencedIds.has(cp.id));
}

/** The session as it is saved: derived title, trimmed canvas history and only referenced checkpoints. */
function toPersistedSession(session: ChatSession): ChatSession {
  const thread = session.chatThread ?? [];
  const history = session.canvasHistory ?? [];
  const keptHistory = history.slice(-20);
  const droppedRevisions = history.length - keptHistory.length;
  return {
    ...session,
    title: session.isRenamed ? session.title : smartSessionTitle(thread),
    docTitle: getDocTitle(session.blocks ?? []),
    canvasHistory: keptHistory,
    canvasHistoryIndex: keptHistory.length === 0
      ? -1
      : Math.min(Math.max((session.canvasHistoryIndex ?? keptHistory.length - 1) - droppedRevisions, 0), keptHistory.length - 1),
    checkpoints: pruneCheckpointsForThread(session.checkpoints ?? [], thread),
    messageCount: thread.length,
    totalCost: Math.max(session.totalCost ?? 0, thread.reduce((sum, msg) => sum + (msg.costInfo?.totalCost ?? 0), 0)),
  };
}

function upsertSessionEntry(sessions: ChatSession[], session: ChatSession): ChatSession[] {
  const existing = sessions.find(s => s.id === session.id);
  if (!existing) return [session, ...sessions];
  const merged: ChatSession = {
    ...session,
    favorite: existing.favorite,
    folderId: existing.folderId,
    title: existing.isRenamed ? existing.title : session.title,
    isRenamed: existing.isRenamed || session.isRenamed,
    totalCost: Math.max(existing.totalCost ?? 0, session.totalCost ?? 0),
  };
  return sessions.map(s => s.id === session.id ? merged : s);
}

/** Pushes a chat revision onto a session that is not on screen (same rules as the visible canvas). */
function pushRevisionToSession(session: ChatSession, blocks: any[], summary: string, comments: Comment[]): ChatSession {
  const style = getCitationStyleForFormat(session.documentFormat, session.citationStyle);
  const normalizedBlocks = style === 'apa7' ? normalizeApaLayoutBlocks(blocks, style) : blocks;
  const revisions = session.canvasHistory ?? [];
  const index = session.canvasHistoryIndex ?? revisions.length - 1;
  const truncated = index >= 0 ? revisions.slice(0, index + 1) : [];
  const current = truncated[truncated.length - 1];
  const nextRevisions = current && areBlocksEqual(current.blocks, normalizedBlocks)
    ? truncated
    : [...truncated, createCanvasRevision(normalizedBlocks, comments, 'chat', summary)];
  return {
    ...session,
    blocks: cloneBlocks(normalizedBlocks),
    comments,
    canvasHistory: nextRevisions,
    canvasHistoryIndex: nextRevisions.length - 1,
  };
}

/** Puts back the images the server could not resolve into the final blocks of a turn. */
function resolveBlockImageTokens(blocks: any[], previousBlocks: any[], sentImages: { data: string; mimeType: string }[] | null): any[] {
  // Srcs base64 del documento anterior indexadas por posición global del bloque.
  // El token __EXISTING_IMG_N__ usa N = índice global del bloque en el documento.
  const existingSrcs = previousBlocks
    .filter((b: any) => (b.type === 'Figure' || b.type === 'HeaderImage') &&
      typeof b.metadata?.src === 'string' && b.metadata.src.startsWith('data:'))
    .map((b: any) => b.metadata.src as string);
  return blocks.map((block: any) => {
    if ((block.type === 'Figure' || block.type === 'HeaderImage') && typeof block.metadata?.src === 'string') {
      const attachedMatch = block.metadata.src.match(/^__ATTACHED_IMAGE_(\d+)__$/);
      if (attachedMatch && sentImages?.length) {
        const img = sentImages[parseInt(attachedMatch[1], 10)];
        if (img) return { ...block, metadata: { ...block.metadata, src: `data:${img.mimeType};base64,${img.data}` } };
      }
      const existingMatch = block.metadata.src.match(/^__EXISTING_IMG_(\d+)__$/);
      if (existingMatch) {
        const idx = parseInt(existingMatch[1], 10);
        // Intento 1: índice global del documento (nuevo comportamiento)
        const byDocIdx = previousBlocks[idx];
        if (byDocIdx &&
          (byDocIdx.type === 'Figure' || byDocIdx.type === 'HeaderImage') &&
          typeof byDocIdx.metadata?.src === 'string' &&
          byDocIdx.metadata.src.startsWith('data:')) {
          return { ...block, metadata: { ...block.metadata, src: byDocIdx.metadata.src } };
        }
        // Fallback: resolución secuencial legacy
        const src = existingSrcs[idx] ?? existingSrcs[0];
        if (src) return { ...block, metadata: { ...block.metadata, src } };
      }
    }
    return block;
  });
}

function createAiComments(raw: { text?: string; blockIndices?: number[]; selection?: string }[]): Comment[] {
  const now = new Date().toLocaleDateString('es-ES');
  return raw.map(c => ({
    id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text: c.text ?? '',
    blockIndices: Array.isArray(c.blockIndices) ? c.blockIndices : [],
    selection: c.selection ?? '',
    status: 'pending' as const,
    author: 'IA',
    date: now,
  }));
}

function applyEditedComments(comments: Comment[], edited: unknown): Comment[] {
  if (!Array.isArray(edited) || edited.length === 0) return comments;
  const updated = [...comments];
  edited.forEach((ec: { id: string; text: string }) => {
    const idx = updated.findIndex(c => c.id === ec.id);
    if (idx !== -1) updated[idx] = { ...updated[idx], text: ec.text };
  });
  return updated;
}

/** Comment state after a turn delivers final blocks: re-anchored, resolved, created and edited. */
function commentsAfterFinalBlocks(comments: Comment[], payload: any, solvingCommentId?: string): { comments: Comment[]; resolved: Set<string> } {
  const resolved = new Set<string>(Array.isArray(payload.resolvedCommentIds) ? payload.resolvedCommentIds : []);
  if (solvingCommentId) resolved.add(solvingCommentId);
  let next = syncCommentIndicesFromBlocks(comments, payload.blocks).map(c =>
    resolved.has(c.id) ? { ...c, status: 'completed' as const } : c
  );
  if (Array.isArray(payload.newComments) && payload.newComments.length > 0) {
    next = [...next, ...createAiComments(payload.newComments)];
  }
  return { comments: applyEditedComments(next, payload.editedComments), resolved };
}

export default function Home() {
  const [content, setContent] = useState('');
  const [comments, setComments] = useState<Comment[]>([]);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [isAnalysisOpen, setIsAnalysisOpen] = useState(false);
  const [analysisStatus, setAnalysisStatus] = useState<AnalysisStatus>('idle');
  const [documentAnalysis, setDocumentAnalysis] = useState<DocumentAnalysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [findingStates, setFindingStates] = useState<Record<string, FindingState>>({});
  const analysisAbortRef = useRef<AbortController | null>(null);
  const [focusedFinding, setFocusedFinding] = useState<AnalysisFinding | null>(null);
  // Análisis guardado de la sesión que se está abriendo; se aplica cuando cambia currentSessionId.
  const analysisToRestoreRef = useRef<{ sessionId: string; saved?: SavedDocumentAnalysis } | null>(null);
  // Sesión a la que pertenece el análisis en pantalla (evita guardarlo en otra durante un cambio).
  const analysisSessionIdRef = useRef<string | null>(null);
  const savedDocumentAnalysis = useMemo<SavedDocumentAnalysis | undefined>(
    () => (documentAnalysis ? { analysis: documentAnalysis, findingStates } : undefined),
    [documentAnalysis, findingStates],
  );
  const [isProcessing, setIsProcessing] = useState(false);
  const [progressStatus, setProgressStatus] = useState('');
  const [result, setResult] = useState<{ blocks: any[]; docxUrl?: string } | null>(null);
  const [formatIssues, setFormatIssues] = useState<FormatIssue[]>([]);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [chatWidth, setChatWidth] = useState(384);
  const chatDragRef = useRef<{ startX: number; startWidth: number; lastWidth?: number } | null>(null);
  const chatSidebarRef = useRef<HTMLElement | null>(null);
  const canvasScrollRef = useRef<HTMLElement | null>(null);
  const canvasZoom = useCanvasZoom(canvasScrollRef);
  const [chatDropActive, setChatDropActive] = useState(false);
  const [chatThread, setChatthread] = useState<ChatMessage[]>([]);
  // Chat turns run as server jobs, one per session at most; they keep going while another chat is open.
  const [sessionJobStatus, setSessionJobStatus] = useState<Record<string, SessionJobStatus>>({});
  const [preparingSessionId, setPreparingSessionId] = useState<string | null>(null);
  const activeJobsRef = useRef<Map<string, { jobId: string; abortController: AbortController }>>(new Map());
  // Sessions a job is writing to while they are not the one on screen.
  const backgroundSessionsRef = useRef<Map<string, ChatSession>>(new Map());
  const backgroundPersistTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const applyApaAbortControllerRef = useRef<AbortController | null>(null);
  const lastSentImagesRef = useRef<{ data: string; mimeType: string }[] | null>(null);
  const solvingCommentRef = useRef<Comment | null>(null);
  // Automatic retries already spent on the current rate-limited message.
  const rateLimitRetriesRef = useRef(0);
  const [uploadPendingFile, setUploadPendingFile] = useState<File | null>(null);
  const [showUploadModeDialog, setShowUploadModeDialog] = useState(false);
  // True when the Word file was edited after this app exported it, so its embedded blocks are out of date.
  const [uploadEmbeddedStale, setUploadEmbeddedStale] = useState(false);
  // • Medición real de alturas para paginación fiel •
  const [blockHeights, setBlockHeights] = useState<number[]>([]);
  const [figureImageHeights, setFigureImageHeights] = useState<number[]>([]);
  // Figures the canvas shrank to fit their page; the Word export applies the same scale.
  const figureFitScalesRef = useRef<Record<number, number>>({});
  const handleFigureFitScalesChange = useCallback((scales: Record<number, number>) => {
    figureFitScalesRef.current = scales;
  }, []);
  const [canvasPageCount, setCanvasPageCount] = useState(0);
  const blockMeasureRefs = useRef<(HTMLDivElement | null)[]>([]);
  const relatedCommentsCacheRef = useRef<Comment[]>([]);
  const [autoResolvedIds, setAutoResolvedIds] = useState<Set<string>>(new Set());
  const [canvasHistory, setCanvasHistory] = useState<CanvasRevision[]>([]);
  const [canvasHistoryIndex, setCanvasHistoryIndex] = useState(-1);
  const canvasHistoryRef = useRef<CanvasRevision[]>([]);
  const canvasHistoryIndexRef = useRef(-1);
  // Índice al que volver al salir de la vista previa de una revisión (null = sin vista previa).
  const [historyPreviewReturnIndex, setHistoryPreviewReturnIndex] = useState<number | null>(null);
  const historyPreviewActiveRef = useRef(false);
  historyPreviewActiveRef.current = historyPreviewReturnIndex !== null;
  const commentsRef = useRef<Comment[]>([]);
  const restoringSessionActivityRef = useRef<{ id: string; lastMessageAt?: number; messageCount: number } | null>(null);
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [visibleSessionCount, setVisibleSessionCount] = useState(50);
  const [currentSessionId, setCurrentSessionId] = useState<string>(() => generateId());
  // Updated together with setCurrentSessionId so running jobs know at once where to write.
  const currentSessionIdRef = useRef(currentSessionId);
  const isChatting = preparingSessionId === currentSessionId || sessionJobStatus[currentSessionId] === 'running';
  // Aviso de un chat que terminó mientras se veía otro.
  const [finishedJobNotice, setFinishedJobNotice] = useState<{ sessionId: string; title: string; failed: boolean } | null>(null);
  const [chatView, setChatView] = useState<'chat' | 'history'>('chat');
  const [chatMode, setChatMode] = useState<'plan' | 'edit'>('edit');
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  const [restoreDialog, setRestoreDialog] = useState<{ id: string; label: string; pendingInput?: string; pendingImages?: { name: string; data: string; mimeType: string }[]; pendingAttachments?: MediaAttachment[]; anchor?: { top: number; bottom: number; left: number; right: number } } | null>(null);
  const [pendingRestoreInput, setPendingRestoreInput] = useState<string | null>(null);
  const [pendingRestoreImages, setPendingRestoreImages] = useState<{ name: string; data: string; mimeType: string }[] | null>(null);
  const [expandedThoughts, setExpandedThoughts] = useState<Set<number>>(new Set());
  const [historyMenuSessionId, setHistoryMenuSessionId] = useState<string | null>(null);
  const [sessionFolders, setSessionFolders] = useState<SidebarFolder[]>([]);
  /** Folder of a chat started from another one's document, until the chat is first saved. */
  const newSessionFolderRef = useRef<Map<string, string>>(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const chatPdfRef = useRef<HTMLInputElement>(null);
  const chatImageRef = useRef<HTMLInputElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [chatAttachment, setChatAttachment] = useState<{ name: string; text: string } | null>(null);
  const [mediaAttachments, setMediaAttachments] = useState<MediaAttachment[]>([]);
  const [chatImageAttachment, setChatImageAttachment] = useState<{ name: string; data: string; mimeType: string }[]>([]);
  const [isLoadingAttachment, setIsLoadingAttachment] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const chatAutoScrollRef = useRef(true);
  const [canvasSelection, setCanvasSelection] = useState<{ blockIndices: number[]; selectedText: string } | null>(null);
  const [highlightedBlocks, setHighlightedBlocks] = useState<Set<number>>(new Set());
  const [changedBlockTexts, setChangedBlockTexts] = useState<Map<number, string>>(new Map());
  const [focusedReferenceWarningBlockIndex, setFocusedReferenceWarningBlockIndex] = useState<number | null>(null);
  const [focusedPlaceholderIndex, setFocusedPlaceholderIndex] = useState<number | null>(null);
  const [isGeneratingChart, setIsGeneratingChart] = useState(false);
  const [chartGenerationError, setChartGenerationError] = useState<string | null>(null);

  // Refs estables para callbacks del ChatInputArea (evitan re-renders al escribir)
  const chatInputAreaRef = useRef<ChatInputAreaHandle>(null);
  const handleSubmitRef = useRef<(
    msg: string,
    modeOverride?: 'plan' | 'edit',
    approvedPlan?: { originalRequest: string; planText: string }
  ) => void>(() => { });
  const handlePasteRef = useRef<(e: React.ClipboardEvent<HTMLTextAreaElement>) => void>(() => { });
  const chatInputValueRef = useRef('');
  const stableOnSubmit = useCallback((msg: string) => handleSubmitRef.current(msg), []);
  const stableOnPaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => handlePasteRef.current(e), []);
  const stableOnValueChange = useCallback((v: string) => { chatInputValueRef.current = v; }, []);

  // Se eliminó el listener global que limpiaba el resaltado para evitar conflictos con el sidebar.
  // El resaltado ahora es persistente hasta que se selecciona otro comentario o se cierra el documento.

  // • Settings •
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  type AiProvider = import('@/lib/llm/registry').AiProviderId;
  const [aiProvider, setAiProvider] = useState<AiProvider>(() => {
    const stored = typeof window !== 'undefined' ? localStorage.getItem('apa-ai-provider') as AiProvider | null : null;
    // A provider this edition does not offer (e.g. saved by the personal build) falls back to the default.
    return stored && isProviderAvailable(stored) ? stored : DEFAULT_PROVIDER_ID;
  });
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiKeySaved, setApiKeySaved] = useState(false);
  const [githubCopilotTokenInput, setGithubCopilotTokenInput] = useState('');
  const [githubCopilotAuthState, setGithubCopilotAuthState] = useState<{
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    expiresAt: number;
    intervalMs: number;
    status: 'idle' | 'authorizing' | 'authorized' | 'expired' | 'denied' | 'error';
    message?: string;
  } | null>(null);
  const githubCopilotPollAbortRef = useRef<AbortController | null>(null);
  const [githubCopilotModel, setGithubCopilotModel] = useState<GitHubCopilotModelId>(() => {
    if (typeof window === 'undefined') return DEFAULT_GITHUB_COPILOT_MODEL;
    const stored = localStorage.getItem('apa-github-copilot-model');
    return GITHUB_COPILOT_MODEL_OPTIONS.includes(stored as GitHubCopilotModelId)
      ? stored as GitHubCopilotModelId
      : DEFAULT_GITHUB_COPILOT_MODEL;
  });
  const [githubCopilotReasoningEffort, setGithubCopilotReasoningEffort] = useState<GitHubCopilotReasoningEffort>(() => {
    if (typeof window === 'undefined') return DEFAULT_GITHUB_COPILOT_REASONING_EFFORT;
    return normalizeGitHubCopilotReasoningEffort(
      localStorage.getItem('apa-github-copilot-model') ?? DEFAULT_GITHUB_COPILOT_MODEL,
      localStorage.getItem('apa-github-copilot-reasoning-effort'),
    ) ?? DEFAULT_GITHUB_COPILOT_REASONING_EFFORT;
  });
  const [claudeCodeSessionId, setClaudeCodeSessionId] = useState<string | undefined>(undefined);
  const [codexSessionId, setCodexSessionId] = useState<string | undefined>(undefined);
  const [claudeCodePath, setClaudeCodePath] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-claude-code-path') ?? '';
    return '';
  });
  const [claudeCodeModel, setClaudeCodeModel] = useState<ClaudeCodeModelId>(() => {
    if (typeof window === 'undefined') return DEFAULT_CLAUDE_CODE_MODEL as ClaudeCodeModelId;
    const stored = localStorage.getItem('apa-claude-code-model');
    return normalizeClaudeCodeModel(stored);
  });
  const [zaiModel, setZaiModel] = useState<ZaiModelId>(() => {
    if (typeof window === 'undefined') return normalizeZaiModelId(undefined);
    return normalizeZaiModelId(localStorage.getItem('apa-zai-model'));
  });
  const [zaiApiKeyInput, setZaiApiKeyInput] = useState('');
  const [deepseekModel, setDeepseekModel] = useState<DeepSeekModelId>(() => {
    if (typeof window === 'undefined') return normalizeDeepSeekModelId(undefined);
    return normalizeDeepSeekModelId(localStorage.getItem('apa-deepseek-model'));
  });
  const [deepseekApiKeyInput, setDeepseekApiKeyInput] = useState('');
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-ollama-base-url') ?? 'http://127.0.0.1:11434';
    return 'http://127.0.0.1:11434';
  });
  const [ollamaModelInput, setOllamaModelInput] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-ollama-model') ?? 'llama3.3';
    return 'llama3.3';
  });
  const [codexTokenInput, setCodexTokenInput] = useState('');
  useEffect(() => {
    for (const key of [
      'apa-gemini-api-key',
      'apa-github-copilot-token',
      'apa-zai-api-key',
      'apa-deepseek-api-key',
      'apa-codex-token',
    ]) {
      localStorage.removeItem(key);
    }
  }, []);
  const [codexModelInput, setCodexModelInput] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-codex-model') ?? DEFAULT_CODEX_MODEL_ID;
    return DEFAULT_CODEX_MODEL_ID;
  });
  const [codexReasoningEffort, setCodexReasoningEffort] = useState<CodexReasoningEffort>(() => {
    if (typeof window === 'undefined') return DEFAULT_CODEX_REASONING_EFFORT;
    const stored = localStorage.getItem('apa-codex-reasoning-effort');
    if (stored === 'very_high') {
      localStorage.setItem('apa-codex-reasoning-effort', 'xhigh');
      return 'xhigh';
    }
    return stored === 'low' || stored === 'medium' || stored === 'high' || stored === 'xhigh'
      ? stored
      : DEFAULT_CODEX_REASONING_EFFORT;
  });
  const [codexTextVerbosity, setCodexTextVerbosity] = useState<CodexTextVerbosity>(() => {
    if (typeof window === 'undefined') return DEFAULT_CODEX_TEXT_VERBOSITY;
    const stored = localStorage.getItem('apa-codex-text-verbosity');
    return stored === 'low' || stored === 'medium' || stored === 'high'
      ? stored
      : DEFAULT_CODEX_TEXT_VERBOSITY;
  });
  const [codexNativeWebSearchEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-codex-native-web-search') === 'true';
    return false;
  });
  const [codexManagedWebSearchEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const native = localStorage.getItem('apa-codex-native-web-search') === 'true';
      if (native) return false;
      return localStorage.getItem('apa-codex-managed-web-search') !== 'false';
    }
    return true;
  });
  const [codexNativeWebSearchMode] = useState<CodexNativeWebSearchMode>(() => {
    if (typeof window === 'undefined') return 'cached';
    return localStorage.getItem('apa-codex-native-web-search-mode') === 'live' ? 'live' : 'cached';
  });
  const [codexNativeWebSearchContextSize] = useState<CodexNativeWebSearchContextSize>(() => {
    if (typeof window === 'undefined') return 'medium';
    const stored = localStorage.getItem('apa-codex-native-web-search-context-size');
    return stored === 'low' || stored === 'medium' || stored === 'high' ? stored : 'medium';
  });
  const [codexNativeWebSearchAllowedDomainsInput] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-codex-native-web-search-domains') ?? '';
    return '';
  });
  const [claudeEffortLevel, setClaudeEffortLevel] = useState<'low' | 'normal' | 'high'>(() => {
    if (typeof window === 'undefined') return 'low';
    return (localStorage.getItem('apa-claude-effort-level') as 'low' | 'normal' | 'high') ?? 'low';
  });

  useEffect(() => {
    const normalized = normalizeGitHubCopilotReasoningEffort(githubCopilotModel, githubCopilotReasoningEffort);
    if (!normalized) return;
    if (normalized !== githubCopilotReasoningEffort) {
      setGithubCopilotReasoningEffort(normalized);
    }
  }, [githubCopilotModel, githubCopilotReasoningEffort]);
  const [cliUseApiForWebTools] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-cli-use-api-tools') === 'true';
    return false;
  });
  const [cliFallbackToApiEnabled] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-cli-fallback-to-api') === 'true';
    return false;
  });
  const [streamingEnabled, setStreamingEnabled] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-streaming') !== 'false';
    return true;
  });
  // The format owns structure and presentation; the citation style is always
  // the one the format declares (the SRS cites with APA 7).
  const [documentFormat, setDocumentFormat] = useState<DocumentFormat>(DEFAULT_DOCUMENT_FORMAT);
  const citationStyle = getCitationStyleForFormat(documentFormat);
  const [apaPaperType, setApaPaperType] = useState<ApaPaperType>(DEFAULT_APA_PAPER_TYPE);
  const [autoStructureApplyComments, setAutoStructureApplyComments] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-auto-structure-apply-comments') === 'true';
    return false;
  });
  const [useEvaluator, setUseEvaluator] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-use-evaluator') !== 'false';
    return true;
  });
  const [useCrossRef, setUseCrossRef] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-use-crossref') !== 'false';
    return true;
  });
  const [useRefCorrection, setUseRefCorrection] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-use-ref-correction') !== 'false';
    return true;
  });
  const [useCitationCorrection, setUseCitationCorrection] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-use-citation-correction') !== 'false';
    return true;
  });
  const [autoStructureChunkSize, setAutoStructureChunkSize] = useState<number>(() => {
    if (typeof window !== 'undefined') {
      const v = Number(localStorage.getItem('apa-chunk-size'));
      if (v === 3000 || v === 5000 || v === 7000) return v;
    }
    return 3500;
  });
  const [economyMode, setEconomyMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('apa-economy-mode') === 'true';
    return false;
  });
  const [geminiCliFallbackModels, setGeminiCliFallbackModels] = useState<GeminiRestModelId[]>(() => {
    if (typeof window === 'undefined') return [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
    try {
      const stored = localStorage.getItem('apa-gemini-cli-fallback-models') ?? localStorage.getItem('apa-gemini-api-fallback-models');
      if (!stored) return [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
      const parsed = JSON.parse(stored);
      if (!Array.isArray(parsed)) return [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
      return normalizeGeminiRestFallbackModels(parsed).filter(model => (GEMINI_CLI_MODEL_OPTIONS as readonly string[]).includes(model));
    } catch {
      return [...DEFAULT_GEMINI_CLI_FALLBACK_MODELS];
    }
  });
  const [geminiApiFallbackModels, setGeminiApiFallbackModels] = useState<GeminiRestModelId[]>(() => {
    if (typeof window === 'undefined') return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    try {
      const stored = localStorage.getItem('apa-gemini-api-fallback-models');
      if (!stored) return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
      const parsed = JSON.parse(stored);
      if (!Array.isArray(parsed)) return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
      return normalizeGeminiRestFallbackModels(parsed);
    } catch {
      return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    }
  });
  const [webSearchBackend, setWebSearchBackend] = useState<SearchEngine>(() => {
    if (typeof window === 'undefined') return 'auto';
    return normalizeSearchEngine(localStorage.getItem('apa-web-search-backend'));
  });
  const [webSearchPrimaryModel] = useState<WebSearchModelId>(() => {
    if (typeof window === 'undefined') return DEFAULT_WEB_SEARCH_PRIMARY_MODEL;
    const stored = localStorage.getItem('apa-web-search-primary-model');
    return WEB_SEARCH_MODEL_OPTIONS.includes(stored as WebSearchModelId)
      ? stored as WebSearchModelId
      : DEFAULT_WEB_SEARCH_PRIMARY_MODEL;
  });
  const [zaiWebSearchBackend] = useState<ZaiWebSearchBackend>(() => {
    if (typeof window === 'undefined') return DEFAULT_ZAI_WEB_SEARCH_BACKEND;
    return localStorage.getItem('apa-zai-web-search-backend') === 'gemini' ? 'gemini' : DEFAULT_ZAI_WEB_SEARCH_BACKEND;
  });
  const [settingsSectionsOpen, setSettingsSectionsOpen] = useState<Record<string, boolean>>({
    provider: true,
    format: true,
    access: true,
    fallback: false,
    behavior: false,
    cache: false,
  });
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [cacheActionMessage, setCacheActionMessage] = useState<string | null>(null);
  const canUndoCanvas = canvasHistoryIndex > 0;
  const canRedoCanvas = canvasHistoryIndex >= 0 && canvasHistoryIndex < canvasHistory.length - 1;

  useEffect(() => {
    const storedFormat = localStorage.getItem(DOCUMENT_FORMAT_STORAGE_KEY);
    const storedStyle = localStorage.getItem(CITATION_STYLE_STORAGE_KEY);
    if (storedFormat || storedStyle) {
      setDocumentFormat(normalizeDocumentFormat(storedFormat, storedStyle));
    }
    const storedPaperType = localStorage.getItem(APA_PAPER_TYPE_STORAGE_KEY);
    setApaPaperType(normalizeApaPaperType(storedPaperType));
    const storedChatMode = localStorage.getItem('apa-chat-mode');
    if (storedChatMode === 'plan' || storedChatMode === 'edit') {
      setChatMode(storedChatMode);
    }
  }, []);

  // `?ejemplo=apa|ieee|srs` (the landing pages' "Probar con un ejemplo"): after the stored format above.
  useSampleDocument(sample => {
    setDocumentFormat(sample.format);
    setContent(sample.text);
    setIsEditorOpen(true);
  });

  useEffect(() => {
    if (!result?.blocks?.length) {
      setFormatIssues([]);
      return;
    }
    const validation = validateFormatting(result.blocks, { citationStyle, documentFormat, apaPaperType });
    setFormatIssues(validation.issues);
  }, [apaPaperType, citationStyle, documentFormat, result]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    localStorage.setItem('apa-ollama-base-url', ollamaBaseUrl.trim());
  }, [ollamaBaseUrl]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    localStorage.setItem('apa-ollama-model', ollamaModelInput.trim());
  }, [ollamaModelInput]);

  const syncCanvasHistoryState = useCallback((revisions: CanvasRevision[], index: number) => {
    canvasHistoryRef.current = revisions;
    canvasHistoryIndexRef.current = index;
    setCanvasHistory(revisions);
    setCanvasHistoryIndex(index);
    const activeRevision = index >= 0 ? revisions[index] : null;
    if (activeRevision) {
      const activeBlocks = cloneBlocks(activeRevision.blocks);
      setResult({ blocks: citationStyle === 'apa7' ? normalizeApaLayoutBlocks(activeBlocks, citationStyle) : activeBlocks });
      setComments(JSON.parse(JSON.stringify(activeRevision.comments || [])));
    } else {
      setResult(null);
    }
  }, [citationStyle]);

  const resetCanvasHistory = (blocks: any[] | null | undefined, commentsInRow: Comment[], source: CanvasRevision['source'], summary: string) => {
    if (!blocks || blocks.length === 0) {
      syncCanvasHistoryState([], -1);
      return;
    }
    const normalizedBlocks = citationStyle === 'apa7' ? normalizeApaLayoutBlocks(blocks as any[], citationStyle) : blocks;
    syncCanvasHistoryState([createCanvasRevision(normalizedBlocks, commentsInRow, source, summary)], 0);
  };

  const pushCanvasRevision = useCallback((blocks: any[], summary: string, commentsOverride?: Comment[]) => {
    const normalizedBlocks = citationStyle === 'apa7' ? normalizeApaLayoutBlocks(blocks, citationStyle) : blocks;
    const currentRevisions = canvasHistoryRef.current;
    const currentIndex = canvasHistoryIndexRef.current;
    // Si el cambio se hace sobre una vista previa, se agrega al final sin descartar revisiones posteriores.
    if (historyPreviewActiveRef.current && currentIndex >= 0) {
      const appended = [...currentRevisions, createCanvasRevision(normalizedBlocks, commentsOverride || commentsRef.current, 'chat', summary)];
      syncCanvasHistoryState(appended, appended.length - 1);
      return;
    }
    const truncated = currentIndex >= 0 ? currentRevisions.slice(0, currentIndex + 1) : [];
    const currentRevision = truncated[truncated.length - 1];
    const commentsToStore = commentsOverride || commentsRef.current;

    if (currentRevision && areBlocksEqual(currentRevision.blocks, normalizedBlocks)) {
      syncCanvasHistoryState(truncated, truncated.length - 1);
      return;
    }

    const nextRevisions = [...truncated, createCanvasRevision(normalizedBlocks, commentsToStore, 'chat', summary)];
    syncCanvasHistoryState(nextRevisions, nextRevisions.length - 1);
  }, [citationStyle, syncCanvasHistoryState]);

  // Reemplaza la revisión actual en lugar de agregar una nueva.
  // Usado por el generador de gráficas para que el undo salte directamente
  // al estado previo al chart-request, sin pasar por el estado intermedio.
  const replaceCurrentRevision = useCallback((blocks: any[], summary: string, commentsOverride?: Comment[]) => {
    const normalizedBlocks = citationStyle === 'apa7' ? normalizeApaLayoutBlocks(blocks, citationStyle) : blocks;
    const currentRevisions = canvasHistoryRef.current;
    const currentIndex = canvasHistoryIndexRef.current;
    const commentsToStore = commentsOverride || commentsRef.current;
    if (currentIndex < 0) {
      pushCanvasRevision(normalizedBlocks, summary, commentsToStore);
      return;
    }
    const updated = [...currentRevisions];
    updated[currentIndex] = createCanvasRevision(normalizedBlocks, commentsToStore, 'chat', summary);
    syncCanvasHistoryState(updated, currentIndex);
  }, [citationStyle, pushCanvasRevision, syncCanvasHistoryState]);

  const moveCanvasHistory = (direction: 'undo' | 'redo') => {
    const delta = direction === 'undo' ? -1 : 1;
    const nextIndex = canvasHistoryIndexRef.current + delta;
    if (nextIndex < 0 || nextIndex >= canvasHistoryRef.current.length) return;
    setHistoryPreviewReturnIndex(null);
    syncCanvasHistoryState(canvasHistoryRef.current, nextIndex);
  };

  const previewCanvasRevision = (index: number) => {
    const revisions = canvasHistoryRef.current;
    if (index < 0 || index >= revisions.length) return;
    const returnIndex = historyPreviewReturnIndex ?? canvasHistoryIndexRef.current;
    setHistoryPreviewReturnIndex(index === returnIndex ? null : returnIndex);
    syncCanvasHistoryState(revisions, index);
  };

  const exitCanvasRevisionPreview = () => {
    if (historyPreviewReturnIndex === null) return;
    const returnIndex = historyPreviewReturnIndex;
    setHistoryPreviewReturnIndex(null);
    syncCanvasHistoryState(canvasHistoryRef.current, returnIndex);
  };

  const goToLatestCanvasRevision = () => {
    const revisions = canvasHistoryRef.current;
    if (revisions.length === 0) return;
    setHistoryPreviewReturnIndex(null);
    syncCanvasHistoryState(revisions, revisions.length - 1);
  };

  // Restaurar añade una copia de la revisión al final del historial, sin descartar las posteriores.
  const restoreCanvasRevision = () => {
    const revisions = canvasHistoryRef.current;
    const revision = revisions[canvasHistoryIndexRef.current];
    if (!revision) return;
    const restored = createCanvasRevision(revision.blocks, revision.comments ?? [], revision.source, `Restaurado: ${revision.summary || `versión ${canvasHistoryIndexRef.current + 1}`}`);
    const nextRevisions = [...revisions, restored];
    setHistoryPreviewReturnIndex(null);
    syncCanvasHistoryState(nextRevisions, nextRevisions.length - 1);
  };

  const saveCheckpoint = () => {
    const id = generateId();
    const count = chatThread.filter(m => m.checkpoint).length + 1;
    const label = `Checkpoint ${count}`;
    const checkpoint: Checkpoint = {
      id,
      label,
      createdAt: Date.now(),
      blocks: result?.blocks ? cloneBlocks(result.blocks) : [],
      comments: [...comments],
      chatThread: [...chatThread],
      canvasHistory: [...canvasHistoryRef.current],
      canvasHistoryIndex: canvasHistoryIndexRef.current,
      citationStyle,
      documentFormat,
      apaPaperType,
    };
    const message: ChatMessage = { role: 'assistant', content: '__checkpoint__', checkpoint: { id, label } };
    setCheckpoints(prev => [...prev, checkpoint]);
    setChatthread(prev => [...prev, message]);
    return { checkpoint, message };
  };

  const restoreCheckpoint = (checkpointId: string, withChanges: boolean) => {
    const cp = checkpoints.find(c => c.id === checkpointId);
    if (!cp) return;
    const pendingInput = restoreDialog?.pendingInput ?? '';
    const pendingImages = restoreDialog?.pendingImages ?? [];
    const pendingAttachments = restoreDialog?.pendingAttachments ?? [];
    // cp.chatThread already ends with the __checkpoint__ message • restore as-is
    setChatthread([...cp.chatThread]);
    if (!withChanges) {
      syncCanvasHistoryState(cp.canvasHistory, cp.canvasHistoryIndex);
      setComments(cp.comments);
      setDocumentFormat(normalizeDocumentFormat(cp.documentFormat, cp.citationStyle));
      setApaPaperType(normalizeApaPaperType(cp.apaPaperType));
      // The highlighted changes belong to the discarded answers.
      setHighlightedBlocks(new Set());
      setChangedBlockTexts(new Map());
    }
    setRestoreDialog(null);
    if (pendingInput) setPendingRestoreInput(pendingInput);
    if (pendingImages.length > 0) setPendingRestoreImages(pendingImages);
    if (pendingAttachments.length > 0) setMediaAttachments(prev => [...prev, ...pendingAttachments.filter(file => !prev.some(item => item.id === file.id))]);
  };

  const saveSettings = () => {
    localStorage.setItem('apa-ai-provider', aiProvider);
    localStorage.setItem('apa-github-copilot-model', githubCopilotModel);
    if (supportsGitHubCopilotReasoningEffort(githubCopilotModel)) {
      localStorage.setItem('apa-github-copilot-reasoning-effort', githubCopilotReasoningEffort);
    } else {
      localStorage.removeItem('apa-github-copilot-reasoning-effort');
    }
    localStorage.setItem('apa-claude-code-path', claudeCodePath.trim());
    localStorage.setItem('apa-claude-code-model', claudeCodeModel);
    localStorage.setItem('apa-claude-effort-level', claudeEffortLevel);
    localStorage.setItem('apa-cli-use-api-tools', cliUseApiForWebTools ? 'true' : 'false');
    localStorage.setItem('apa-cli-fallback-to-api', cliFallbackToApiEnabled ? 'true' : 'false');
    localStorage.setItem('apa-streaming', streamingEnabled ? 'true' : 'false');
    localStorage.setItem(DOCUMENT_FORMAT_STORAGE_KEY, documentFormat);
    localStorage.setItem(CITATION_STYLE_STORAGE_KEY, citationStyle);
    localStorage.setItem(APA_PAPER_TYPE_STORAGE_KEY, apaPaperType);
    localStorage.setItem('apa-auto-structure-apply-comments', autoStructureApplyComments ? 'true' : 'false');
    localStorage.setItem('apa-use-evaluator', useEvaluator ? 'true' : 'false');
    localStorage.setItem('apa-use-crossref', useCrossRef ? 'true' : 'false');
    localStorage.setItem('apa-use-ref-correction', useRefCorrection ? 'true' : 'false');
    localStorage.setItem('apa-use-citation-correction', useCitationCorrection ? 'true' : 'false');
    localStorage.setItem('apa-chunk-size', String(autoStructureChunkSize));
    localStorage.setItem('apa-economy-mode', economyMode ? 'true' : 'false');
    localStorage.setItem('apa-gemini-cli-fallback-models', JSON.stringify(geminiCliFallbackModels));
    localStorage.setItem('apa-gemini-api-fallback-models', JSON.stringify(geminiApiFallbackModels));
    localStorage.setItem('apa-web-search-primary-model', webSearchPrimaryModel);
    localStorage.setItem('apa-zai-web-search-backend', zaiWebSearchBackend);
    localStorage.setItem('apa-codex-text-verbosity', codexTextVerbosity);
    const finalCodexManaged = codexManagedWebSearchEnabled && !codexNativeWebSearchEnabled;
    const finalCodexNative = codexNativeWebSearchEnabled;
    localStorage.setItem('apa-codex-managed-web-search', finalCodexManaged ? 'true' : 'false');
    localStorage.setItem('apa-codex-native-web-search', finalCodexNative ? 'true' : 'false');
    localStorage.setItem('apa-codex-native-web-search-mode', codexNativeWebSearchMode);
    localStorage.setItem('apa-codex-native-web-search-context-size', codexNativeWebSearchContextSize);
    localStorage.setItem('apa-codex-native-web-search-domains', codexNativeWebSearchAllowedDomainsInput);
    localStorage.setItem('apa-zai-model', zaiModel);
    localStorage.setItem('apa-deepseek-model', deepseekModel);
    localStorage.setItem('apa-ollama-base-url', ollamaBaseUrl.trim());
    localStorage.setItem('apa-ollama-model', ollamaModelInput.trim());
    setApiKeySaved(true);
    setTimeout(() => { setApiKeySaved(false); setIsSettingsOpen(false); }, 800);
  };


  const setGeminiCliPrimaryModel = (model: GeminiRestModelId) => {
    setGeminiCliFallbackModels(prev => {
      const remaining = prev.filter(item => item !== model);
      return [model, ...remaining];
    });
  };

  const getGeminiCliPrimaryModel = (): GeminiRestModelId => {
    return geminiCliFallbackModels[0] ?? DEFAULT_GEMINI_REST_FALLBACK_MODELS[0];
  };

  const getGeminiCliPreferredWebSearchModel = (): WebSearchModelId => {
    const ordered = [getGeminiCliPrimaryModel(), ...geminiCliFallbackModels.filter(model => model !== getGeminiCliPrimaryModel())];
    const compatible = ordered.find(isWebSearchCompatibleModel);
    return compatible ?? DEFAULT_WEB_SEARCH_PRIMARY_MODEL;
  };

  const setGeminiApiPrimaryModel = (model: GeminiRestModelId) => {
    setGeminiApiFallbackModels(prev => {
      const remaining = prev.filter(item => item !== model);
      return [model, ...remaining];
    });
  };

  const getGeminiApiPrimaryModel = (): GeminiRestModelId => {
    return geminiApiFallbackModels[0] ?? DEFAULT_GEMINI_REST_FALLBACK_MODELS[0];
  };

  const getGeminiApiPreferredWebSearchModel = (): WebSearchModelId => {
    const primary = getGeminiApiPrimaryModel();
    const ordered = [primary, ...geminiApiFallbackModels.filter(model => model !== primary)];
    const compatible = ordered.find(isWebSearchCompatibleModel);
    return compatible ?? DEFAULT_WEB_SEARCH_PRIMARY_MODEL;
  };

  const toggleSettingsSection = (section: string) => {
    setSettingsSectionsOpen(prev => ({ ...prev, [section]: !prev[section] }));
  };


  const getEffectiveApiKeyForRequest = () => {
    if (aiProvider === 'gemini-api') return apiKeyInput.trim() || undefined;
    if (aiProvider === 'zai') return zaiApiKeyInput.trim() || undefined;
    if (aiProvider === 'deepseek') return deepseekApiKeyInput.trim() || undefined;
    return undefined;
  };

  const handleClearCache = async () => {
    setIsClearingCache(true);
    setCacheActionMessage(null);
    try {
      const response = await fetch('/api/clear-cache', { method: 'POST' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'No se pudo limpiar el cache.');
      setCacheActionMessage(payload.message ?? 'Cache limpiado correctamente.');
    } catch (error: any) {
      setCacheActionMessage(error?.message ?? 'No se pudo limpiar el cache.');
    } finally {
      setIsClearingCache(false);
    }
  };

  const handleStartGitHubCopilotLogin = async () => {
    githubCopilotPollAbortRef.current?.abort();
    githubCopilotPollAbortRef.current = null;
    setGithubCopilotAuthState(null);

    try {
      const response = await fetch('/api/github-copilot/device/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? 'No se pudo iniciar el login con GitHub.');

      const authState = {
        deviceCode: payload.deviceCode as string,
        userCode: payload.userCode as string,
        verificationUri: payload.verificationUri as string,
        expiresAt: Number(payload.expiresAt),
        intervalMs: Math.max(1000, Number(payload.interval ?? 5) * 1000),
        status: 'authorizing' as const,
        message: 'Esperando autorización en GitHub...',
      };

      setGithubCopilotAuthState(authState);

      const abortController = new AbortController();
      githubCopilotPollAbortRef.current = abortController;

      while (!abortController.signal.aborted && Date.now() < authState.expiresAt) {
        await new Promise(resolve => setTimeout(resolve, authState.intervalMs));
        if (abortController.signal.aborted) return;

        const pollResponse = await fetch('/api/github-copilot/device/poll', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceCode: authState.deviceCode, intervalMs: authState.intervalMs }),
          signal: abortController.signal,
        });
        const pollPayload = await pollResponse.json();
        if (!pollResponse.ok) throw new Error(pollPayload.error ?? 'No se pudo completar el login con GitHub.');
        if (pollPayload.status === 'pending' && Number.isFinite(pollPayload.retryAfterMs)) {
          authState.intervalMs = Math.max(authState.intervalMs, pollPayload.retryAfterMs);
        }

        if (pollPayload.status === 'authorized' && typeof pollPayload.accessToken === 'string') {
          setGithubCopilotTokenInput(pollPayload.accessToken);
          setGithubCopilotAuthState({
            ...authState,
            status: 'authorized',
            message: 'GitHub autorizado. El token OAuth ya qued• cargado en la configuración.',
          });
          githubCopilotPollAbortRef.current = null;
          return;
        }

        if (pollPayload.status === 'expired') {
          setGithubCopilotAuthState({
            ...authState,
            status: 'expired',
            message: 'El c•digo expiró. Inicia el login otra vez.',
          });
          githubCopilotPollAbortRef.current = null;
          return;
        }

        if (pollPayload.status === 'denied') {
          setGithubCopilotAuthState({
            ...authState,
            status: 'denied',
            message: 'La autorización fue cancelada en GitHub.',
          });
          githubCopilotPollAbortRef.current = null;
          return;
        }
      }

      setGithubCopilotAuthState(prev => prev ? {
        ...prev,
        status: 'expired',
        message: 'El c•digo expiró. Inicia el login otra vez.',
      } : prev);
      githubCopilotPollAbortRef.current = null;
    } catch (error: any) {
      if (error?.name === 'AbortError') return;
      setGithubCopilotAuthState(prev => prev ? {
        ...prev,
        status: 'error',
        message: error?.message ?? 'No se pudo iniciar el login con GitHub.',
      } : {
        deviceCode: '',
        userCode: '',
        verificationUri: '',
        expiresAt: 0,
        intervalMs: 5000,
        status: 'error',
        message: error?.message ?? 'No se pudo iniciar el login con GitHub.',
      });
      githubCopilotPollAbortRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      githubCopilotPollAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (pendingRestoreInput !== null) {
      chatInputAreaRef.current?.setValue(pendingRestoreInput);
      setPendingRestoreInput(null);
    }
  }, [pendingRestoreInput]);

  useEffect(() => {
    if (pendingRestoreImages !== null) {
      setChatImageAttachment(pendingRestoreImages);
      setPendingRestoreImages(null);
    }
  }, [pendingRestoreImages]);

  useEffect(() => {
    canvasHistoryRef.current = canvasHistory;
    // Cualquier cambio real del historial (nueva revisión, otra sesión) cierra la vista previa.
    setHistoryPreviewReturnIndex(null);
  }, [canvasHistory]);

  const canvasHistoryEntries = useMemo(() => canvasHistory.map(revision => ({
    source: revision.source,
    summary: revision.summary,
    createdAt: revision.createdAt,
    blockCount: revision.blocks?.length ?? 0,
  })), [canvasHistory]);
  const isPreviewingRevision = historyPreviewReturnIndex !== null;

  useEffect(() => {
    commentsRef.current = comments;
  }, [comments]);

  useEffect(() => {
    canvasHistoryIndexRef.current = canvasHistoryIndex;
  }, [canvasHistoryIndex]);

  // Medir alturas reales de bloques después de cada cambio en result.blocks
  // Double-RAF: primer frame garantiza que React commiteó el DOM,
  // segundo frame garantiza que el layout está estable antes de medir.
  useEffect(() => {
    if (!result?.blocks?.length) { setBlockHeights([]); setFigureImageHeights([]); return; }
    let raf2: number;
    let remeasureFrame = 0;
    let observer: ResizeObserver | undefined;
    const sameHeights = (a: number[], b: number[]) => a.length === b.length && a.every((value, i) => value === b[i]);
    const measure = () => {
      const measureEls = blockMeasureRefs.current.slice(0, result.blocks.length);
      const heights = measureEls
        .map(el => (el ? (el.getBoundingClientRect().height || el.offsetHeight || 0) : 0));
      const imageHeights = measureEls.map(el => el?.querySelector('[data-figure-image]')?.getBoundingClientRect().height ?? 0);
      setBlockHeights(previous => (sameHeights(previous, heights) ? previous : heights));
      setFigureImageHeights(previous => (sameHeights(previous, imageHeights) ? previous : imageHeights));
      return measureEls;
    };
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        const measureEls = measure();
        // Images and web fonts that finish loading later change the heights: measure again then,
        // or the pages are cut with heights from before they loaded and overflow.
        if (typeof ResizeObserver === 'undefined') return;
        observer = new ResizeObserver(() => {
          if (remeasureFrame) return;
          remeasureFrame = requestAnimationFrame(() => {
            remeasureFrame = 0;
            measure();
          });
        });
        measureEls.forEach(el => { if (el) observer!.observe(el); });
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      cancelAnimationFrame(remeasureFrame);
      observer?.disconnect();
    };
  }, [result?.blocks]);

  // Interceptar bloques chart-request y resolverlos via /api/generate-chart • Figure
  useEffect(() => {
    if (!result?.blocks) return;
    const chartRequests = result.blocks
      .map((b, i) => ({ block: b, i }))
      .filter(({ block }) => block.type === 'chart-request');
    if (chartRequests.length === 0) return;

    const chartStyle = getDocumentFormatProfile(documentFormat).chartStyle;
    setIsGeneratingChart(true);
    setChartGenerationError(null);
    setChatthread(prev => [...prev, { role: 'assistant', content: '__generating_chart__' }]);

    const resolve = async () => {
      const newBlocks = [...result.blocks];
      const errors: string[] = [];

      for (const { block, i } of chartRequests) {
        const requestMetadata = block.metadata && typeof block.metadata === 'object' && !Array.isArray(block.metadata)
          ? block.metadata
          : {};
        const requestPresentation = requestMetadata.presentation && typeof requestMetadata.presentation === 'object' && !Array.isArray(requestMetadata.presentation)
          ? requestMetadata.presentation
          : {};
        try {
          const res = await fetch('/api/generate-chart', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // El estilo visual sigue el formato activo salvo que el spec pida otro.
            body: JSON.stringify({ style: chartStyle, ...(block.spec ?? {}) }),
          });
          const json = await res.json();
          if (!res.ok || json.error) {
            const errorText = typeof json.error === 'string' ? json.error.trim() : '';
            if (errorText) errors.push(errorText);
            newBlocks[i] = {
              type: 'Figure',
              metadata: {
                ...requestMetadata,
                title: block.spec?.title ?? requestMetadata.title ?? '',
                src: null,
                presentation: {
                  ...requestPresentation,
                  ...(errorText ? { errorText } : {}),
                },
                chartSpec: block.spec, // Guardamos el spec incluso si falló para reintentar
              },
            };
          } else {
            newBlocks[i] = {
              type: 'Figure',
              metadata: {
                ...requestMetadata,
                title: block.spec?.title ?? requestMetadata.title ?? '',
                src: json.src,
                note: block.spec?.note ?? requestMetadata.note ?? json.note ?? null,
                chartSpec: block.spec, // Guardamos el spec original
              },
            };
          }
        } catch (err: unknown) {
          const errorText = err instanceof Error ? err.message.trim() : '';
          if (errorText) errors.push(errorText);
          newBlocks[i] = {
            type: 'Figure',
            metadata: {
              ...requestMetadata,
              title: block.spec?.title ?? requestMetadata.title ?? '',
              src: null,
              presentation: {
                ...requestPresentation,
                ...(errorText ? { errorText } : {}),
              },
              chartSpec: block.spec,
            },
          };
        }
      }

      replaceCurrentRevision(newBlocks, `Gráfica${chartRequests.length > 1 ? 's' : ''} generada${chartRequests.length > 1 ? 's' : ''} con matplotlib`, commentsRef.current);
      setIsGeneratingChart(false);
      setChatthread(prev => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last?.role === 'assistant' && last.content === '__generating_chart__') {
          next[next.length - 1] = { ...last, content: `Gráfica${chartRequests.length > 1 ? 's' : ''} generada${chartRequests.length > 1 ? 's' : ''} con Python/matplotlib.` };
        }
        return next;
      });
      if (errors.length > 0) setChartGenerationError(errors.join('; '));
    };

    resolve();
  }, [documentFormat, replaceCurrentRevision, result?.blocks]);

  // Cargar sesiones guardadas al iniciar
  useEffect(() => {
    fetch('/api/sessions')
      .then(r => r.json())
      .then(data => { if (Array.isArray(data) && data.length > 0) setSessions(data.map(normalizeChatSession)); })
      .catch(() => {
        // Fallback a localStorage si la API falla
        const stored = localStorage.getItem('apa-sessions');
        if (stored) { try { setSessions(JSON.parse(stored).map(normalizeChatSession)); } catch { /* ignore */ } }
      });
  }, []);

  useEffect(() => {
    fetch('/api/session-folders')
      .then(r => r.json())
      .then(data => { if (Array.isArray(data)) setSessionFolders(data); })
      .catch(() => { });
  }, []);

  // Cerrar menú de adjuntos al hacer clic fuera
  useEffect(() => {
    if (!attachMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [attachMenuOpen]);

  useEffect(() => {
    if (!historyMenuSessionId) return;
    // React listens on `document` too, so stopPropagation inside the menu does not stop this listener.
    const handler = (event: MouseEvent) => {
      if (!isSidebarMenuClick(event)) setHistoryMenuSessionId(null);
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, [historyMenuSessionId]);

  useEffect(() => {
    if (chatView === 'history') {
      setChatView('chat');
    }
  }, [chatView]);

  // Extrae base64 • /api/images y devuelve el objeto con refs
  // Usa un caché local (uploadedImageHashesRef) para no reenviar imágenes ya subidas
  const extractImages = useCallback(async (obj: any): Promise<any> => {
    if (typeof obj === 'string') {
      const dataUriMatch = obj.match(/^data:([^;]+);base64,([\s\S]+)$/);
      if (dataUriMatch && obj.length > 2048) {
        const b64data = dataUriMatch[2];
        const mimeType = dataUriMatch[1];
        try {
          // Calcular SHA-256 localmente para evitar el POST si ya se subió
          const encoded = new TextEncoder().encode(b64data);
          const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
          const hash = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');

          if (uploadedImageHashesRef.current.has(hash)) {
            // Ya está en el servidor • devolver ref sin POST
            return `__IMAGE_REF__${hash}__`;
          }

          const res = await fetch('/api/images', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: b64data, mimeType }),
          });
          if (res.ok) {
            uploadedImageHashesRef.current.add(hash);
            return `__IMAGE_REF__${hash}__`;
          }
        } catch { /* fallóthrough */ }
        return '__IMAGE_STRIPPED__';
      }
      return obj;
    }
    if (Array.isArray(obj)) return Promise.all(obj.map(extractImages));
    if (obj !== null && typeof obj === 'object') {
      const out: any = {};
      await Promise.all(Object.keys(obj).map(async k => { out[k] = await extractImages(obj[k]); }));
      return out;
    }
    return obj;
  }, []);

  // What the server last confirmed for each session (see sessionDelta.ts). Without one, or when
  // the server answers 409, the whole session is sent and becomes the new baseline.
  const sessionBaselinesRef = useRef<Map<string, SessionBaseline>>(new Map());
  // Saves of one session run one after another; a save still waiting only sends the newest state.
  const sessionSaveQueueRef = useRef<Map<string, Promise<void>>>(new Map());
  const latestSessionToSaveRef = useRef<Map<string, any>>(new Map());

  const enqueueSessionSave = useCallback((sessionId: string, task: () => Promise<void>): Promise<void> => {
    const queue = sessionSaveQueueRef.current;
    const next = (queue.get(sessionId) ?? Promise.resolve()).then(task).catch(() => { /* too large or network error */ });
    queue.set(sessionId, next);
    void next.then(() => { if (queue.get(sessionId) === next) queue.delete(sessionId); });
    return next;
  }, []);

  /** PATCH with `__delta`: the new revision, or null when the server wants the full session. */
  const patchSessionDelta = useCallback(async (sessionId: string, body: Record<string, unknown>, baseRevision: number): Promise<number | null> => {
    const res = await fetch('/api/sessions', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, id: sessionId, __delta: { ...(body.__delta as object | undefined), baseRevision } }),
    });
    if (res.status === 409) return null;
    if (!res.ok) throw new Error(`PATCH ${res.status}`);
    const { revision } = await res.json();
    if (typeof revision !== 'number') throw new Error('PATCH without revision');
    return revision;
  }, []);

  const saveSessionNow = useCallback(async (session: any) => {
    const normalized = normalizeChatSession(session);
    const baselines = sessionBaselinesRef.current;
    const baseline = baselines.get(session.id);
    if (baseline) {
      const delta = diffSession(session, normalized as any, baseline);
      if (isEmptyDelta(delta)) return;
      const collections: Record<string, { length: number; items: Array<[number, unknown]> }> = {};
      for (const [key, change] of Object.entries(delta.collections)) {
        collections[key] = { length: change.length, items: await Promise.all(change.items.map(async ([position, item]) => [position, await extractImages(item)] as [number, unknown])) };
      }
      const header = await extractImages(delta.header);
      const revision = await patchSessionDelta(session.id, { ...header, __delta: { collections } }, baseline.revision);
      if (revision !== null) {
        baselines.set(session.id, createSessionBaseline(session, normalized as any, checkpointContext(normalized as any), revision));
        return;
      }
      baselines.delete(session.id);
    }
    const sessionForSave = await extractImages(normalized);
    const res = await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sessionForSave) });
    if (!res.ok) return;
    const { revision } = await res.json().catch(() => ({}));
    // A merge keeps arrays the request left out, so they are unknown to the baseline.
    if (typeof revision === 'number' && SESSION_COLLECTIONS.every(key => Array.isArray(session[key]))) {
      baselines.set(session.id, createSessionBaseline(session, normalized as any, checkpointContext(normalized as any), revision));
    }
  }, [extractImages, patchSessionDelta]);

  const persistSession = useCallback((session: any): Promise<void> => {
    latestSessionToSaveRef.current.set(session.id, session);
    return enqueueSessionSave(session.id, async () => {
      const latest = latestSessionToSaveRef.current.get(session.id);
      if (!latest) return;
      latestSessionToSaveRef.current.delete(session.id);
      await saveSessionNow(latest);
    });
  }, [enqueueSessionSave, saveSessionNow]);

  /** Saves a few top-level fields (rename, favorite) without sending the whole session. */
  const patchSessionFields = useCallback((sessionId: string, fields: Record<string, unknown>) => enqueueSessionSave(sessionId, async () => {
    const baseline = sessionBaselinesRef.current.get(sessionId);
    if (baseline) {
      const revision = await patchSessionDelta(sessionId, fields, baseline.revision);
      if (revision !== null) {
        sessionBaselinesRef.current.set(sessionId, { ...baseline, revision, header: { ...baseline.header, ...fields } });
        return;
      }
      sessionBaselinesRef.current.delete(sessionId);
    }
    await fetch('/api/sessions', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...fields, id: sessionId }) });
  }), [enqueueSessionSave, patchSessionDelta]);

  // Ref para acceder a la sesión actual desde el listener de teclado
  const pendingSessionRef = useRef<any>(null);
  // Chats deleted in this tab: a job still finishing for one of them must not bring it back.
  const deletedSessionIdsRef = useRef<Set<string>>(new Set());

  // Solo guardar checkpoints referenciados en el chatThread (evita acumular cientos de copias)
  const pruneCheckpoints = useCallback((cps: Checkpoint[], thread: typeof chatThread) => {
    const referencedIds = new Set(
      thread.flatMap(m => m.checkpoint?.id ? [m.checkpoint.id] : [])
    );
    return cps.filter(cp => referencedIds.has(cp.id));
  }, []);

  // Cach• de hashes de imágenes ya subidas al servidor en esta sesión del navegador
  // Evita reenviar la misma imagen base64 en cada auto-guardado
  const uploadedImageHashesRef = useRef<Set<string>>(new Set());

  // Auto-guardar sesión cuando cambia el hilo de chat (debounced 1.5s para no saturar disco)
  const saveSessionsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!currentSessionId || chatThread.length === 0) return;
    // Evitar setSessions durante streaming activo para prevenir cascadas de re-renders
    // que pueden exceder el límite de profundidad de actualizaciones de React.
    if (activeJobsRef.current.has(currentSessionId)) return;
    setSessions(prev => {
      const existing = prev.find(s => s.id === currentSessionId);
      const restoredActivity = restoringSessionActivityRef.current?.id === currentSessionId
        ? restoringSessionActivityRef.current
        : null;
      const session: ChatSession = {
        id: currentSessionId,
        title: existing?.isRenamed ? existing.title : smartSessionTitle(chatThread),
        isRenamed: existing?.isRenamed,
        docTitle: getDocTitle(result?.blocks ?? []),
        createdAt: existing?.createdAt ?? Date.now(),
        lastMessageAt: resolveSessionLastMessageAt({
          previousLastMessageAt: existing?.lastMessageAt,
          previousMessageCount: existing?.chatThread?.length ?? existing?.messageCount ?? 0,
          nextMessageCount: chatThread.length,
          preservedLastMessageAt: restoredActivity?.lastMessageAt,
          preservedMessageCount: restoredActivity?.messageCount,
          now: Date.now(),
        }),
        blocks: result?.blocks ?? [],
        chatThread,
        canvasHistory: canvasHistory.slice(-20),
        canvasHistoryIndex: Math.min(canvasHistoryIndex, Math.max(0, Math.min(canvasHistory.length, 20) - 1)),
        comments,
        checkpoints: pruneCheckpoints(checkpoints, chatThread),
        citationStyle,
        documentFormat,
        apaPaperType,
        rawContent: content,
        favorite: existing?.favorite,
        folderId: existing ? existing.folderId : newSessionFolderRef.current.get(currentSessionId),
        claudeCodeSessionId: claudeCodeSessionId,
        codexSessionId: codexSessionId,
        documentAnalysis: analysisSessionIdRef.current === currentSessionId ? savedDocumentAnalysis : existing?.documentAnalysis,
        totalCost: Math.max(
          existing?.totalCost ?? 0,
          chatThread.reduce((sum, msg) => sum + (msg.costInfo?.totalCost ?? 0), 0)
        ),
      };
      const idx = prev.findIndex(s => s.id === currentSessionId);
      const updated = idx >= 0
        ? prev.map(s => s.id === currentSessionId ? session : s)
        : [session, ...prev];
      pendingSessionRef.current = session;
      if (saveSessionsTimerRef.current) clearTimeout(saveSessionsTimerRef.current);
      saveSessionsTimerRef.current = setTimeout(() => persistSession(session), 1500);
      if (restoredActivity && chatThread.length > restoredActivity.messageCount) {
        restoringSessionActivityRef.current = null;
      }
      return updated;
    });
  }, [chatThread, result, currentSessionId, canvasHistory, canvasHistoryIndex, comments, content, checkpoints, citationStyle, documentFormat, apaPaperType, claudeCodeSessionId, codexSessionId, savedDocumentAnalysis, persistSession, pruneCheckpoints]);

  // Ctrl+S / Cmd+S • guardar inmediatamente sin esperar el debounce
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (!pendingSessionRef.current) return;
        if (saveSessionsTimerRef.current) {
          clearTimeout(saveSessionsTimerRef.current);
          saveSessionsTimerRef.current = null;
        }
        persistSession(pendingSessionRef.current);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [persistSession]);

  // • Trabajos en segundo plano •
  // Each chat turn is a server job tied to its session. While the session is on screen the job
  // writes to React state; otherwise it writes to a snapshot in backgroundSessionsRef that is
  // saved to disk, so switching chats, starting another one or reloading never loses the answer.
  const pendingBackgroundOpsRef = useRef<Map<string, Array<(session: ChatSession) => ChatSession>>>(new Map());
  // True once the server's job list is known: before that a "thinking" placeholder may still be live.
  const chatJobsLoadedRef = useRef(false);

  const setJobStatus = useCallback((sessionId: string, status: SessionJobStatus | null) => {
    setSessionJobStatus(prev => {
      if ((prev[sessionId] ?? null) === status) return prev;
      const next = { ...prev };
      if (status) next[sessionId] = status;
      else delete next[sessionId];
      try {
        const unseen = Object.fromEntries(Object.entries(next).filter(([, value]) => value !== 'running'));
        localStorage.setItem(UNSEEN_JOB_STATUS_STORAGE_KEY, JSON.stringify(unseen));
      } catch { /* ignore */ }
      return next;
    });
  }, []);

  useEffect(() => {
    try {
      const unseen = JSON.parse(localStorage.getItem(UNSEEN_JOB_STATUS_STORAGE_KEY) ?? '{}') as Record<string, SessionJobStatus>;
      setSessionJobStatus(prev => ({ ...unseen, ...prev }));
    } catch { /* ignore */ }
  }, []);

  const persistBackgroundSession = useCallback((sessionId: string, delayMs = 1500): Promise<void> => {
    const timers = backgroundPersistTimersRef.current;
    const pending = timers.get(sessionId);
    if (pending) clearTimeout(pending);
    timers.delete(sessionId);
    const flush = async () => {
      timers.delete(sessionId);
      const snapshot = backgroundSessionsRef.current.get(sessionId);
      if (!snapshot) return;
      const record = toPersistedSession(snapshot);
      setSessions(prev => upsertSessionEntry(prev, record));
      await persistSession(record);
    };
    if (delayMs <= 0) return flush();
    timers.set(sessionId, setTimeout(() => { void flush(); }, delayMs));
    return Promise.resolve();
  }, [persistSession]);

  /** Applies a change to a session that is not on screen (queued until its snapshot exists). */
  const updateBackgroundSession = useCallback((sessionId: string, op: (session: ChatSession) => ChatSession) => {
    const current = backgroundSessionsRef.current.get(sessionId);
    if (!current) {
      const queue = pendingBackgroundOpsRef.current.get(sessionId) ?? [];
      queue.push(op);
      pendingBackgroundOpsRef.current.set(sessionId, queue);
      return;
    }
    backgroundSessionsRef.current.set(sessionId, op(current));
    void persistBackgroundSession(sessionId);
  }, [persistBackgroundSession]);

  const installBackgroundSession = useCallback((sessionId: string, snapshot: ChatSession) => {
    let next = snapshot;
    for (const op of pendingBackgroundOpsRef.current.get(sessionId) ?? []) next = op(next);
    pendingBackgroundOpsRef.current.delete(sessionId);
    backgroundSessionsRef.current.set(sessionId, next);
    void persistBackgroundSession(sessionId);
  }, [persistBackgroundSession]);

  // Latest render values, read when the visible session moves to the background.
  const liveSessionStateRef = useRef<{
    sessions: ChatSession[];
    checkpoints: Checkpoint[];
    citationStyle: CitationStyle;
    documentFormat: DocumentFormat;
    apaPaperType: ApaPaperType;
    content: string;
    claudeCodeSessionId?: string;
    codexSessionId?: string;
    documentAnalysis?: SavedDocumentAnalysis;
  } | null>(null);

  const captureVisibleSession = (sessionId: string, chatThreadValue: ChatMessage[]): ChatSession => {
    const live = liveSessionStateRef.current;
    const existing = live?.sessions.find(s => s.id === sessionId);
    const revisions = canvasHistoryRef.current;
    const index = canvasHistoryIndexRef.current;
    return {
      id: sessionId,
      title: existing?.title ?? 'Nueva sesión',
      isRenamed: existing?.isRenamed,
      favorite: existing?.favorite,
      folderId: existing ? existing.folderId : newSessionFolderRef.current.get(sessionId),
      docTitle: existing?.docTitle ?? 'Sin documento',
      createdAt: existing?.createdAt ?? Date.now(),
      lastMessageAt: existing?.lastMessageAt ?? Date.now(),
      blocks: index >= 0 && revisions[index] ? cloneBlocks(revisions[index].blocks) : [],
      chatThread: chatThreadValue,
      canvasHistory: revisions,
      canvasHistoryIndex: index,
      comments: commentsRef.current,
      checkpoints: live?.checkpoints ?? [],
      citationStyle: live?.citationStyle,
      documentFormat: live?.documentFormat,
      apaPaperType: live?.apaPaperType,
      rawContent: live?.content,
      claudeCodeSessionId: live?.claudeCodeSessionId,
      codexSessionId: live?.codexSessionId,
      documentAnalysis: live?.documentAnalysis,
      totalCost: existing?.totalCost,
    };
  };

  /**
   * Before another session takes the screen: if the visible one has a running job, its state moves
   * to the background store. The thread is read inside a state updater so stream updates still
   * queued for it are included; anything arriving meanwhile waits in the pending queue.
   */
  const moveVisibleSessionToBackground = () => {
    const sessionId = currentSessionIdRef.current;
    if (!activeJobsRef.current.has(sessionId)) return;
    if (!pendingBackgroundOpsRef.current.has(sessionId)) pendingBackgroundOpsRef.current.set(sessionId, []);
    // Canvas and comments live in refs that the next session overwrites right away: read them now.
    const snapshot = captureVisibleSession(sessionId, []);
    let installed = false;
    setChatthread(prev => {
      // Updaters may run twice (Strict Mode), and the session may be back on screen already.
      if (!installed && currentSessionIdRef.current !== sessionId) {
        installed = true;
        installBackgroundSession(sessionId, { ...snapshot, chatThread: prev });
      }
      return prev;
    });
  };

  const switchVisibleSession = (sessionId: string) => {
    currentSessionIdRef.current = sessionId;
    setCurrentSessionId(sessionId);
  };

  const createNewSession = (keepBlocks: boolean) => {
    const folderId = keepBlocks ? sessions.find(s => s.id === currentSessionIdRef.current)?.folderId : null;
    const sessionId = generateId();
    if (folderId) newSessionFolderRef.current.set(sessionId, folderId);
    // «Mismo doc» continúa sobre el mismo documento: su análisis inteligente sigue siendo válido.
    if (keepBlocks && savedDocumentAnalysis) analysisToRestoreRef.current = { sessionId, saved: savedDocumentAnalysis };
    moveVisibleSessionToBackground();
    switchVisibleSession(sessionId);
    setChatthread([]);
    setClaudeCodeSessionId(undefined);
    setCodexSessionId(undefined);
    chatInputAreaRef.current?.setValue('');
    if (!keepBlocks) {
      syncCanvasHistoryState([], -1);
      setContent('');
    } else {
      resetCanvasHistory(result?.blocks ?? [], comments, 'import', 'Documento base de la nueva sesión');
    }
    setChatView('chat');
  };

  /** Full saved session with its image references turned back into data URIs. */
  const loadFullSession = async (sessionId: string): Promise<ChatSession | null> => {
    let full: ChatSession | null = null;
    let revision: number | null = null;
    try {
      const res = await fetch(`/api/sessions?id=${encodeURIComponent(sessionId)}`);
      if (res.ok) {
        full = await res.json();
        const header = res.headers.get('X-Session-Revision');
        revision = header !== null && /^\d+$/.test(header) ? Number(header) : null;
      }
    } catch { /* sin conexión */ }
    if (!full) return null;

    // Rehydrate image references: __IMAGE_REF__{hash}__ • data URI
    // Step 1: collect all unique hashes
    const collectHashes = (obj: any, out: Set<string>) => {
      if (typeof obj === 'string') {
        const m = obj.match(/^__IMAGE_REF__([a-f0-9]{64})__$/);
        if (m) out.add(m[1]);
      } else if (Array.isArray(obj)) {
        obj.forEach(v => collectHashes(v, out));
      } else if (obj !== null && typeof obj === 'object') {
        Object.values(obj).forEach(v => collectHashes(v, out));
      }
    };
    const hashes = new Set<string>();
    collectHashes(full, hashes);
    // Step 2: fetch all unique images in parallel
    const imageCache: Record<string, string> = {};
    await Promise.all([...hashes].map(async hash => {
      try {
        const r = await fetch(`/api/images?hash=${hash}`);
        if (r.ok) {
          const { data, mimeType } = await r.json();
          imageCache[hash] = `data:${mimeType};base64,${data}`;
        }
      } catch { /* leave as ref */ }
    }));
    // Populate upload cache so extractImages won't re-upload these hashes
    hashes.forEach(h => uploadedImageHashesRef.current.add(h));
    // Step 3: synchronous replacement pass
    const rehydrateImages = (obj: any): any => {
      if (typeof obj === 'string') {
        const m = obj.match(/^__IMAGE_REF__([a-f0-9]{64})__$/);
        return (m && imageCache[m[1]]) ? imageCache[m[1]] : obj;
      }
      if (Array.isArray(obj)) return obj.map(rehydrateImages);
      if (obj !== null && typeof obj === 'object') {
        const out: any = {};
        for (const k of Object.keys(obj)) out[k] = rehydrateImages(obj[k]);
        return out;
      }
      return obj;
    };
    const rehydrated: ChatSession = rehydrateImages(full);
    // The loaded objects are what the server holds: later saves of this chat only send changes.
    if (revision !== null) {
      sessionBaselinesRef.current.set(sessionId, createSessionBaseline(rehydrated as any, rehydrated as any, checkpointContext(normalizeChatSession(rehydrated) as any), revision));
    } else {
      sessionBaselinesRef.current.delete(sessionId);
    }
    return rehydrated;
  };

  /** Shows a session on screen: chat, canvas history, comments and format. */
  const showSession = (full: ChatSession, fallback?: ChatSession) => {
    restoringSessionActivityRef.current = {
      id: full.id,
      lastMessageAt: full.lastMessageAt ?? fallback?.lastMessageAt,
      messageCount: full.chatThread?.length ?? fallback?.chatThread?.length ?? fallback?.messageCount ?? 0,
    };

    const restoredHistory = full.canvasHistory && full.canvasHistory.length > 0
      ? full.canvasHistory
      : (full.blocks && full.blocks.length > 0 ? [createCanvasRevision(full.blocks, full.comments || [], 'chat', 'Documento restaurado')] : []);
    const restoredIndex = restoredHistory.length === 0
      ? -1
      : Math.min(Math.max(full.canvasHistoryIndex ?? restoredHistory.length - 1, 0), restoredHistory.length - 1);

    const currentBlocks = restoredIndex >= 0 ? restoredHistory[restoredIndex].blocks : [];
    const restoredComments = remapCommentBlockIndices(full.comments ?? [], currentBlocks);

    const autoTitle = smartSessionTitle(full.chatThread ?? []);
    if (full.title && full.title !== autoTitle && full.title !== 'Nueva sesión') {
      full.isRenamed = true;
    }

    analysisToRestoreRef.current = { sessionId: full.id, saved: full.documentAnalysis };
    switchVisibleSession(full.id);
    setSessions(prev => prev.map(s => s.id === full.id ? { ...s, isRenamed: full.isRenamed } : s));
    setChatthread(full.chatThread ?? []);
    setClaudeCodeSessionId(full.claudeCodeSessionId);
    setCodexSessionId(full.codexSessionId);
    setDocumentFormat(normalizeDocumentFormat(full.documentFormat, full.citationStyle));
    setApaPaperType(normalizeApaPaperType(full.apaPaperType));
    syncCanvasHistoryState(restoredHistory, restoredIndex);
    setComments(restoredComments);
    commentsRef.current = restoredComments;
    setCheckpoints(full.checkpoints ?? []);
    setContent(full.rawContent ?? '');
    setChatView('chat');
    setIsChatOpen(true);
    setTimeout(scrollToBottom, 150);
  };

  const restoreSession = async (session: ChatSession) => {
    // The open chat is already the freshest copy of itself.
    if (session.id === currentSessionIdRef.current) {
      setIsChatOpen(true);
      return;
    }
    let full: ChatSession = backgroundSessionsRef.current.get(session.id)
      ?? await loadFullSession(session.id)
      ?? session;
    // A job may have written to the background copy while the saved one was loading.
    const background = backgroundSessionsRef.current.get(session.id);
    if (background) {
      full = background;
      backgroundSessionsRef.current.delete(session.id);
      const timer = backgroundPersistTimersRef.current.get(session.id);
      if (timer) clearTimeout(timer);
      backgroundPersistTimersRef.current.delete(session.id);
    } else if (chatJobsLoadedRef.current && !activeJobsRef.current.has(session.id) && isPendingAssistantMessage(full.chatThread?.[full.chatThread.length - 1])) {
      // Its job is gone (e.g. the server restarted): say so instead of thinking forever.
      const thread = [...full.chatThread];
      const last = thread[thread.length - 1];
      thread[thread.length - 1] = { ...last, content: '⚠️ El trabajo se interrumpió antes de terminar. Vuelve a enviar el mensaje.', thinkingStream: undefined };
      full = { ...full, chatThread: thread };
    }
    if (session.id === currentSessionIdRef.current) return;

    moveVisibleSessionToBackground();
    showSession(full, session);
    if (sessionJobStatus[session.id] !== 'running') setJobStatus(session.id, null);
  };

  const cancelSessionJob = (sessionId: string) => {
    const job = activeJobsRef.current.get(sessionId);
    if (!job) return;
    void fetch('/api/chat-jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel', id: job.jobId }),
    }).catch(() => { });
    job.abortController.abort();
  };

  const deleteSession = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    deletedSessionIdsRef.current.add(id);
    cancelSessionJob(id);
    backgroundSessionsRef.current.delete(id);
    pendingBackgroundOpsRef.current.delete(id);
    const timer = backgroundPersistTimersRef.current.get(id);
    if (timer) clearTimeout(timer);
    backgroundPersistTimersRef.current.delete(id);
    setJobStatus(id, null);
    setSessions(prev => prev.filter(s => s.id !== id));
    sessionBaselinesRef.current.delete(id);
    latestSessionToSaveRef.current.delete(id);
    if (id === currentSessionIdRef.current) {
      // The deleted chat must not stay on screen, nor be saved again by a pending auto-save.
      if (pendingSessionRef.current?.id === id) {
        if (saveSessionsTimerRef.current) clearTimeout(saveSessionsTimerRef.current);
        saveSessionsTimerRef.current = null;
        pendingSessionRef.current = null;
      }
      activeJobsRef.current.delete(id);
      createNewSession(false);
    }
    // Behind any save already in flight, so that save cannot bring the chat back.
    void enqueueSessionSave(id, async () => {
      await fetch(`/api/sessions?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    });
  };

  const toggleFavorite = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setHistoryMenuSessionId(null);
    const session = sessions.find(s => s.id === id);
    if (!session) return;
    const favorite = !session.favorite;
    setSessions(prev => prev.map(s => s.id === id ? { ...s, favorite } : s));
    void patchSessionFields(id, { favorite });
  };

  const renameSession = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setHistoryMenuSessionId(null);
    const session = sessions.find(s => s.id === id);
    if (!session) return;
    const currentTitle = repairVisibleText(session.title);
    const nextTitle = window.prompt('Nuevo nombre del chat', currentTitle)?.trim();
    if (!nextTitle || nextTitle === currentTitle) return;

    setSessions(prev => prev.map(s => s.id === id ? { ...s, title: nextTitle, isRenamed: true } : s));
    void patchSessionFields(id, { title: nextTitle, isRenamed: true });
    setHistoryMenuSessionId(null);
  };

  const saveSessionFolders = (next: SidebarFolder[]) => {
    setSessionFolders(next);
    void fetch('/api/session-folders', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    }).catch(() => { });
  };

  const promptFolderName = (currentName = '') => {
    const name = window.prompt(currentName ? 'Nuevo nombre de la carpeta' : 'Nombre de la carpeta', currentName)?.trim().slice(0, 80);
    return name && name !== currentName ? name : null;
  };

  /** Creates a folder from a prompt; answers its id, or null when cancelled. */
  const createSessionFolder = (): string | null => {
    const name = promptFolderName();
    if (!name) return null;
    const folder: SidebarFolder = { id: `folder_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, name, createdAt: Date.now() };
    saveSessionFolders([...sessionFolders, folder]);
    return folder.id;
  };

  const renameSessionFolder = (folderId: string) => {
    const folder = sessionFolders.find(f => f.id === folderId);
    const name = folder && promptFolderName(folder.name);
    if (!name) return;
    saveSessionFolders(sessionFolders.map(f => f.id === folderId ? { ...f, name } : f));
  };

  const togglePinSessionFolder = (folderId: string) => {
    saveSessionFolders(sessionFolders.map(f => f.id === folderId ? { ...f, pinned: !f.pinned } : f));
  };

  const moveSessionToFolder = (sessionId: string, folderId: string | null) => {
    setHistoryMenuSessionId(null);
    const session = sessions.find(s => s.id === sessionId);
    if (!session || (session.folderId ?? null) === folderId) return;
    setSessions(prev => prev.map(s => s.id === sessionId ? { ...s, folderId } : s));
    updateBackgroundSession(sessionId, s => ({ ...s, folderId }));
    void patchSessionFields(sessionId, { folderId });
  };

  const deleteSessionFolder = (folderId: string) => {
    const folder = sessionFolders.find(f => f.id === folderId);
    if (!folder || !window.confirm(`¿Borrar la carpeta "${folder.name}"? Sus chats no se borran: vuelven a la lista de chats.`)) return;
    for (const session of sessions) {
      if (session.folderId === folderId) moveSessionToFolder(session.id, null);
    }
    saveSessionFolders(sessionFolders.filter(f => f.id !== folderId));
  };

  const handleChatScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const target = event.currentTarget;
    chatAutoScrollRef.current = target.scrollHeight - target.scrollTop - target.clientHeight < 80;
  };

  const scrollToBottom = (force = false) => {
    if (!force && !chatAutoScrollRef.current) return;
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    if (isChatOpen) setTimeout(() => scrollToBottom(true), 150);
  }, [isChatOpen]);

  // • Lógica de Comentarios •
  const handleSelectComment = (comment: Comment) => {
    // Si ya está seleccionado, lo deseleccionamos (toggle)
    if (selectedCommentId === comment.id) {
      setSelectedCommentId(null);
      setCanvasSelection(null);
      return;
    }

    // No toca highlightedBlocks • ese estado es exclusivo para resaltar cambios del AI
    setSelectedCommentId(comment.id);
    setCanvasSelection({
      blockIndices: comment.blockIndices,
      selectedText: comment.selection,
    });

    // Scroll robusto con reintento si el elemento aún no está en el DOM
    const tryScroll = (attempts = 0) => {
      const element = document.getElementById(`block-${comment.blockIndices[0]}`);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else if (attempts < 5) {
        setTimeout(() => tryScroll(attempts + 1), 100);
      }
    };
    tryScroll();
  };

  /** «Ver cambios» de un mensaje: vuelve a resaltar en el documento los bloques que esa respuesta cambió. */
  const showDocumentChanges = (changes: DocumentChanges): number => {
    const { changed, prevTexts } = resolveDocumentChanges(result?.blocks ?? [], changes);
    setHighlightedBlocks(changed);
    setChangedBlockTexts(prevTexts);
    if (changed.size > 0) {
      const first = Math.min(...changed);
      const tryScroll = (attempts = 0) => {
        const element = document.getElementById(`block-${first}`);
        if (element) element.scrollIntoView({ behavior: 'smooth', block: 'center' });
        else if (attempts < 5) setTimeout(() => tryScroll(attempts + 1), 100);
      };
      tryScroll();
    }
    return changed.size;
  };

  const handleSolveComment = (comment: Comment) => {
    solvingCommentRef.current = comment;
    relatedCommentsCacheRef.current = findRelatedComments(comment, comments) as Comment[];
    const promptMsg = `Tengo este comentario (id ${comment.id}): "${comment.text}" sobre el texto seleccionado: "${comment.selection}". ¿Puedes ayudarme a solucionarlo respetando el formato del documento?`;
    chatInputAreaRef.current?.setValue(promptMsg);
    setCanvasSelection({
      blockIndices: comment.blockIndices,
      selectedText: comment.selection,
    });
    setIsChatOpen(true);
    setChatView('chat');
    setTimeout(() => {
      handleChatSubmit(promptMsg);
    }, 100);
  };

  const handleCompleteComment = (comment: Comment) => {
    setComments(prev => prev.map(c => c.id === comment.id ? { ...c, status: 'completed' } : c));
  };
  const handleDeleteComment = (comment: Comment) => {
    setComments(prev => prev.filter(c => c.id !== comment.id));
    if (selectedCommentId === comment.id) {
      setSelectedCommentId(null);
      setCanvasSelection(null);
    }
  };
  const cycleIndex = (current: number, length: number, dir: 1 | -1) =>
    current >= 0 ? (current + dir + length) % length : (dir === 1 ? 0 : length - 1);
  const focusReferenceWarning = (dir: 1 | -1) => {
    if (referenceWarningBlocks.length === 0) return;
    const nextIndex = cycleIndex(selectedReferenceWarningIndex, referenceWarningBlocks.length, dir);
    const nextBlockIndex = referenceWarningBlocks[nextIndex].index;
    setFocusedReferenceWarningBlockIndex(nextBlockIndex);
    setSelectedCommentId(null);
    setCanvasSelection(null);
    requestAnimationFrame(() => {
      const element = document.getElementById(`block-${nextBlockIndex}`);
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };
  const focusPlaceholder = (dir: 1 | -1) => {
    if (placeholderItems.length === 0) return;
    const nextIndex = cycleIndex(selectedPlaceholderIndex, placeholderItems.length, dir);
    const nextBlockIndex = placeholderItems[nextIndex].blockIndex;
    setFocusedPlaceholderIndex(nextIndex);
    setSelectedCommentId(null);
    setCanvasSelection(null);
    requestAnimationFrame(() => {
      const element = document.getElementById(`block-${nextBlockIndex}`);
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };
  const focusPendingComment = (dir: 1 | -1) => {
    if (pendingComments.length === 0) return;
    handleSelectComment(pendingComments[cycleIndex(selectedPendingCommentIndex, pendingComments.length, dir)]);
  };

  // • Análisis inteligente •
  const buildSelectedModelFields = () => ({
    provider: aiProvider,
    ...readOfficialConfig(aiProvider),
    zaiEndpointId: aiProvider === 'zai' ? localStorage.getItem('apa-zai-endpoint') || 'zai-global' : undefined,
    apiKey: getEffectiveApiKeyForRequest(),
    githubToken: githubCopilotTokenInput.trim() || undefined,
    copilotModel: aiProvider === 'github-copilot' ? githubCopilotModel : undefined,
    copilotReasoningEffort: aiProvider === 'github-copilot'
      ? normalizeGitHubCopilotReasoningEffort(githubCopilotModel, githubCopilotReasoningEffort)
      : undefined,
    fallbackModels: aiProvider === 'gemini-cli'
      ? geminiCliFallbackModels
      : aiProvider === 'gemini-api'
        ? geminiApiFallbackModels
        : undefined,
    cliFallbackToApiEnabled: aiProvider === 'gemini-cli' ? cliFallbackToApiEnabled : undefined,
    claudeCodePath: aiProvider === 'claude-code' ? claudeCodePath.trim() || undefined : undefined,
    claudeCodeModel: aiProvider === 'claude-code' ? claudeCodeModel : undefined,
    zaiModels: aiProvider === 'zai' ? [zaiModel] : undefined,
    deepseekModel: aiProvider === 'deepseek' ? deepseekModel : undefined,
    ollamaBaseUrl: aiProvider === 'ollama' ? ollamaBaseUrl.trim() : undefined,
    ollamaModelId: aiProvider === 'ollama' ? ollamaModelInput.trim() : undefined,
    codexToken: aiProvider === 'openai-codex' ? (codexTokenInput.trim() || undefined) : undefined,
    codexModel: aiProvider === 'openai-codex' ? codexModelInput : undefined,
    codexReasoningEffort: aiProvider === 'openai-codex' ? codexReasoningEffort : undefined,
  });
  const selectedModelLabel = selectedProviderModel(aiProvider, buildSelectedModelFields());

  const getAnalysisBlocks = () => {
    if (result?.blocks?.length) {
      return result.blocks.map((block, index) => ({
        index,
        type: String(block.type ?? 'Paragraph'),
        text: String(block.text ?? ''),
        ...(isReferenceSemanticBlock(block) ? { isReference: true } : {}),
      }));
    }
    return content.split(/\n\s*\n/).map((text, index) => ({ index, type: 'Paragraph', text }));
  };

  const runDocumentAnalysis = async () => {
    analysisAbortRef.current?.abort();
    const controller = new AbortController();
    analysisAbortRef.current = controller;
    setIsAnalysisOpen(true);
    setFocusedFinding(null);
    setAnalysisStatus('loading');
    setAnalysisError(null);
    try {
      const response = await fetch('/api/analyze-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          blocks: getAnalysisBlocks(),
          citationStyle,
          documentFormat,
          ...buildSelectedModelFields(),
          // Step 2 of the reference check searches the web with the same access as the chat.
          ...readSearchConfig(aiProvider),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Error ${response.status}`);
      analysisSessionIdRef.current = currentSessionIdRef.current;
      setDocumentAnalysis(data as DocumentAnalysis);
      setFindingStates({});
      setAnalysisStatus('done');
    } catch (error) {
      if ((error as Error).name === 'AbortError') return;
      setAnalysisError((error as Error).message || 'Error desconocido.');
      setAnalysisStatus('error');
    } finally {
      if (analysisAbortRef.current === controller) analysisAbortRef.current = null;
    }
  };

  const cancelDocumentAnalysis = () => {
    analysisAbortRef.current?.abort();
    analysisAbortRef.current = null;
    setAnalysisStatus(documentAnalysis ? 'done' : 'idle');
  };

  const openDocumentAnalysis = () => {
    if (analysisStatus === 'idle' || analysisStatus === 'error') {
      void runDocumentAnalysis();
      return;
    }
    setIsAnalysisOpen(true);
  };

  const scrollToBlock = (blockIndex: number) => {
    requestAnimationFrame(() => {
      document.getElementById(`block-${blockIndex}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  const locateFinding = (finding: AnalysisFinding) => {
    if (finding.blockIndices.length === 0) return;
    setIsAnalysisOpen(false);
    setSelectedCommentId(null);
    setFocusedReferenceWarningBlockIndex(null);
    setFocusedFinding(finding);
    setCanvasSelection({ blockIndices: finding.blockIndices, selectedText: finding.excerpt });
    scrollToBlock(finding.blockIndices[0]);
  };

  const describeFinding = (finding: AnalysisFinding) => [
    `Problema: ${finding.title}`,
    finding.detail && `Detalle: ${finding.detail}`,
    finding.excerpt && `Fragmento: "${finding.excerpt}"`,
    finding.blockIndices.length > 0 && `Bloques: ${finding.blockIndices.join(', ')}`,
    finding.suggestion && `Cómo arreglarlo: ${finding.suggestion}`,
  ].filter(Boolean).join('\n');

  const sendFindingsToEditor = (findings: AnalysisFinding[]) => {
    if (findings.length === 0 || isChatting) return;
    const prompt = findings.length === 1
      ? `Corrige este problema detectado por el análisis inteligente del documento. Aplica solo esta corrección, sin alterar el resto del documento.\n\n${describeFinding(findings[0])}`
      : `Corrige estos ${findings.length} problemas detectados por el análisis inteligente del documento. Aplica solo estas correcciones, sin alterar el resto del documento.\n\n${findings.map((finding, i) => `${i + 1}.\n${describeFinding(finding)}`).join('\n\n')}`;
    const single = findings.length === 1 && findings[0].blockIndices.length > 0 ? findings[0] : null;
    setCanvasSelection(single ? { blockIndices: single.blockIndices, selectedText: single.excerpt } : null);
    setFindingStates(prev => ({ ...prev, ...Object.fromEntries(findings.map(finding => [finding.id, 'sent' as const])) }));
    setFocusedFinding(null);
    setIsAnalysisOpen(false);
    setIsChatOpen(true);
    setChatView('chat');
    setTimeout(() => { void handleChatSubmit(prompt, 'edit'); }, 100);
  };

  const commentFinding = (finding: AnalysisFinding) => {
    setComments(prev => [...prev, {
      id: generateId(),
      text: finding.suggestion ? `${finding.title}. ${finding.suggestion}` : finding.title,
      blockIndices: finding.blockIndices,
      selection: finding.excerpt,
      status: 'pending',
      author: 'Análisis IA',
      date: new Date().toISOString(),
    }]);
    setFindingStates(prev => ({ ...prev, [finding.id]: 'commented' }));
  };

  const dismissFinding = (finding: AnalysisFinding) => {
    setFindingStates(prev => ({ ...prev, [finding.id]: 'dismissed' }));
  };

  // El análisis pertenece a la sesión: al cambiar de sesión se carga el que tenga guardado.
  useEffect(() => {
    analysisAbortRef.current?.abort();
    analysisAbortRef.current = null;
    const pending = analysisToRestoreRef.current;
    const saved = pending?.sessionId === currentSessionId ? pending.saved : undefined;
    analysisToRestoreRef.current = null;
    analysisSessionIdRef.current = currentSessionId;
    setIsAnalysisOpen(false);
    setAnalysisStatus(saved?.analysis ? 'done' : 'idle');
    setDocumentAnalysis(saved?.analysis ?? null);
    setAnalysisError(null);
    setFindingStates(saved?.findingStates ?? {});
    setFocusedFinding(null);
  }, [currentSessionId]);

  // Resalta el fragmento del hallazgo enfocado. Se reaplica si el lienzo se vuelve a renderizar,
  // y reintenta mientras el bloque aún no esté en el DOM (scroll en curso o paginación).
  useEffect(() => {
    if (!focusedFinding?.excerpt) {
      clearAnalysisHighlight();
      return;
    }
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = () => {
      const ready = focusedFinding.blockIndices.some(index => document.getElementById(`block-${index}`));
      if (ready) {
        highlightExcerptInBlocks(focusedFinding.blockIndices, focusedFinding.excerpt);
      } else if (attempts++ < 10) {
        timer = setTimeout(apply, 120);
      }
    };
    apply();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [focusedFinding, result]);

  useEffect(() => clearAnalysisHighlight, []);

  const openAnalysisFindingCount = (documentAnalysis?.findings ?? []).filter(finding => !findingStates[finding.id]).length;
  // •

  const processDocxFile = async (file: File, mode: 'default' | 'embedded' | 'plain') => {
    setIsProcessing(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const url = mode === 'default' ? '/api/parse-document' : `/api/parse-document?mode=${mode}`;
      const response = await fetch(url, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) throw new Error('Failed to parse docx');

      const data = await response.json();
      setContent(data.text);
      // A Word file exported from this app may carry its document format (the SRS).
      if (data.documentFormat) setDocumentFormat(normalizeDocumentFormat(data.documentFormat));
      const importedComments: Comment[] = data.comments && Array.isArray(data.comments)
        ? data.comments.map((c: any, idx: number) => ({
          id: c.id || String(idx),
          text: c.text,
          blockIndices: c.blockIndices,
          selection: c.selection,
          status: c.status || 'pending',
          author: c.author || undefined,
          date: c.date || undefined,
        }))
        : [];
      setComments(importedComments);
      if (data.blocks && data.blocks.length > 0) {
        const blocksWithIds = embedCommentIdsInBlocks(data.blocks, importedComments);
        resetCanvasHistory(blocksWithIds, importedComments, 'import', 'Documento original importado');
        setIsEditorOpen(false);
      } else {
        syncCanvasHistoryState([], -1);
      }
    } catch (error) {
      console.error(error);
      alert('Error al leer el archivo Word.');
    } finally {
      setIsProcessing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleUploadModeChoice = async (mode: 'embedded' | 'plain') => {
    setShowUploadModeDialog(false);
    if (!uploadPendingFile) return;
    const file = uploadPendingFile;
    setUploadPendingFile(null);
    await processDocxFile(file, mode);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.type !== "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      alert("Por favor sube un archivo Word (.docx)");
      return;
    }

    // Detect if the file has embedded APA blocks (previously exported from this app)
    try {
      const detectFormData = new FormData();
      detectFormData.append('file', file);
      const detectRes = await fetch('/api/parse-document?mode=detect', {
        method: 'POST',
        body: detectFormData,
      });
      if (detectRes.ok) {
        const { hasEmbeddedBlocks, embeddedStale } = await detectRes.json();
        if (hasEmbeddedBlocks) {
          if (fileInputRef.current) fileInputRef.current.value = '';
          setUploadEmbeddedStale(embeddedStale === true);
          setUploadPendingFile(file);
          setShowUploadModeDialog(true);
          return;
        }
      }
    } catch {
      // If detection fails, fallóthrough to normal upload
    }

    await processDocxFile(file, 'default');
  };

  const handleApplyAPA = async () => {
    const currentBlocks = result?.blocks ?? [];
    const textToProcess = currentBlocks.length > 0
      ? extractTextFromBlocks(currentBlocks)
      : content.trim();
    if (currentBlocks.length === 0 && !textToProcess) return;
    setIsProcessing(true);
    setFormatIssues([]);
    setProgressStatus('Iniciando agentes...');

    const abortController = new AbortController();
    applyApaAbortControllerRef.current = abortController;

    try {
      const response = await fetch('/api/format-apa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortController.signal,
        body: JSON.stringify({
          text: textToProcess,
          // A structured document is the source of truth.  The plain-text
          // fallback is kept only for a genuinely unstructured input.  This
          // lets the model see and return TitlePage/Table/Figure/PageBreak,
          // IDs, comments, sourceIds and presentation metadata verbatim.
          blocks: currentBlocks.length > 0 ? currentBlocks : undefined,
          citationStyle,
          documentFormat,
          apaPaperType,
          provider: aiProvider,
          ...readOfficialConfig(aiProvider),
          zaiEndpointId: aiProvider === 'zai' ? localStorage.getItem('apa-zai-endpoint') || 'zai-global' : undefined,
          apiKey: getEffectiveApiKeyForRequest(),
          githubToken: githubCopilotTokenInput.trim() || undefined,
          copilotModel: aiProvider === 'github-copilot' ? githubCopilotModel : undefined,
          copilotReasoningEffort: aiProvider === 'github-copilot'
            ? normalizeGitHubCopilotReasoningEffort(githubCopilotModel, githubCopilotReasoningEffort)
            : undefined,
          fallbackModels: aiProvider === 'gemini-cli'
            ? geminiCliFallbackModels
            : aiProvider === 'gemini-api'
              ? geminiApiFallbackModels
              : undefined,
          webSearchPrimaryModel: aiProvider === 'gemini-cli'
            ? getGeminiCliPreferredWebSearchModel()
            : aiProvider === 'gemini-api'
              ? getGeminiApiPreferredWebSearchModel()
              : webSearchPrimaryModel,
          cliFallbackToApiEnabled: aiProvider === 'gemini-cli' ? cliFallbackToApiEnabled : undefined,
          claudeCodePath: aiProvider === 'claude-code' ? claudeCodePath.trim() || undefined : undefined,
          claudeCodeModel: aiProvider === 'claude-code' ? claudeCodeModel : undefined,
          zaiModels: aiProvider === 'zai' ? [zaiModel as any] : undefined,
          deepseekModel: aiProvider === 'deepseek' ? deepseekModel : undefined,
          chatMode,
          ollamaBaseUrl: aiProvider === 'ollama' ? ollamaBaseUrl.trim() : undefined,
          ollamaModelId: aiProvider === 'ollama' ? ollamaModelInput.trim() : undefined,
          ...readSearchConfig(aiProvider),
          codexToken: aiProvider === 'openai-codex' ? (codexTokenInput.trim() || undefined) : undefined,
          codexModel: aiProvider === 'openai-codex' ? codexModelInput : undefined,
          codexReasoningEffort: aiProvider === 'openai-codex' ? codexReasoningEffort : undefined,
          codexTextVerbosity: aiProvider === 'openai-codex' ? codexTextVerbosity : undefined,
          codexManagedWebSearchEnabled: aiProvider === 'openai-codex' ? (codexManagedWebSearchEnabled && !codexNativeWebSearchEnabled) : undefined,
          codexNativeWebSearchEnabled: aiProvider === 'openai-codex' ? codexNativeWebSearchEnabled : undefined,
          codexNativeWebSearchMode: aiProvider === 'openai-codex' ? codexNativeWebSearchMode : undefined,
          codexNativeWebSearchAllowedDomains: aiProvider === 'openai-codex' ? parseCodexAllowedDomainsInput(codexNativeWebSearchAllowedDomainsInput) : undefined,
          codexNativeWebSearchContextSize: aiProvider === 'openai-codex' ? codexNativeWebSearchContextSize : undefined,
          applyComments: autoStructureApplyComments && comments.filter(c => c.status === 'pending').length > 0,
          comments: autoStructureApplyComments ? comments.filter(c => c.status === 'pending').map(c => ({ id: c.id, text: c.text, selection: c.selection })) : undefined,
          disableEvaluator: economyMode ? true : !useEvaluator,
          disableEnrichment: economyMode ? true : !useCrossRef || aiProvider === 'zai',
          disableRefCorrection: economyMode ? true : !useRefCorrection,
          disableCitationCorrection: economyMode ? true : !useCitationCorrection,
          chunkSize: economyMode ? 5000 : autoStructureChunkSize,
        }),
      });

      if (!response.ok || !response.body) throw new Error('Error processing document');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const payload = JSON.parse(line.slice(6));
            if (payload.creditsExhausted) {
              notifyCreditsExhausted(payload);
            } else if (payload.error) {
              alert('Error del agente: ' + payload.error);
            } else if (payload.status) {
              setProgressStatus(payload.status);
            }
            if (payload.blocks) {
              const newBlocks = payload.blocks;
              if (Array.isArray(payload.issues)) setFormatIssues(payload.issues);
              setIsEditorOpen(false); // Auto-close editor on first result to show canvas
              const resolvedSet = new Set<string>(Array.isArray(payload.resolvedCommentIds) ? payload.resolvedCommentIds : []);

              // Calcular nuevos comentarios primero para incluirlos en el historial
              const updatedComments = syncCommentIndicesFromBlocks(comments, newBlocks).map(c =>
                resolvedSet.has(c.id) ? { ...c, status: 'completed' as const } : c
              );

              resetCanvasHistory(newBlocks, updatedComments, 'auto-structure', 'Documento autoestructurado');
              setComments(updatedComments);
            }
          } catch {
            // Ignore malformed lines
          }
        }
      }
    } catch (error: any) {
      console.error(error);
      if (error.name === 'AbortError') {
        setProgressStatus('Estructuración cancelada.');
      } else {
        alert('Hubo un error al procesar el documento.');
      }
    } finally {
      setIsProcessing(false);
      setProgressStatus('');
      applyApaAbortControllerRef.current = null;
    }
  };

  const handleChatPdfChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsLoadingAttachment(true);
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await fetch('/api/media', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) { alert(data.error ?? 'Error al leer el archivo.'); return; }
      setMediaAttachments(prev => [...prev, data.attachment]);
    } catch {
      alert('No se pudo procesar el archivo.');
    } finally {
      setIsLoadingAttachment(false);
      // reset input para permitir re-seleccionar el mismo archivo
      if (chatPdfRef.current) chatPdfRef.current.value = '';
    }
  };

  const handleChatImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;

    files.forEach(file => {
      const reader = new FileReader();
      reader.onload = (event) => {
        const result = event.target?.result as string;
        if (result) {
          const [meta, data] = result.split(',');
          const mimeType = meta.split(':')[1].split(';')[0];
          setChatImageAttachment(prev => [...prev, { name: file.name, data, mimeType }]);
        }
      };
      reader.readAsDataURL(file);
    });
    if (chatImageRef.current) chatImageRef.current.value = '';
  };

  const handleChatPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const addBlobAsAttachment = (blob: Blob, name?: string) => {
      const finalName = name || `imagen-pegada-${Date.now()}.png`;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const result = ev.target?.result as string;
        if (result) {
          const mimeType = blob.type || 'image/png';
          const data = result.split(',')[1];
          setChatImageAttachment(prev => [...prev, { name: finalName, data, mimeType }]);
        }
      };
      reader.readAsDataURL(blob);
    };

    // Solo interceptar si el portapapeles parece tener imagen (no solo texto plano)
    const syncTypes = Array.from(e.clipboardData?.types ?? []);
    const looksLikeImage = syncTypes.some(t => t.toLowerCase() === 'files' || t.startsWith('image/')) ||
      (syncTypes.includes('text/html') && !syncTypes.includes('text/plain')) ||
      syncTypes.some(t => t.startsWith('application/x-vnd.google'));

    if (!looksLikeImage) return; // dejar pasar texto normal

    const hasDirectImage = Array.from(e.clipboardData?.items ?? []).some(item => item.type.startsWith('image/')) || Array.from(e.clipboardData?.files ?? []).some(file => file.type.startsWith('image/'));
    if (hasDirectImage) {
      handleChatPasteFallback(e);
      return;
    }

    // Intentar navigator.clipboard.read() • accede a todos los formatos
    // incluyendo text/html e image/* que Chrome oculta en clipboardData de textarea
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      e.preventDefault();
      navigator.clipboard.read().then(async (clipItems) => {
        for (const clipItem of clipItems) {
          // 1. Imagen directa (screenshot, archivo de imagen)
          const imageType = clipItem.types.find(t => t.startsWith('image/'));
          if (imageType) {
            const blob = await clipItem.getType(imageType);
            addBlobAsAttachment(blob);
            return;
          }

          // 2. text/html con <img src> (gráfica de Google Forms/Sheets/Docs)
          if (clipItem.types.includes('text/html')) {
            const htmlBlob = await clipItem.getType('text/html');
            const html = await htmlBlob.text();
            // Intentar extraer imagen inline (data:image/...)
            const dataUriMatch = html.match(/src=["'](data:image\/[^"']+)["']/i);
            if (dataUriMatch) {
              const dataUri = dataUriMatch[1];
              const mimeType = dataUri.split(';')[0].split(':')[1];
              const base64 = dataUri.split(',')[1];
              if (base64) {
                const byteChars = atob(base64);
                const byteArr = new Uint8Array(byteChars.length);
                for (let i = 0; i < byteChars.length; i++) byteArr[i] = byteChars.charCodeAt(i);
                addBlobAsAttachment(new Blob([byteArr], { type: mimeType }));
                return;
              }
            }

            // Intentar extraer URL de imagen y proxearla
            const urlMatch = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
            if (urlMatch) {
              const imgUrl = urlMatch[1];
              try {
                const res = await fetch(`/api/image-proxy?url=${encodeURIComponent(imgUrl)}`);
                if (res.ok) {
                  const blob = await res.blob();
                  addBlobAsAttachment(blob);
                  return;
                }
              } catch { /* ignorar */ }
            }
          }
        }
      }).catch(() => {
        handleChatPasteFallback(e);
      });
      return;
    }

    // Fallback si clipboard.read no está disponible
    handleChatPasteFallback(e);
  };

  const handleChatPasteFallback = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const clipboardData = e.clipboardData;
    if (!clipboardData) return;

    const addFileAsAttachment = (file: File) => {
      const name = file.name && file.name !== 'image.png' ? file.name : `imagen-pegada-${Date.now()}.png`;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const result = ev.target?.result as string;
        if (result) {
          const [meta, data] = result.split(',');
          const mimeType = meta.split(':')[1].split(';')[0];
          setChatImageAttachment(prev => [...prev, { name, data, mimeType }]);
        }
      };
      reader.readAsDataURL(file);
    };

    const items = Array.from(clipboardData.items);

    const imageItem = items.find(item => item.type.startsWith('image/'));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) { e.preventDefault(); addFileAsAttachment(file); return; }
    }

    const imageFiles = items.filter(i => i.kind === 'file').map(i => i.getAsFile()).filter((f): f is File => f !== null && f.type.startsWith('image/'));
    if (imageFiles.length > 0) { e.preventDefault(); imageFiles.forEach(addFileAsAttachment); return; }

    const dtFiles = Array.from(clipboardData.files).filter(f => f.type.startsWith('image/'));
    if (dtFiles.length > 0) { e.preventDefault(); dtFiles.forEach(addFileAsAttachment); }
  };

  const findBlockElement = (node: Node | null): HTMLElement | null => {
    let el: HTMLElement | null = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
    while (el) {
      if (el.dataset?.blockIndex !== undefined) return el;
      el = el.parentElement;
    }
    return null;
  };

  const handleCanvasMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    const selectedText = range.toString().trim();
    if (!selectedText) return;
    const startEl = findBlockElement(range.startContainer);
    const endEl = findBlockElement(range.endContainer);
    if (!startEl || !endEl) return;
    const startIdx = parseInt(startEl.dataset.blockIndex ?? '-1');
    const endIdx = parseInt(endEl.dataset.blockIndex ?? '-1');
    if (startIdx < 0 || endIdx < 0) return;
    const min = Math.min(startIdx, endIdx);
    const max = Math.max(startIdx, endIdx);
    setCanvasSelection({
      blockIndices: Array.from({ length: max - min + 1 }, (_, k) => min + k),
      selectedText,
    });
  };

  /**
   * Reads a chat job's event stream and applies it to the job's own session, whether that session
   * is on screen or in the background. Re-attaches if the connection drops before the job ends.
   */
  const consumeChatJob = async ({
    ctx,
    jobId,
    previousBlocks,
    live,
    abortController,
    initialResponse,
  }: {
    ctx: ChatJobReplayContext;
    jobId: string;
    previousBlocks: any[];
    /** False when replaying a job after a reload: nothing is retried automatically. */
    live: boolean;
    abortController: AbortController;
    initialResponse?: Promise<Response>;
  }): Promise<{ failed: boolean }> => {
    const sid = ctx.sessionId;
    const userMsg = ctx.userMsg;
    const effectiveChatMode = ctx.chatMode;
    const isVisible = () => currentSessionIdRef.current === sid;
    const updateThread = (fn: (prev: ChatMessage[]) => ChatMessage[]) => {
      if (isVisible()) setChatthread(fn);
      else updateBackgroundSession(sid, session => ({ ...session, chatThread: fn(session.chatThread ?? []) }));
    };
    const scroll = () => { if (isVisible()) scrollToBottom(); };

    let failed = false;
    let jobEnded = false;
    let processedEvents = 0;
    let reconnects = 0;
    let streamedText = '';
    let finalExplanation = '';
    let thinkingText = '';
    let lastThinkingFlush = 0;
    let lastDeltaFlush = 0;
    // Trailing flushes for throttled stream updates (see the delta handlers).
    let pendingDeltaFlush: ReturnType<typeof setTimeout> | null = null;
    let pendingThinkingFlush: ReturnType<typeof setTimeout> | null = null;

    const handlePayload = (payload: any) => {
      if (payload.job_end) {
        jobEnded = true;
        if (payload.job_end === 'error') failed = true;
        return;
      }
      if (payload.cancelled) {
        failed = true;
        updateThread(prev => {
          const last = prev[prev.length - 1];
          if (!isPendingAssistantMessage(last)) return prev;
          const next = [...prev];
          next[next.length - 1] = { role: 'assistant', content: '• Generación cancelada.', thoughts: last.thoughts, jobId };
          return next;
        });
        return;
      }
      if (payload.error) failed = true;
      if (payload.llm_event?.type === 'media-job') {
        const job = payload.llm_event.job;
        updateThread(prev => prev.map((item, index) => index === prev.length - 1 ? { ...item, mediaJobs: [...new Map([...(item.mediaJobs || []), job].map(job => [job.id, job])).values()] } : item));
      }
      if (payload.llm_event?.type === 'project-activity') {
        const activity = payload.llm_event.activity;
        updateThread(prev => prev.map((item, index) => index === prev.length - 1 ? { ...item, projectActivity: [...(item.projectActivity || []), activity] } : item));
      }
      if (payload.llm_event?.type === 'sources') {
        const sources = payload.llm_event.sources.filter((source: any) => /^https?:\/\//.test(source.uri));
        updateThread(prev => prev.map((item, index) => index === prev.length - 1 ? { ...item, sources: [...new Map([...(item.sources || []), ...sources].map((source: any) => [source.uri, source])).values()] as any } : item));
      }

      if (payload.error === 'rate_limit') {
        // A couple of automatic retries; after that the limit is reported instead of looping.
        // Only the chat on screen retries by itself: a background or replayed one just reports it.
        if (!live || !isVisible() || rateLimitRetriesRef.current >= MAX_RATE_LIMIT_RETRIES) {
          rateLimitRetriesRef.current = 0;
          updateThread(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            next[next.length - 1] = { role: 'assistant', content: '⚠️ El proveedor sigue limitando las peticiones. Inténtalo de nuevo en unos minutos o cambia de modelo.', thoughts: last?.thoughts, jobId };
            return next;
          });
          return;
        }
        rateLimitRetriesRef.current += 1;
        const wait = payload.waitSeconds ?? 15;
        const countdownMsg = (sec: number) => `⏳ Límite de velocidad — reintentando en ${sec}s…`;
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = { role: 'assistant', content: countdownMsg(wait), thoughts: last?.thoughts, jobId };
          return next;
        });
        let remaining = wait;
        const countdownInterval = setInterval(() => {
          remaining--;
          if (remaining > 0) {
            updateThread(prev => {
              const next = [...prev];
              const last = next[next.length - 1];
              next[next.length - 1] = { role: 'assistant', content: countdownMsg(remaining), thoughts: last?.thoughts, jobId };
              return next;
            });
            return;
          }
          clearInterval(countdownInterval);
          if (!isVisible()) {
            updateThread(prev => {
              const next = [...prev];
              const last = next[next.length - 1];
              next[next.length - 1] = { role: 'assistant', content: '⚠️ El proveedor limitó las peticiones. Vuelve a enviar el mensaje.', thoughts: last?.thoughts, jobId };
              return next;
            });
            return;
          }
          // The retry sends the message again, so both the failed answer
          // and the message it answered leave the thread first.
          setChatthread(prev => {
            const next = [...prev];
            if (next.length > 0 && next[next.length - 1]?.role === 'assistant') {
              next.pop();
            }
            if (next.length > 0 && next[next.length - 1]?.role === 'user') {
              next.pop();
            }
            return next;
          });
          setTimeout(() => {
            if (isVisible()) handleSubmitRef.current(ctx.baseMsg || ctx.message);
          }, 300);
        }, 1000);
        return;
      }

      if (payload.error === 'timeout') {
        const msg = typeof payload.message === 'string'
          ? `⚠️ ${payload.message}`
          : '⚠️ La solicitud tardó demasiado. Intenta de nuevo o reduce el alcance del pedido.';
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = { role: 'assistant', content: msg, thoughts: last?.thoughts, jobId };
          return next;
        });
        return;
      }

      if (payload.error) {
        if (payload.creditsExhausted && live) notifyCreditsExhausted(payload);
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = { role: 'assistant', content: `⚠️ ${payload.error}`, thoughts: last?.thoughts, jobId };
          return next;
        });
        return;
      }

      if (payload.explanation && typeof payload.explanation === 'string') {
        finalExplanation = payload.explanation;
        rateLimitRetriesRef.current = 0;
      }

      // Pensamientos del agente (modo legado • acumulados)
      if (payload.thought && typeof payload.thought === 'string') {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant') {
            const steps = last.reasoningSteps ?? [];
            const maxStepIndex = steps.reduce((max, step) => Math.max(max, Number(step.stepIndex) || 0), 0);
            const thoughtStep: ReasoningStep = {
              phase: 'thought',
              stepIndex: maxStepIndex + 0.1,
              label: 'Pensamiento',
              detail: summarizeTimelineThought(payload.thought),
              fullText: payload.thought,
              status: 'completed',
              outcome: 'ok',
            };
            next[next.length - 1] = {
              ...last,
              thoughts: [...(last.thoughts || []), payload.thought],
              reasoningSteps: [...steps, thoughtStep],
            };
          }
          return next;
        });
        scroll();
      }

      // Pensamiento en streaming tiempo real (🤔 Thinking... estilo Claude Code)
      // Usa variable local + throttle para evitar saturar React con miles de updates por token
      if (payload.thinking_start) {
        thinkingText = '';
        lastThinkingFlush = 0;
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.role === 'assistant') {
            next[next.length - 1] = { ...last, thinkingStream: '' };
          }
          return next;
        });
      }
      if (payload.thinking_delta && typeof payload.thinking_delta === 'string') {
        thinkingText += payload.thinking_delta;
        const flushThinking = () => {
          const snap = thinkingText;
          if (!snap) return;
          lastThinkingFlush = performance.now();
          updateThread(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last?.role === 'assistant') {
              next[next.length - 1] = { ...last, thinkingStream: snap };
            }
            return next;
          });
          scroll();
        };
        if (performance.now() - lastThinkingFlush > 80) {
          flushThinking();
        } else if (!pendingThinkingFlush) {
          pendingThinkingFlush = setTimeout(() => {
            pendingThinkingFlush = null;
            flushThinking();
          }, 90);
        }
      }
      if (payload.thinking_end && typeof payload.thinking_end === 'string') {
        thinkingText = '';
        lastThinkingFlush = 0;
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.role === 'assistant') {
            const steps = last.reasoningSteps ?? [];
            const maxStepIndex = steps.reduce((max, step) => Math.max(max, Number(step.stepIndex) || 0), 0);
            const thoughtStep: ReasoningStep = {
              phase: 'thought',
              stepIndex: maxStepIndex + 0.1,
              label: 'Pensamiento',
              detail: summarizeTimelineThought(payload.thinking_end),
              fullText: payload.thinking_end,
              status: 'completed',
              outcome: 'ok',
            };
            next[next.length - 1] = {
              ...last,
              thinkingStream: undefined,
              thoughts: [...(last.thoughts || []), payload.thinking_end],
              reasoningSteps: [...steps, thoughtStep],
            };
          }
          return next;
        });
      }

      // Paso de razonamiento estructurado
      if (payload.reasoning_step) {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant') {
            const steps = last.reasoningSteps ?? [];
            const existingIdx = steps.findIndex(
              (s: ReasoningStep) => s.phase === payload.reasoning_step.phase && s.stepIndex === payload.reasoning_step.stepIndex
            );
            const newSteps: ReasoningStep[] = existingIdx >= 0
              ? [...steps.slice(0, existingIdx), payload.reasoning_step, ...steps.slice(existingIdx + 1)]
              : [...steps, payload.reasoning_step];
            next[next.length - 1] = { ...last, reasoningSteps: newSteps };
          }
          return next;
        });
        // The activity card grows with each step; keep it in view.
        scroll();
      }

      // El modelo declaró explícitamente que no hay cambios necesarios
      if (payload.plan_no_changes === true) {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant') {
            next[next.length - 1] = {
              ...last,
              planApproval: {
                ...(last.planApproval ?? { status: 'pending', originalUserRequest: userMsg }),
                noChangesNeeded: true,
              },
            };
          }
          return next;
        });
      }

      // Resultado de verificación
      if (payload.verification_result) {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant') {
            next[next.length - 1] = { ...last, verificationResult: payload.verification_result };
          }
          return next;
        });
      }

      // Costo de la solicitud
      if (payload.cost_info) {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant') {
            next[next.length - 1] = { ...last, costInfo: payload.cost_info };
          }
          return next;
        });
        // Acumular costo total en la sesión para que no se pierda al restaurar checkpoint
        setSessions(prev => prev.map(s => {
          if (s.id !== sid) return s;
          return { ...s, totalCost: (s.totalCost ?? 0) + payload.cost_info.totalCost };
        }));
        if (!isVisible()) {
          updateBackgroundSession(sid, session => ({ ...session, totalCost: (session.totalCost ?? 0) + payload.cost_info.totalCost }));
        }
      }

      // Guardar preferencias del usuario en memoria persistente (con categoría tipificada)
      if (Array.isArray(payload.memory_set) && payload.memory_set.length > 0) {
        try {
          const existing = JSON.parse(localStorage.getItem('apa-user-memory') ?? '[]');
          const updated = payload.memory_set.reduce(
            (acc: { key: string; value: string; updatedAt: number; category?: string }[], entry: { key: string; value: string; category?: string }) => {
              const cleaned = acc.filter((e) => e.key !== entry.key);
              // La categoría la declara el modelo (remember_preference); sin ella → 'preference'.
              const category = normalizeMemoryCategory(entry.category);
              return [...cleaned, { key: entry.key, value: entry.value, updatedAt: Date.now(), category }];
            },
            existing
          );
          localStorage.setItem('apa-user-memory', JSON.stringify(updated.slice(-50)));
        } catch { /* silencioso */ }
      }

      // El texto que el agente escribió antes de llamar herramientas pasa a la
      // línea de tiempo: se vacía el área de respuesta y vuelve el indicador.
      if (payload.delta_reset) {
        streamedText = '';
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.role === 'assistant') {
            next[next.length - 1] = { ...last, content: '__thinking__' };
          }
          return next;
        });
      }

      // Delta: texto en tiempo real desde el modelo
      // Usa throttle (50ms) para evitar miles de state updates por segundo
      if (payload.delta) {
        streamedText += payload.delta;
        const flushDelta = () => {
          const snap = streamedText;
          // A delta_reset may have moved the text to the timeline meanwhile.
          if (!snap) return;
          lastDeltaFlush = performance.now();
          updateThread(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            next[next.length - 1] = { ...last, role: 'assistant', content: snap };
            return next;
          });
          scroll();
        };
        if (performance.now() - lastDeltaFlush > 50) {
          flushDelta();
        } else if (!pendingDeltaFlush) {
          // Throttled: still paint the last chunk, or a pause leaves the text cut mid-sentence.
          pendingDeltaFlush = setTimeout(() => {
            pendingDeltaFlush = null;
            flushDelta();
          }, 60);
        }
      }

      // Estado de búsqueda web
      if (payload.status === 'searching') {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = {
            ...last,
            role: 'assistant',
            content: '__searching__',
            activityLabel: payload.webSearchSource === 'codex-native'
              ? 'Codex está buscando en la web...'
              : 'Buscando en internet...',
          };
          return next;
        });
      }

      // Volver a "pensando" cuando termina la búsqueda
      if (payload.status === 'thinking') {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.role === 'assistant' && last.content === '__searching__') {
            next[next.length - 1] = { ...last, content: '__thinking__', activityLabel: undefined };
          }
          return next;
        });
      }

      // Estado de verificación de links
      if (payload.status === 'verifying') {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = { ...last, role: 'assistant', content: '__verifying__' };
          return next;
        });
      }

      // Bloques finales • actualizar el documento (solo si blocks no es null)
      if (payload.blocks && Array.isArray(payload.blocks)) {
        // Resolver tokens de imagen que el servidor no haya podido resolver
        const newBlocks = resolveBlockImageTokens(payload.blocks, previousBlocks, live ? lastSentImagesRef.current : null);
        const summary = payload.explanation || finalExplanation || ctx.baseMsg || 'Cambio aplicado por el chat';
        // El id es identidad, no contenido: la primera edición le da id a todos los bloques y eso
        // no debe marcar el documento entero como modificado.
        const { changed, prevTexts } = diffBlocks(previousBlocks, newBlocks);
        if (changed.size > 0) {
          const documentChanges = recordDocumentChanges(newBlocks, changed, prevTexts);
          updateThread(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            if (last?.role === 'assistant') next[next.length - 1] = { ...last, documentChanges };
            return next;
          });
        }

        if (isVisible()) {
          if (changed.size > 0) {
            setHighlightedBlocks(changed);
            setChangedBlockTexts(prevTexts);
          }
          setIsEditorOpen(false);

          // Calcular el estado final de los comentarios para el historial
          const { comments: nextComments, resolved } = commentsAfterFinalBlocks(commentsRef.current, payload, ctx.solvingCommentId);
          pushCanvasRevision(newBlocks, summary, nextComments);
          setComments(nextComments);
          commentsRef.current = nextComments;

          if (Array.isArray(payload.resolvedCommentIds) && payload.resolvedCommentIds.length > 0) {
            setAutoResolvedIds(resolved);
            setTimeout(() => setAutoResolvedIds(new Set()), 3000);
          }
        } else {
          updateBackgroundSession(sid, session => {
            const { comments: nextComments } = commentsAfterFinalBlocks(session.comments ?? [], payload, ctx.solvingCommentId);
            return pushRevisionToSession(session, newBlocks, summary, nextComments);
          });
        }
        // La explicación final es el texto definitivo (ya limpio); reemplaza lo transmitido.
        if (payload.explanation) {
          updateThread(prev => {
            const next = [...prev];
            const last = next[next.length - 1];
            next[next.length - 1] = { ...last, role: 'assistant', content: payload.explanation };
            return next;
          });
          streamedText = '';
        }
      }

      if (!payload.blocks && Array.isArray(payload.newComments) && payload.newComments.length > 0) {
        const created = createAiComments(payload.newComments);
        if (isVisible()) setComments(prev => [...prev, ...created]);
        else updateBackgroundSession(sid, session => ({ ...session, comments: [...(session.comments ?? []), ...created] }));
      }

      if (!payload.blocks && Array.isArray(payload.editedComments) && payload.editedComments.length > 0) {
        if (isVisible()) setComments(prev => applyEditedComments(prev, payload.editedComments));
        else updateBackgroundSession(sid, session => ({ ...session, comments: applyEditedComments(session.comments ?? [], payload.editedComments) }));
      }

      if (!payload.blocks && payload.explanation) {
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = {
            ...last,
            role: 'assistant',
            content: payload.explanation,
            planApproval: effectiveChatMode === 'plan'
              ? { status: 'pending', originalUserRequest: userMsg, noChangesNeeded: last?.planApproval?.noChangesNeeded }
              : last?.planApproval,
          };
          return next;
        });
        streamedText = '';
      }

      // The turn stopped before finishing: keep what it did so «Continuar» can pick it up.
      if (payload.resume && typeof payload.resume.summary === 'string') {
        const resume = { summary: payload.resume.summary };
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.role === 'assistant') next[next.length - 1] = { ...last, resume };
          return next;
        });
      }

      if (payload.claude_session_id) {
        if (isVisible()) setClaudeCodeSessionId(payload.claude_session_id);
        else updateBackgroundSession(sid, session => ({ ...session, claudeCodeSessionId: payload.claude_session_id }));
      }
      if (payload.codex_session_id) {
        if (isVisible()) setCodexSessionId(payload.codex_session_id);
        else updateBackgroundSession(sid, session => ({ ...session, codexSessionId: payload.codex_session_id }));
      }
    };

    const markInterrupted = (content: string) => {
      failed = true;
      updateThread(prev => {
        const last = prev[prev.length - 1];
        if (!isPendingAssistantMessage(last)) return prev;
        const next = [...prev];
        next[next.length - 1] = { ...last, content, thinkingStream: undefined };
        return next;
      });
    };

    try {
      let pendingResponse = initialResponse;
      while (!jobEnded) {
        const response = await (pendingResponse ?? fetch(
          `/api/chat-jobs?id=${encodeURIComponent(jobId)}&from=${processedEvents}`,
          { signal: abortController.signal },
        ));
        pendingResponse = undefined;

        if (response.status === 404 && (processedEvents > 0 || !initialResponse)) {
          markInterrupted('⚠️ El trabajo se interrumpió antes de terminar (el servidor se reinició). Vuelve a enviar el mensaje.');
          break;
        }
        if (!response.ok || !response.body) {
          let detail = '';
          try {
            const text = await response.text();
            const dataLine = text.split('\n').find(line => line.startsWith('data: '));
            const rawPayload = dataLine ? dataLine.slice(6) : text;
            try {
              const parsed = JSON.parse(rawPayload);
              detail = String(parsed.message ?? parsed.error ?? text).trim();
            } catch {
              detail = text.trim();
            }
          } catch {
            detail = '';
          }
          throw new Error(detail || `Error HTTP ${response.status} en chat-edit`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            // One data line per job event: the count is where a re-attach resumes.
            processedEvents++;
            try {
              handlePayload(JSON.parse(line.slice(6)));
            } catch { /* ignorar líneas malformadas */ }
          }
        }

        if (jobEnded) break;
        // The connection closed before the job ended: re-attach where it left off.
        if (++reconnects > MAX_JOB_RECONNECTS) {
          markInterrupted('⚠️ Se perdió la conexión con el trabajo. Recarga la página para recuperarlo.');
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1000 * reconnects));
      }

      if (pendingDeltaFlush) clearTimeout(pendingDeltaFlush);
      if (pendingThinkingFlush) clearTimeout(pendingThinkingFlush);

      // Flush final: commitear cualquier delta de texto pendiente
      if (streamedText) {
        const pendingText = streamedText;
        streamedText = '';
        updateThread(prev => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant') {
            const next = [...prev];
            next[next.length - 1] = {
              ...last,
              content: pendingText || last.content,
              planApproval: effectiveChatMode === 'plan'
                ? { status: 'pending', originalUserRequest: userMsg, noChangesNeeded: last.planApproval?.noChangesNeeded }
                : last.planApproval,
            };
            return next;
          }
          return prev;
        });
      }

      // Flush final: commitear cualquier thinking delta pendiente
      if (thinkingText) {
        const pendingSnap = thinkingText;
        thinkingText = '';
        updateThread(prev => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant') {
            const next = [...prev];
            next[next.length - 1] = { ...last, thinkingStream: pendingSnap };
            return next;
          }
          return prev;
        });
      }

      // Si después de todo el stream el último mensaje quedó en estado thinking, poner fallback
      updateThread(prev => {
        const last = prev[prev.length - 1];
        if (isPendingAssistantMessage(last)) {
          const next = [...prev];
          next[next.length - 1] = {
            ...last,
            role: 'assistant',
            content: finalExplanation || 'No se aplicaron cambios visibles.',
            planApproval: effectiveChatMode === 'plan'
              ? { status: 'pending', originalUserRequest: userMsg, noChangesNeeded: last.planApproval?.noChangesNeeded }
              : last.planApproval,
          };
          return next;
        }
        return prev;
      });

      if (isVisible()) setTimeout(scrollToBottom, 100);
    } catch (error: any) {
      failed = true;
      if (pendingDeltaFlush) clearTimeout(pendingDeltaFlush);
      if (pendingThinkingFlush) clearTimeout(pendingThinkingFlush);
      if (error?.name === 'AbortError') {
        updateThread(prev => {
          const last = prev[prev.length - 1];
          if (isPendingAssistantMessage(last)) {
            const next = [...prev];
            next[next.length - 1] = { role: 'assistant', content: '• Generación cancelada.', thoughts: last.thoughts, jobId };
            return next;
          }
          return prev;
        });
      } else {
        console.warn('[chat-edit]', error?.message ?? error);
        const errorMessage = error?.message
          ? `Lo siento, hubo un error al procesar tu solicitud: ${error.message}`
          : 'Lo siento, hubo un error al procesar tu solicitud.';
        updateThread(prev => {
          const next = [...prev];
          const last = next[next.length - 1];
          next[next.length - 1] = { role: 'assistant', content: errorMessage, thoughts: last?.thoughts, jobId };
          return next;
        });
      }
    } finally {
      await finishChatJob(sid, jobId, failed);
    }
    return { failed };
  };

  /** Saves the session a job wrote to, marks its chat as finished and releases the server job. */
  const finishChatJob = async (sessionId: string, jobId: string, failed: boolean) => {
    if (activeJobsRef.current.get(sessionId)?.jobId === jobId) activeJobsRef.current.delete(sessionId);
    const acknowledge = () => fetch('/api/chat-jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ack', id: jobId }),
    }).catch(() => { });

    if (deletedSessionIdsRef.current.has(sessionId)) {
      void acknowledge();
      return;
    }

    if (currentSessionIdRef.current === sessionId) {
      setJobStatus(sessionId, null);
      // Forzar re-render para que el efecto de sesión guarde el estado final
      setChatthread(prev => [...prev]);
      // The autosave runs 1.5 s later; until then the job can still rebuild the turn.
      setTimeout(() => { void acknowledge(); }, 4000);
      return;
    }

    setJobStatus(sessionId, failed ? 'error' : 'done');
    const finishedSession = backgroundSessionsRef.current.get(sessionId);
    setFinishedJobNotice({
      sessionId,
      title: finishedSession?.isRenamed ? finishedSession.title : smartSessionTitle(finishedSession?.chatThread ?? []),
      failed,
    });
    if (backgroundSessionsRef.current.has(sessionId)) {
      await persistBackgroundSession(sessionId, 0);
      // Saved: the next time it opens, it comes from disk like any other chat.
      if (!activeJobsRef.current.has(sessionId) && currentSessionIdRef.current !== sessionId) {
        backgroundSessionsRef.current.delete(sessionId);
      }
    }
    void acknowledge();
  };

  /** Re-attaches to a job that was running when the page was reloaded. */
  const resumeChatJob = async (job: ServerChatJob) => {
    const ctx = job.context;
    if (!ctx?.sessionId || activeJobsRef.current.has(ctx.sessionId)) return;
    const abortController = new AbortController();
    activeJobsRef.current.set(ctx.sessionId, { jobId: job.id, abortController });
    if (job.status === 'running') setJobStatus(ctx.sessionId, 'running');

    const saved = await loadFullSession(ctx.sessionId);
    const thread = saved?.chatThread ?? [];
    const jobMessageIndex = thread.findIndex(message => message.jobId === job.id);
    // The answer was already saved and the chat moved on (or the chat is gone): nothing to rebuild.
    if (!saved || jobMessageIndex < 0 || jobMessageIndex !== thread.length - 1) {
      activeJobsRef.current.delete(ctx.sessionId);
      if (job.status === 'running') setJobStatus(ctx.sessionId, null);
      if (job.status !== 'running') {
        void fetch('/api/chat-jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'ack', id: job.id }),
        }).catch(() => { });
      }
      return;
    }

    // The replay rebuilds the whole answer, so it starts again from the placeholder.
    const replayThread = [...thread];
    replayThread[jobMessageIndex] = { role: 'assistant', content: '__thinking__', jobId: job.id };
    const session = normalizeChatSession({ ...saved, chatThread: replayThread });
    const history = session.canvasHistory ?? [];
    const index = session.canvasHistoryIndex ?? history.length - 1;
    const previousBlocks = index >= 0 && history[index] ? history[index].blocks : session.blocks ?? [];

    if (currentSessionIdRef.current === ctx.sessionId) {
      showSession(session);
    } else {
      installBackgroundSession(ctx.sessionId, { ...session, blocks: previousBlocks });
    }
    await consumeChatJob({ ctx, jobId: job.id, previousBlocks, live: false, abortController });
  };

  useEffect(() => {
    if (!finishedJobNotice) return;
    const timer = setTimeout(() => setFinishedJobNotice(null), 10000);
    return () => clearTimeout(timer);
  }, [finishedJobNotice]);

  // Al cargar: retomar los trabajos que seguían en el servidor (recarga de la página).
  useEffect(() => {
    let cancelled = false;
    fetch('/api/chat-jobs')
      .then(r => r.ok ? r.json() : [])
      .then((jobs: ServerChatJob[]) => {
        chatJobsLoadedRef.current = true;
        if (cancelled || !Array.isArray(jobs)) return;
        for (const job of jobs) void resumeChatJob(job);
      })
      .catch(() => { chatJobsLoadedRef.current = true; });
    return () => { cancelled = true; };
    // Solo al montar: resumeChatJob lee el estado vigente a través de refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleChatSubmit = async (
    message: string,
    modeOverride?: 'plan' | 'edit',
    approvedPlan?: { originalRequest: string; planText: string }
  ) => {
    const sessionId = currentSessionIdRef.current;
    if ((!message.trim() && !chatAttachment && !chatImageAttachment.length && !mediaAttachments.length) || isChatting || activeJobsRef.current.has(sessionId)) return;
    setPreparingSessionId(sessionId);
    let submittedAttachments = [...mediaAttachments];
    try {
      for (const image of chatImageAttachment) {
        const decoded = Uint8Array.from(atob(image.data), char => char.charCodeAt(0));
        submittedAttachments.push(await uploadMediaFile(new File([decoded], image.name, { type: image.mimeType })));
      }
      const preflight = await fetch('/api/media/validate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: aiProvider, ...readOfficialConfig(aiProvider), message, attachments: submittedAttachments, history: chatThread.map(toHistoryEntry), zaiModels: [zaiModel], zaiEndpointId: localStorage.getItem('apa-zai-endpoint') || 'zai-global', deepseekModel, codexModel: codexModelInput, copilotModel: githubCopilotModel, ollamaModelId: ollamaModelInput, ollamaBaseUrl, fallbackModels: aiProvider === 'gemini-cli' ? geminiCliFallbackModels : geminiApiFallbackModels }),
      });
      if (!preflight.ok) throw new Error((await preflight.json()).error);
    } catch (error) {
      setPreparingSessionId(null);
      chatInputAreaRef.current?.setValue(message);
      alert((error as Error).message);
      return;
    }
    // The user may have switched chats during the checks: the message belongs to the one it was typed in.
    if (currentSessionIdRef.current !== sessionId) {
      setPreparingSessionId(null);
      return;
    }

    const solvingComment = solvingCommentRef.current;
    const relatedComments = relatedCommentsCacheRef.current;
    solvingCommentRef.current = null;
    relatedCommentsCacheRef.current = [];

    const attachment = chatAttachment;
    const baseMsg = message.trim();
    const imageCount = chatImageAttachment.length;
    const userMsg = attachment
      ? `[PDF adjunto: "${attachment.name}"]

${attachment.text}${baseMsg ? `

${baseMsg}` : ''}`
      : baseMsg || (submittedAttachments.length ? 'Analiza los archivos adjuntos.' : imageCount > 0 ? 'Analiza las imágenes adjuntas.' : '');

    const capturedSelection = canvasSelection;
    const previousBlocks = result?.blocks ?? [];
    const effectiveChatMode = modeOverride ?? chatMode;
    const jobId = generateId();

    // Auto-checkpoint antes de cada mensaje del usuario (si hay documento)
    const startCheckpoint = result?.blocks?.length ? saveCheckpoint() : null;

    const displayMsg = attachment
      ? `• ${attachment.name}${baseMsg ? ` • ${baseMsg}` : ''}`
      : baseMsg;

    const userMessage: ChatMessage = {
      role: 'user',
      content: displayMsg,
      selectionPreview: capturedSelection?.selectedText,
      attachments: submittedAttachments.length ? submittedAttachments : undefined,
    };
    // Placeholder de pensando • se reemplaza con la respuesta animada
    const placeholder: ChatMessage = { role: 'assistant', content: '__thinking__', jobId };
    setChatthread(prev => [...prev, userMessage, placeholder]);

    // Captured reference to pass onto fetch before setting to null
    const imageToUpload = chatImageAttachment.length > 0 ? chatImageAttachment.map(({ data, mimeType }) => ({ data, mimeType })) : undefined;
    if (imageToUpload) lastSentImagesRef.current = imageToUpload; // guardar para resolución de tokens en el cliente

    setCanvasSelection(null);

    // Cancelar solo desconecta este cliente; el botón de detener además cancela el trabajo en el servidor.
    const abortController = new AbortController();
    activeJobsRef.current.set(sessionId, { jobId, abortController });
    setJobStatus(sessionId, 'running');
    setPreparingSessionId(null);

    chatAutoScrollRef.current = true;
    setTimeout(() => scrollToBottom(true), 0);

    // Guardar ya el inicio del turno: si se recarga la página, el trabajo se retoma desde aquí.
    const startThread = [...chatThread, ...(startCheckpoint ? [startCheckpoint.message] : []), userMessage, placeholder];
    const startRecord = toPersistedSession({
      ...captureVisibleSession(sessionId, startThread),
      checkpoints: [...checkpoints, ...(startCheckpoint ? [startCheckpoint.checkpoint] : [])],
      lastMessageAt: Date.now(),
    });
    setSessions(prev => upsertSessionEntry(prev, startRecord));
    void persistSession(startRecord);

    const ctx: ChatJobReplayContext = {
      sessionId,
      userMsg,
      baseMsg,
      message,
      chatMode: effectiveChatMode,
      solvingCommentId: solvingComment?.id,
    };

    const initialResponse = fetch('/api/chat-edit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: abortController.signal,
      body: JSON.stringify({
        jobId,
        sessionId,
        jobContext: ctx,
        blocks: result?.blocks ?? [],
        // Pending review comments: the agent reads them with read_comments.
        comments: commentsRef.current
          .filter(c => c.status === 'pending')
          .map(({ id, text, blockIndices, selection, author }) => ({ id, text, blockIndices, selection, author })),
        citationStyle,
        documentFormat,
        message: userMsg,
        history: chatThread.map(toHistoryEntry),
        attachments: submittedAttachments,
        provider: aiProvider,
        ...readOfficialConfig(aiProvider),
        zaiEndpointId: aiProvider === 'zai' ? localStorage.getItem('apa-zai-endpoint') || 'zai-global' : undefined,
        apiKey: getEffectiveApiKeyForRequest(),
        githubToken: githubCopilotTokenInput.trim() || undefined,
        copilotModel: aiProvider === 'github-copilot' ? githubCopilotModel : undefined,
        copilotReasoningEffort: aiProvider === 'github-copilot'
          ? normalizeGitHubCopilotReasoningEffort(githubCopilotModel, githubCopilotReasoningEffort)
          : undefined,
        fallbackModels: aiProvider === 'gemini-cli'
          ? geminiCliFallbackModels
          : aiProvider === 'gemini-api'
            ? geminiApiFallbackModels
            : undefined,
        webSearchPrimaryModel: aiProvider === 'gemini-cli'
          ? getGeminiCliPreferredWebSearchModel()
          : aiProvider === 'gemini-api'
            ? getGeminiApiPreferredWebSearchModel()
            : webSearchPrimaryModel,
        cliFallbackToApiEnabled: aiProvider === 'gemini-cli' ? cliFallbackToApiEnabled : undefined,
        claudeCodePath: aiProvider === 'claude-code' ? claudeCodePath.trim() || undefined : undefined,
        claudeCodeModel: aiProvider === 'claude-code' ? claudeCodeModel : undefined,
        claudeEffortLevel: aiProvider === 'claude-code' ? claudeEffortLevel : undefined,
        claudeCodeSessionId: aiProvider === 'claude-code' ? claudeCodeSessionId : undefined,
        codexSessionId: aiProvider === 'openai-codex' ? codexSessionId : undefined,
        zaiModels: aiProvider === 'zai' ? [zaiModel as any] : undefined,
        deepseekModel: aiProvider === 'deepseek' ? deepseekModel : undefined,
        chatMode: effectiveChatMode,
        approvedPlan,
        ollamaBaseUrl: aiProvider === 'ollama' ? ollamaBaseUrl.trim() : undefined,
        ollamaModelId: aiProvider === 'ollama' ? ollamaModelInput.trim() : undefined,
        ...readSearchConfig(aiProvider),
        codexToken: aiProvider === 'openai-codex' ? (codexTokenInput.trim() || undefined) : undefined,
        codexModel: aiProvider === 'openai-codex' ? codexModelInput : undefined,
        codexReasoningEffort: aiProvider === 'openai-codex' ? codexReasoningEffort : undefined,
        codexTextVerbosity: aiProvider === 'openai-codex' ? codexTextVerbosity : undefined,
        codexManagedWebSearchEnabled: aiProvider === 'openai-codex' ? (codexManagedWebSearchEnabled && !codexNativeWebSearchEnabled) : undefined,
        codexNativeWebSearchEnabled: aiProvider === 'openai-codex' ? codexNativeWebSearchEnabled : undefined,
        codexNativeWebSearchMode: aiProvider === 'openai-codex' ? codexNativeWebSearchMode : undefined,
        codexNativeWebSearchAllowedDomains: aiProvider === 'openai-codex' ? parseCodexAllowedDomainsInput(codexNativeWebSearchAllowedDomainsInput) : undefined,
        codexNativeWebSearchContextSize: aiProvider === 'openai-codex' ? codexNativeWebSearchContextSize : undefined,
        streaming: localStorage.getItem('apa-streaming') !== 'false',
        chatImage: [],
        selectionContext: capturedSelection ?? undefined,
        userMemory: (() => { try { return JSON.parse(localStorage.getItem('apa-user-memory') ?? '[]'); } catch { return []; } })(),
        solvingComment: solvingComment ?? undefined,
        relatedComments: relatedComments.length > 0 ? relatedComments : undefined,
        compressedComments: comments.filter(c => c.status === 'pending').map(c => ({ id: c.id, t: c.text.slice(0, 80), b: c.blockIndices })),
        disableEnrichment: economyMode ? true : !useCrossRef,
      }),
    });
    // Once the server holds the job, the attachments belong to it.
    initialResponse.then(response => {
      if (response.ok && currentSessionIdRef.current === sessionId) {
        setChatAttachment(null);
        setChatImageAttachment([]);
        setMediaAttachments([]);
      }
    }, () => { });

    const { failed } = await consumeChatJob({ ctx, jobId, previousBlocks, live: true, abortController, initialResponse });
    if (failed && currentSessionIdRef.current === sessionId && !chatInputValueRef.current.trim()) {
      chatInputAreaRef.current?.setValue(message);
    }
  };

  // Actualizar refs en cada render para que los callbacks estables siempre tengan el closure más reciente
  handleSubmitRef.current = handleChatSubmit;
  liveSessionStateRef.current = {
    sessions,
    checkpoints,
    citationStyle,
    documentFormat,
    apaPaperType,
    content,
    claudeCodeSessionId,
    codexSessionId,
    documentAnalysis: savedDocumentAnalysis,
  };

  const switchChatMode = useCallback((nextMode: 'plan' | 'edit') => {
    setChatMode(nextMode);
    if (typeof window !== 'undefined') {
      localStorage.setItem('apa-chat-mode', nextMode);
    }
  }, []);

  const handleApprovePlan = useCallback((messageIndex: number) => {
    const approvedMessage = chatThread[messageIndex];
    const isPendingPlan = approvedMessage?.role === 'assistant'
      && (
        approvedMessage.planApproval?.status === 'pending'
        || (!approvedMessage.planApproval
          && approvedMessage.taskPlan?.taskType === 'planning_edit')
      );
    if (!approvedMessage || approvedMessage.role !== 'assistant' || !isPendingPlan) return;
    const planText = approvedMessage.content;
    const previousUserMessage = [...chatThread.slice(0, messageIndex)].reverse().find(msg => msg.role === 'user')?.content ?? '';
    const originalRequest = approvedMessage.planApproval?.originalUserRequest ?? previousUserMessage;

    setChatthread(prev => prev.map((msg, idx) =>
      idx === messageIndex
        ? { ...msg, planApproval: { ...(msg.planApproval ?? { originalUserRequest: originalRequest }), status: 'approved' as const } }
        : msg
    ));
    switchChatMode('edit');
    handleSubmitRef.current('Ejecutar plan aprobado', 'edit', {
      originalRequest,
      planText,
    });
  }, [chatThread, switchChatMode]);

  /** Picks up an answer that stopped before finishing; its action summary travels in the history. */
  const handleContinueInterrupted = useCallback((messageIndex: number) => {
    const message = chatThread[messageIndex];
    if (message?.role !== 'assistant' || !message.resume || message.resume.continued) return;
    setChatthread(prev => prev.map((msg, idx) =>
      idx === messageIndex && msg.resume ? { ...msg, resume: { ...msg.resume, continued: true } } : msg
    ));
    switchChatMode('edit');
    handleSubmitRef.current(CONTINUE_PROMPT, 'edit');
  }, [chatThread, switchChatMode]);

  const handleRejectPlan = useCallback((messageIndex: number) => {
    setChatthread(prev => prev.map((msg, idx) =>
      idx === messageIndex && msg.role === 'assistant'
        ? { ...msg, planApproval: { ...(msg.planApproval ?? {}), status: 'rejected' as const } }
        : msg
    ));
  }, []);
  handlePasteRef.current = handleChatPaste;

  const handleEnhancePrompt = async (currentValue: string): Promise<string> => {
    try {
      const response = await fetch('/api/enhance-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: currentValue,
          documentFormat,
          citationStyle,
          history: chatThread.map(toHistoryEntry),
          provider: aiProvider,
          ...readOfficialConfig(aiProvider),
          zaiEndpointId: aiProvider === 'zai' ? localStorage.getItem('apa-zai-endpoint') || 'zai-global' : undefined,
          apiKey: aiProvider === 'gemini-api' ? apiKeyInput : aiProvider === 'zai' ? zaiApiKeyInput : aiProvider === 'deepseek' ? deepseekApiKeyInput : undefined,
          githubToken: githubCopilotTokenInput,
          copilotModel: githubCopilotModel,
          copilotReasoningEffort: githubCopilotReasoningEffort,
          fallbackModels: geminiCliFallbackModels,
          cliFallbackToApiEnabled: cliFallbackToApiEnabled,
          claudeCodePath: claudeCodePath,
          claudeCodeModel: claudeCodeModel,
          zaiModels: [zaiModel],
          codexToken: codexTokenInput,
          codexModel: codexModelInput,
          codexReasoningEffort: codexReasoningEffort,
          codexNativeWebSearchEnabled: aiProvider === 'openai-codex' ? codexNativeWebSearchEnabled : undefined,
          codexNativeWebSearchMode: aiProvider === 'openai-codex' ? codexNativeWebSearchMode : undefined,
          codexNativeWebSearchAllowedDomains: aiProvider === 'openai-codex' ? parseCodexAllowedDomainsInput(codexNativeWebSearchAllowedDomainsInput) : undefined,
          codexNativeWebSearchContextSize: aiProvider === 'openai-codex' ? codexNativeWebSearchContextSize : undefined,
          ollamaBaseUrl: ollamaBaseUrl,
          ollamaModelId: ollamaModelInput,
          deepseekModel: deepseekModel,
        }),
      });

      if (!response.ok) throw new Error('Error al mejorar el prompt');
      const data = await response.json();
      return data.enhancedPrompt || currentValue;
    } catch (err) {
      console.error(err);
      return currentValue;
    }
  };

  const handleDownloadDocx = async () => {
    if (!result?.blocks) return;

    try {
      const response = await fetch('/api/generate-docx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocks: withFigureFitScales(result.blocks, figureFitScalesRef.current), comments: comments.filter(c => c.status === 'pending'), citationStyle, documentFormat, apaPaperType }),
      });

      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        alert(describeDocxExportFailure(response.status, payload));
        return;
      }
      const issueCount = Number(response.headers.get('X-Format-Issue-Count') ?? '0');
      if (issueCount > 0) {
        setFormatIssues(prev => prev.length > 0 ? prev : [{
          code: 'DOCX_EXPORT_WARNINGS',
          severity: 'warning',
          message: `La exportación conserva ${issueCount} advertencia${issueCount === 1 ? '' : 's'} de conformidad.`,
          fixable: false,
        }]);
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Documento_${getDocumentFormatProfile(documentFormat).fileSuffix}_Estructurado.docx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (error) {
      console.error(error);
      alert('Error al generar el archivo DOCX.');
    }
  };

  // Deterministic starting point for an SRS: the complete template, no AI call.
  const handleCreateSrsTemplate = () => {
    if (result?.blocks?.length) return;
    resetCanvasHistory(buildSrsSkeleton(), [], 'auto-structure', 'Plantilla IEEE 830 (SRS)');
  };

  const renderBlock = (
    block: any,
    index: number,
    tableNum?: number,
    figureNum?: number,
    diffPrevText?: string,
  ) =>
    renderDocumentBlock({
      block,
      index,
      tableNum,
      figureNum,
      diffPrevText,
      citationStyle,
      documentFormat,
      apaPaperType,
      allBlocks: result?.blocks ?? [],
      blockHeights,
      figureImageHeights,
    });

  const hasGitHubCopilotSession = githubCopilotTokenInput.trim().length > 0 || githubCopilotAuthState?.status === 'authorized';
  const githubCopilotSessionTone = githubCopilotAuthState?.status === 'error'
    ? 'border-red-200 bg-red-50'
    : githubCopilotAuthState?.status === 'expired' || githubCopilotAuthState?.status === 'denied'
      ? 'border-amber-200 bg-amber-50'
      : hasGitHubCopilotSession
        ? 'border-emerald-200 bg-emerald-50'
        : 'border-neutral-200 bg-white';
  const githubCopilotSessionLabel = githubCopilotAuthState?.status === 'authorized'
    ? 'Sesión iniciada'
    : hasGitHubCopilotSession
      ? 'Token cargado'
      : githubCopilotAuthState?.status === 'authorizing'
        ? 'Esperando autorización'
        : 'Sin sesión';
  const githubCopilotSessionMessage = githubCopilotAuthState?.status === 'authorized'
    ? (githubCopilotAuthState.message ?? 'La sesión OAuth ya está activa para Copilot.')
    : hasGitHubCopilotSession
      ? 'Ya hay un token de GitHub cargado en la configuración. Puedes usar Copilot sin repetir el login.'
      : 'Obtiene un token OAuth compatible con el exchange de Copilot sin usar un PAT.';
  const citationStyleProfile = getCitationStyleProfile(citationStyle);
  const documentFormatProfile = getDocumentFormatProfile(documentFormat);
  const isSrsDocument = isSrsFormat(documentFormat);
  const referenceWarningBlocks = (result?.blocks ?? []).flatMap((block, index) => {
    if (!isReferenceSemanticBlock(block) || !block.metadata) return [];
    const warnings = getReferenceCanvasWarnings({ ...block.metadata, text: block.text }, citationStyle);
    return warnings.length > 0 ? [{ index, warnings }] : [];
  });
  const referenceWarningCount = referenceWarningBlocks.length;
  const documentStats = { words: 0, tables: 0, figures: 0, references: 0 };
  for (const block of result?.blocks ?? []) {
    documentStats.words += countWords(block?.text) + countWords(block?.metadata?.title) + countWords(block?.metadata?.note);
    if (block?.type === 'Table') documentStats.tables += 1;
    else if (block?.type === 'Figure') documentStats.figures += 1;
    if (isReferenceSemanticBlock(block)) documentStats.references += 1;
  }
  const selectedReferenceWarningIndex = referenceWarningBlocks.findIndex(item => item.index === focusedReferenceWarningBlockIndex);
  // `[Completar: …]` markers: the Canvas shows them as badges and lists them here instead of as prose.
  const placeholderItems: { blockIndex: number; detail: string }[] = [];
  {
    let section = '';
    (result?.blocks ?? []).forEach((block, blockIndex) => {
      if (/^Heading[1-5]$/.test(String(block?.type ?? ''))) section = String(block.text ?? '').trim();
      for (const hint of extractSrsPlaceholders(block?.text)) {
        const what = hint || 'dato por completar';
        placeholderItems.push({ blockIndex, detail: section ? `${section}: ${what}` : what });
      }
    });
  }
  const selectedPlaceholderIndex = focusedPlaceholderIndex !== null && focusedPlaceholderIndex < placeholderItems.length
    ? focusedPlaceholderIndex
    : -1;
  const focusedPlaceholderBlockIndex = selectedPlaceholderIndex >= 0 ? placeholderItems[selectedPlaceholderIndex].blockIndex : null;
  const pendingComments = comments.filter(comment => comment.status === 'pending');
  const pendingCommentsCount = pendingComments.length;
  const selectedPendingCommentIndex = pendingComments.findIndex(comment => comment.id === selectedCommentId);
  const hasDocumentContext = Boolean(result?.blocks?.length || content.trim());
  const emptyChatIntro = isSrsDocument
    ? (hasDocumentContext
      ? 'Puedo auditar la SRS (estructura, calidad y trazabilidad de requisitos), completar secciones pendientes y revisar citas APA 7 sin rehacer todo el documento.'
      : 'Puedo ayudarte a arrancar una especificación de requisitos IEEE 830 a partir de la plantilla completa, sin inventar requisitos ni datos.')
    : hasDocumentContext
      ? `Puedo auditar ${citationStyleProfile.label}, depurar referencias y corregir problemas concretos sin rehacer todo el documento.`
      : `Puedo ayudarte a arrancar un trabajo ${citationStyleProfile.label} desde cero con una estructura mas util que un prompt generico.`;
  const formatConversionSuggestion = citationStyle === 'apa7'
    ? {
      title: 'Convertir a IEEE',
      description: 'Cambia citas autor-fecha a [n] y numera referencias por primera aparicion.',
      prompt: 'Convierte el documento actual de APA 7 a IEEE. Cambia las citas intratextuales autor-fecha al formato numerico [n], numera y ordena las referencias por primera aparicion en el cuerpo, conserva la etiqueta bibliográfica elegida por el documento o declárala explícitamente con type:"ReferenceHeading"/metadata.role:"reference-heading", conserva el contenido academico y aplica los cambios directamente sobre el documento.',
    }
    : {
      title: 'Convertir a APA 7',
      description: 'Vuelve de citas [n] a autor-fecha y normaliza la lista de referencias.',
      prompt: 'Convierte el documento actual de IEEE a APA 7. Cambia las citas numericas [n] a citas autor-fecha APA 7, normaliza la lista final con un encabezado bibliográfico explícitamente declarado (type:"ReferenceHeading"/metadata.role:"reference-heading"), corrige puntuacion/capitalizacion/metadatos de referencias y aplica los cambios directamente sobre el documento.',
    };
  const hasSrsStructure = (result?.blocks ?? []).some(block => typeof block?.metadata?.srsSection === 'string');
  const srsChatSuggestions = hasDocumentContext
    ? [
      hasSrsStructure
        ? {
          title: 'Completar secciones pendientes',
          description: 'Rellena los marcadores [Completar] con la información disponible.',
          prompt: 'Revisa la SRS actual y completa solo las secciones que tienen marcadores [Completar] y para las que ya existe información en el documento o en esta conversación. Usa numeración automática (sin números en los títulos), no inventes requisitos ni datos y deja pendiente lo que falte.',
        }
        : {
          title: 'Reestructurar como SRS',
          description: 'Reorganiza el contenido actual en la plantilla IEEE 830 sin perder información.',
          prompt: 'Reestructura el documento actual como una especificación de requisitos de software IEEE 830 con la plantilla completa (portada, ficha del documento, contenido, secciones 1 a 5), conservando el contenido válido, sin inventar requisitos ni datos y marcando las secciones sin información.',
        },
      {
        title: 'Auditar la SRS',
        description: 'Revisa estructura, calidad de requisitos y consistencia.',
        prompt: 'Audita la SRS actual frente a la plantilla IEEE 830: secciones faltantes o fuera de orden, requisitos sin identificador, ambiguos o no verificables, duplicados y conflictos. Propón correcciones concretas sin reescribir todo el texto.',
      },
      {
        title: 'Revisar trazabilidad',
        description: 'Cruza objetivos, requisitos, casos de uso y pruebas.',
        prompt: 'Revisa la trazabilidad de la SRS: relaciona objetivos, requisitos funcionales y no funcionales, casos de uso y criterios de aceptación, e identifica requisitos huérfanos, referencias a requisitos inexistentes y prioridades inconsistentes.',
      },
      {
        title: 'Citas y referencias APA 7',
        description: 'Cruza las citas del texto con la lista de referencias.',
        prompt: 'Revisa si las citas del texto coinciden con la lista de referencias en APA 7. Identifica citas huérfanas, autores inconsistentes y años que no cuadran, y propón la corrección exacta sin tocar los identificadores de requisitos.',
      },
      {
        title: 'Resolver comentarios',
        description: 'Convierte observaciones del documento en cambios editables y concretos.',
        prompt: 'Revisa los comentarios pendientes del documento y propon cambios puntuales para resolverlos manteniendo la estructura de la SRS.',
      },
    ]
    : [
      {
        title: 'Crear plantilla SRS',
        description: 'Parte de la plantilla IEEE 830 completa (portada, ficha, contenido y secciones 1 a 5).',
        prompt: 'Crea una especificación de requisitos de software IEEE 830 con la plantilla completa y rellena solo las secciones para las que ya tengas información; deja el resto marcado como pendiente sin inventar requisitos ni datos.',
      },
      {
        title: 'Definir alcance y usuarios',
        description: 'Redacta propósito, alcance y características de los usuarios.',
        prompt: 'Ayúdame a redactar el propósito, el alcance del producto y las características de los usuarios de la SRS a partir de lo que te cuente del proyecto, sin inventar datos.',
      },
      {
        title: 'Redactar requisitos funcionales',
        description: 'Requisitos verificables con identificador, prioridad y fuente.',
        prompt: 'Ayúdame a redactar requisitos funcionales verificables (identificador RF-xx, nombre, tipo, fuente, prioridad y descripción con criterio de aceptación) a partir de mis ideas, usando la tabla de requisito de la plantilla.',
      },
      {
        title: 'Requisitos no funcionales',
        description: 'Rendimiento, seguridad, fiabilidad, disponibilidad y más, con valores medibles.',
        prompt: 'Ayúdame a redactar los requisitos no funcionales de la SRS (rendimiento, seguridad, fiabilidad, disponibilidad, mantenibilidad, portabilidad) con valores medibles, marcando como pendiente lo que no pueda definirse todavía.',
      },
      {
        title: 'Diseño del proyecto',
        description: 'Diseño dinámico, estático y GUI.',
        prompt: 'Ayúdame a describir el diseño del proyecto de la SRS: diseño dinámico (casos de uso, secuencia), estático (modelo de datos, clases, componentes) y de interfaz (GUI), indicando qué diagramas hacen falta.',
      },
    ];
  const standardChatSuggestions = hasDocumentContext
    ? [
      formatConversionSuggestion,
      {
        title: `Auditar ${citationStyleProfile.label}`,
        description: 'Detecta incumplimientos reales y prioriza que corregir primero.',
        prompt: `Audita el documento actual con enfoque ${citationStyleProfile.label}. Senala los incumplimientos mas importantes, explica por que lo son y propone correcciones concretas sin reescribir todo el texto.`,
      },
      {
        title: 'Cruzar citas y referencias',
        description: 'Busca citas huerfanas, autores inconsistentes y anos que no cuadran.',
        prompt: 'Revisa si las citas del texto coinciden con la lista de referencias. Identifica citas huerfanas, autores inconsistentes, anos que no cuadran y propone la correccion exacta en cada caso.',
      },
      {
        title: 'Depurar referencias',
        description: 'Uniforma la bibliografia y marca los datos que faltan.',
        prompt: `Depura la lista de referencias actual en formato ${citationStyleProfile.label}. Unifica estilo, detecta campos faltantes, corrige capitalizacion, cursivas y puntuacion, y deja observaciones cuando falten datos.`,
      },
      {
        title: 'Resolver comentarios',
        description: 'Convierte observaciones del documento en cambios editables y concretos.',
        prompt: 'Revisa los comentarios pendientes del documento y propon cambios puntuales para resolverlos manteniendo el tono academico y la estructura existente.',
      },
      {
        title: 'Revisar tablas y figuras',
        description: `Ajusta titulos, notas y llamadas segun ${citationStyleProfile.label}.`,
        prompt: `Analiza el documento para detectar problemas ${citationStyleProfile.label} en tablas y figuras: numeracion, titulos, notas, referencias cruzadas y consistencia con el texto.`,
      },
    ]
    : [
      {
        title: 'Crear estructura base',
        description: `Arma un esqueleto completo en formato ${citationStyleProfile.label} para empezar rapido.`,
        prompt: citationStyle === 'apa7'
          ? `Crea una estructura base de trabajo académico en APA 7 (${apaPaperType === 'professional' ? 'profesional' : 'estudiante'}) con portada, resumen opcional, cuerpo, método, resultados, discusión y referencias. En APA 7 no crees un Heading1 llamado "Introducción": después de la portada/resumen, inicia el cuerpo con el título del trabajo centrado y en negrita. Usa párrafos del cuerpo alineados a la izquierda con sangría de primera línea de 0.5 pulgadas. Conserva marcadores claros solo donde falte información y no inventes datos.`
          : `Crea una estructura base de trabajo académico en ${citationStyleProfile.label} con portada, abstract, introducción, metodología, resultados, discusión y referencias. Usa el formato IEEE genérico, cuerpo a dos columnas y citas numéricas, dejando marcadores claros donde falte información y sin inventar datos.`,
      },
      {
        title: 'Definir problema y objetivos',
        description: 'Convierte un tema general en pregunta, objetivo e hipotesis.',
        prompt: 'Ayudame a convertir mi tema en un planteamiento del problema claro, pregunta de investigacion, objetivo general, objetivos especificos e hipotesis en tono academico.',
      },
      {
        title: 'Convertir apuntes a borrador',
        description: 'Transforma ideas sueltas en un primer texto academico ordenado.',
        prompt: `Voy a darte apuntes o ideas sueltas. Conviertelos en un borrador academico con secciones, transiciones claras y tono formal, listo para seguir ajustando a ${citationStyleProfile.label}.`,
      },
      {
        title: 'Planear referencias necesarias',
        description: 'Sugiere que fuentes hacen falta y para que servira cada una.',
        prompt: 'Segun el tema del trabajo, propone que tipos de fuentes necesito reunir, para que serviria cada una y como deberia integrarlas en la introduccion, marco teorico y discusion.',
      },
      {
        title: 'Diseñar metodologia',
        description: 'Redacta una metodologia coherente con el tipo de estudio.',
        prompt: 'Ayudame a diseñar una seccion de metodologia coherente con mi tema, incluyendo enfoque, tipo de estudio, muestra, instrumentos, procedimiento y consideraciones eticas.',
      },
    ];
  const emptyChatSuggestions = isSrsDocument ? srsChatSuggestions : standardChatSuggestions;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-neutral-50 text-neutral-900 font-sans selection:bg-blue-200">

      {/* • Restore Checkpoint Dialog • */}
      <RestoreCheckpointDialog
        restoreDialog={restoreDialog}
        onRestore={restoreCheckpoint}
        onClose={() => setRestoreDialog(null)}
      />

      {/* • Settings Modal • */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        onSave={saveSettings}
        apiKeySaved={apiKeySaved}
        aiProvider={aiProvider}
        setAiProvider={setAiProvider}
        documentFormat={documentFormat}
        setDocumentFormat={setDocumentFormat}
        apaPaperType={apaPaperType}
        setApaPaperType={setApaPaperType}
        settingsSectionsOpen={settingsSectionsOpen}
        toggleSettingsSection={toggleSettingsSection}
        githubCopilotTokenInput={githubCopilotTokenInput}
        setGithubCopilotTokenInput={setGithubCopilotTokenInput}
        githubCopilotSessionTone={githubCopilotSessionTone}
        hasGitHubCopilotSession={hasGitHubCopilotSession}
        githubCopilotAuthState={githubCopilotAuthState}
        githubCopilotSessionLabel={githubCopilotSessionLabel}
        githubCopilotSessionMessage={githubCopilotSessionMessage}
        handleStartGitHubCopilotLogin={handleStartGitHubCopilotLogin}
        githubCopilotModel={githubCopilotModel}
        setGithubCopilotModel={setGithubCopilotModel}
        githubCopilotReasoningEffort={githubCopilotReasoningEffort}
        setGithubCopilotReasoningEffort={setGithubCopilotReasoningEffort}
        claudeCodePath={claudeCodePath}
        setClaudeCodePath={setClaudeCodePath}
        claudeCodeModel={claudeCodeModel}
        setClaudeCodeModel={setClaudeCodeModel}
        claudeEffortLevel={claudeEffortLevel}
        setClaudeEffortLevel={setClaudeEffortLevel}
        zaiModel={zaiModel}
        setZaiModel={setZaiModel}
        zaiApiKeyInput={zaiApiKeyInput}
        setZaiApiKeyInput={setZaiApiKeyInput}
        deepseekModel={deepseekModel}
        setDeepseekModel={setDeepseekModel}
        deepseekApiKeyInput={deepseekApiKeyInput}
        setDeepseekApiKeyInput={setDeepseekApiKeyInput}
        ollamaBaseUrl={ollamaBaseUrl}
        setOllamaBaseUrl={setOllamaBaseUrl}
        ollamaModelInput={ollamaModelInput}
        setOllamaModelInput={setOllamaModelInput}
        codexModelInput={codexModelInput}
        setCodexModelInput={setCodexModelInput}
        codexReasoningEffort={codexReasoningEffort}
        setCodexReasoningEffort={setCodexReasoningEffort}
        codexTextVerbosity={codexTextVerbosity}
        setCodexTextVerbosity={setCodexTextVerbosity}
        codexTokenInput={codexTokenInput}
        setCodexTokenInput={setCodexTokenInput}
        apiKeyInput={apiKeyInput}
        setApiKeyInput={setApiKeyInput}
        webSearchBackend={webSearchBackend}
        setWebSearchBackend={setWebSearchBackend}
        getGeminiApiPrimaryModel={getGeminiApiPrimaryModel}
        setGeminiApiPrimaryModel={setGeminiApiPrimaryModel}
        getGeminiCliPrimaryModel={getGeminiCliPrimaryModel}
        setGeminiCliPrimaryModel={setGeminiCliPrimaryModel}
        streamingEnabled={streamingEnabled}
        setStreamingEnabled={setStreamingEnabled}
        autoStructureApplyComments={autoStructureApplyComments}
        setAutoStructureApplyComments={setAutoStructureApplyComments}
        economyMode={economyMode}
        setEconomyMode={setEconomyMode}
        useEvaluator={useEvaluator}
        setUseEvaluator={setUseEvaluator}
        useCrossRef={useCrossRef}
        setUseCrossRef={setUseCrossRef}
        useRefCorrection={useRefCorrection}
        setUseRefCorrection={setUseRefCorrection}
        useCitationCorrection={useCitationCorrection}
        setUseCitationCorrection={setUseCitationCorrection}
        autoStructureChunkSize={autoStructureChunkSize}
        setAutoStructureChunkSize={setAutoStructureChunkSize}
        handleClearCache={handleClearCache}
        isClearingCache={isClearingCache}
        cacheActionMessage={cacheActionMessage}
      />
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="flex h-16 items-center justify-between px-6">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-slate-800">{getDocTitle(result?.blocks ?? []) || APP_NAME}</div>
            <div className="text-[11px] text-slate-400">Documento activo</div>
          </div>
          <div className="flex items-center gap-3">
            {isCommercialEdition() && <GuestSignInButton />}

            <input
              type="file"
              accept=".docx"
              className="hidden"
              ref={fileInputRef}
              onChange={handleFileUpload}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isProcessing}
              className="flex items-center space-x-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-600 shadow-sm transition-all hover:bg-slate-50"
              title="Subir documento Word (.docx)"
            >
              <Upload className="w-4 h-4" />
              <span>Subir Archivo</span>
            </button>

            <button
              onClick={() => {
                setIsChatOpen(true);
                setChatView('chat');
              }}
              className={`flex items-center space-x-2 rounded-lg border px-4 py-2 text-sm font-medium shadow-sm transition-all ${isChatOpen
                ? 'border-indigo-200 bg-indigo-50 text-indigo-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              title="Abrir chat de IA"
            >
              <MessageSquare className="w-4 h-4" />
              <span>Chat IA</span>
            </button>

            {isProcessing && applyApaAbortControllerRef.current ? (
              <button
                onClick={() => {
                  applyApaAbortControllerRef.current?.abort();
                  applyApaAbortControllerRef.current = null;
                  setIsProcessing(false);
                  setProgressStatus('Cancelado.');
                }}
                className="flex items-center space-x-2 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-all hover:bg-red-700"
              >
                <X className="w-4 h-4" />
                <span>Cancelar</span>
              </button>
            ) : (
              <button
                onClick={handleApplyAPA}
                disabled={isProcessing || (!content.trim() && !(result?.blocks?.length))}
                className="flex items-center space-x-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-all hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isProcessing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                <span>Auto-Estructurar</span>
              </button>
            )}




          </div>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 overflow-hidden bg-[#F3F4F6]">
        <aside
          className={`flex flex-col border-r border-slate-200 bg-slate-50 transition-all duration-300 ${isSidebarCollapsed ? 'w-16' : 'w-80'
            }`}
        >
          <div className="flex h-16 items-center gap-3 border-b border-slate-200 bg-white px-3">
            <button
              onClick={() => setIsSidebarCollapsed((prev) => !prev)}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-100"
              title={isSidebarCollapsed ? 'Expandir sidebar' : 'Contraer sidebar'}
            >
              <Menu className="h-5 w-5" />
            </button>
            {!isSidebarCollapsed && (
              <div className="min-w-0">
                <div className="truncate text-sm font-bold tracking-tight text-slate-950">{APP_NAME}</div>
                <div className="text-[11px] font-medium text-slate-400">Asistente académico</div>
              </div>
            )}
            {!isSidebarCollapsed && (
              <button
                onClick={() => setIsEditorOpen((prev) => !prev)}
                className={`ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors ${isEditorOpen
                  ? 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-100'
                  : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                title={isEditorOpen ? 'Ocultar texto original' : 'Mostrar texto original'}
                aria-label={isEditorOpen ? 'Ocultar texto original' : 'Mostrar texto original'}
                aria-pressed={isEditorOpen}
              >
                <FileText className="h-4 w-4" />
              </button>
            )}
          </div>

          <nav className={`flex min-h-0 flex-1 flex-col ${isSidebarCollapsed ? 'items-center gap-1.5 px-2 py-2.5' : 'p-2.5'}`}>
            {isSidebarCollapsed && (
              <SidebarNavButton
                icon={<FileText className="h-5 w-5" />}
                label={isEditorOpen ? 'Ocultar texto original' : 'Mostrar texto original'}
                active={isEditorOpen}
                onClick={() => setIsEditorOpen((prev) => !prev)}
                collapsed
              />
            )}
            {hasDocumentContext && (
              <SidebarReviewCard
                styleLabel={citationStyleProfile.shortLabel}
                warningCount={referenceWarningCount}
                selectedWarningIndex={selectedReferenceWarningIndex}
                onPrevWarning={() => focusReferenceWarning(-1)}
                onNextWarning={() => focusReferenceWarning(1)}
                pendingCount={pendingCommentsCount}
                selectedPendingIndex={selectedPendingCommentIndex}
                onPrevPending={() => focusPendingComment(-1)}
                onNextPending={() => focusPendingComment(1)}
                placeholderCount={placeholderItems.length}
                selectedPlaceholderIndex={selectedPlaceholderIndex}
                placeholderDetail={selectedPlaceholderIndex >= 0 ? placeholderItems[selectedPlaceholderIndex].detail : undefined}
                onPrevPlaceholder={() => focusPlaceholder(-1)}
                onNextPlaceholder={() => focusPlaceholder(1)}
                collapsed={isSidebarCollapsed}
                onExpand={() => setIsSidebarCollapsed(false)}
                analysisStatus={analysisStatus}
                analysisFindingCount={openAnalysisFindingCount}
                analysisScore={documentAnalysis?.score}
                onAnalyze={openDocumentAnalysis}
              />
            )}

            {!isSidebarCollapsed && (
              <div className={`flex min-h-0 flex-1 flex-col overflow-hidden ${hasDocumentContext ? 'mt-3 border-t border-slate-200 pt-3' : ''}`}>
                <button
                  onClick={() => createNewSession(false)}
                  className="mb-4 flex min-h-11 w-full items-center gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-left text-slate-700 shadow-sm transition hover:border-indigo-200 hover:bg-indigo-50 hover:text-indigo-700"
                  title="Nuevo chat"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600">
                    <SquarePen className="h-4 w-4" />
                  </span>
                  <span className="text-sm font-semibold">Nuevo chat</span>
                </button>

                <div className="mb-2 flex items-center justify-between px-1">
                  <span className="text-[11px] font-bold uppercase text-slate-500">
                    Historial
                  </span>
                  <button
                    onClick={() => createSessionFolder()}
                    className={`ml-auto mr-1.5 rounded-md p-1 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700`}
                    title="Nueva carpeta"
                    aria-label="Nueva carpeta"
                  >
                    <FolderPlus className="h-4 w-4" />
                  </button>
                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-500 ring-1 ring-slate-200">
                    {sessions.length}
                  </span>
                </div>

                <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain pr-1">
                  {sessions.length === 0 && sessionFolders.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 bg-white px-3 py-4 text-xs leading-relaxed text-slate-400">
                      Aún no hay sesiones.
                    </div>
                  ) : (
                    <SidebarHistoryTree
                      sessions={sessions}
                      folders={sessionFolders}
                      currentSessionId={currentSessionId}
                      sessionJobStatus={sessionJobStatus}
                      visibleSessionCount={visibleSessionCount}
                      menuSessionId={historyMenuSessionId}
                      onShowMoreSessions={() => setVisibleSessionCount(count => count + 50)}
                      onToggleMenu={(id) => setHistoryMenuSessionId(prev => prev === id ? null : id)}
                      onRestore={(session) => {
                        restoreSession(session);
                        setIsChatOpen(true);
                        setChatView('chat');
                      }}
                      onToggleFavorite={toggleFavorite}
                      onRename={renameSession}
                      onDelete={(id, e) => {
                        deleteSession(id, e);
                        setHistoryMenuSessionId(null);
                      }}
                      onMoveToFolder={moveSessionToFolder}
                      onMoveToNewFolder={(id) => {
                        const folderId = createSessionFolder();
                        if (folderId) moveSessionToFolder(id, folderId);
                      }}
                      onRenameFolder={renameSessionFolder}
                      onTogglePinFolder={togglePinSessionFolder}
                      onDeleteFolder={deleteSessionFolder}
                    />
                  )}
                </div>
              </div>
            )}
          </nav>

          <div className="border-t border-slate-200 bg-white p-2.5">
            <SidebarNavButton
              icon={<Settings className="h-5 w-5" />}
              label="Configuración"
              active={isSettingsOpen}
              onClick={() => setIsSettingsOpen(true)}
              collapsed={isSidebarCollapsed}
            />
          </div>
        </aside>

        {/* Left Sidebar: Original Text Editor */}
        {isEditorOpen && (
          <aside className="flex w-80 flex-col border-r border-slate-200 bg-white animate-in slide-in-from-left duration-300">
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/70 p-4">
              <h2 className="text-xs font-bold uppercase tracking-[0.2em] text-slate-500">Texto Original</h2>
              <button onClick={() => setIsEditorOpen(false)} className="text-slate-400 hover:text-slate-600 lg:hidden">
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              className="flex-1 resize-none bg-white p-4 text-sm leading-relaxed text-slate-700 focus:outline-none"
              placeholder={"Pega aquí el texto..."}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </aside>
        )}

        {/* Main Content: The Canvas */}
        <div className="relative flex min-w-0 flex-1">
        <section
          ref={canvasScrollRef}
          className="flex flex-1 flex-col items-center overflow-y-auto bg-[linear-gradient(180deg,#eef2f7_0%,#f8fafc_100%)] px-6 py-8"
          onMouseUp={handleCanvasMouseUp}
          onClick={() => {
            if (highlightedBlocks.size > 0) {
              setHighlightedBlocks(new Set());
              setChangedBlockTexts(new Map());
            }
            if (focusedReferenceWarningBlockIndex !== null) setFocusedReferenceWarningBlockIndex(null);
            if (focusedPlaceholderIndex !== null) setFocusedPlaceholderIndex(null);
            if (focusedFinding) setFocusedFinding(null);
          }}
        >

          {/* Barra superior con título y botón de exportar */}
          <CanvasToolbar
            citationStyleLabel={documentFormatProfile.label}
            citationStyleShortLabel={citationStyleProfile.shortLabel}
            pageCount={result?.blocks?.length ? canvasPageCount : 0}
            wordCount={documentStats.words}
            tableCount={documentStats.tables}
            figureCount={documentStats.figures}
            referenceCount={documentStats.references}
            blockCount={result?.blocks?.length ?? 0}
            commentCount={comments.length}
            pendingCommentCount={pendingCommentsCount}
            referenceWarningCount={referenceWarningCount}
            canUndo={canUndoCanvas}
            canRedo={canRedoCanvas}
            hasResult={Boolean(result)}
            onUndo={() => moveCanvasHistory('undo')}
            onRedo={() => moveCanvasHistory('redo')}
            onDownload={handleDownloadDocx}
            historyEntries={canvasHistoryEntries}
            historyIndex={canvasHistoryIndex}
            previewReturnIndex={historyPreviewReturnIndex}
            onPreviewRevision={previewCanvasRevision}
            onGoToLatest={goToLatestCanvasRevision}
          />

          <CanvasHistoryPreviewBanner
            entry={isPreviewingRevision ? canvasHistoryEntries[canvasHistoryIndex] ?? null : null}
            revisionNumber={canvasHistoryIndex + 1}
            onRestore={restoreCanvasRevision}
            onExit={exitCanvasRevisionPreview}
          />

          {formatIssues.length > 0 && (
            <details className="mb-4 w-full max-w-204 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900 shadow-sm">
              <summary className="cursor-pointer text-sm font-semibold">
                {formatIssues.length} advertencia{formatIssues.length === 1 ? '' : 's'} de conformidad {documentFormatProfile.label}
              </summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
                {formatIssues.slice(0, 12).map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}
              </ul>
            </details>
          )}

          {/* Banner de cambios resaltados */}
          <CanvasChangeBanner
            count={highlightedBlocks.size}
            onDismiss={() => {
              setHighlightedBlocks(new Set());
              setChangedBlockTexts(new Map());
            }}
          />

          {/* Overlay de carga flotante */}
          <CanvasProcessingOverlay visible={isProcessing} progressStatus={progressStatus} />

          {/* Error al generar gráfica */}
          {finishedJobNotice && finishedJobNotice.sessionId !== currentSessionId && (
            <div
              className={`fixed bottom-6 left-1/2 z-50 flex max-w-md -translate-x-1/2 items-center gap-3 rounded-xl border bg-white px-4 py-3 shadow-lg ${finishedJobNotice.failed ? 'border-red-200' : 'border-emerald-200'}`}
              role="status"
            >
              <SessionJobBadge status={finishedJobNotice.failed ? 'error' : 'done'} />
              <p className="min-w-0 truncate text-sm text-slate-700">{repairVisibleText(finishedJobNotice.title)}</p>
              <button
                onClick={() => {
                  const target = sessions.find(s => s.id === finishedJobNotice.sessionId);
                  setFinishedJobNotice(null);
                  if (target) void restoreSession(target);
                }}
                className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-50"
              >
                Abrir
              </button>
              <button
                onClick={() => setFinishedJobNotice(null)}
                className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Cerrar aviso"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {chartGenerationError && !isGeneratingChart && (
            <div className="fixed bottom-6 right-6 z-50 max-w-sm bg-red-50 border border-red-200 rounded-xl px-4 py-3 shadow-lg flex items-start gap-3">
              <span className="text-red-500 text-lg">•</span>
              <div>
                <p className="text-sm font-semibold text-red-700">Error al generar la gráfica</p>
                <p className="text-xs text-red-600 mt-0.5">{chartGenerationError}</p>
              </div>
              <button
                onClick={() => setChartGenerationError(null)}
                className="ml-auto text-red-400 hover:text-red-600 text-xs"
              >•</button>
            </div>
          )}

          <div className={isPreviewingRevision ? 'pointer-events-none contents select-none' : 'contents'} aria-readonly={isPreviewingRevision || undefined}>
          <DocumentPages
            result={result}
            blockHeights={blockHeights}
            blockMeasureRefs={blockMeasureRefs}
            figureImageHeights={figureImageHeights}
            onFigureFitScalesChange={handleFigureFitScalesChange}
            comments={comments}
            selectedCommentId={selectedCommentId}
            highlightedBlocks={highlightedBlocks}
            focusedReferenceWarningBlockIndex={focusedReferenceWarningBlockIndex}
            focusedPlaceholderBlockIndex={focusedPlaceholderBlockIndex}
            focusedFindingBlockIndices={focusedFinding?.blockIndices}
            changedBlockTexts={changedBlockTexts}
            autoResolvedIds={autoResolvedIds}
            citationStyleLabel={documentFormatProfile.label}
            format={documentFormat}
            apaPaperType={apaPaperType}
            onCreateTemplate={isSrsDocument ? handleCreateSrsTemplate : undefined}
            renderBlock={renderBlock}
            onSelectComment={handleSelectComment}
            onSolveComment={handleSolveComment}
            onCompleteComment={handleCompleteComment}
            onDeleteComment={handleDeleteComment}
            onPageCountChange={setCanvasPageCount}
            pagesRef={canvasZoom.setPagesElement}
          />
          </div>
        </section>
        <CanvasZoomControls controller={canvasZoom} />
        </div>

        {/* Sidebar: Comentarios (Eliminado del sidebar fijo para pasarlo al layout de página) */}
        <AssistantSidebar
          hasMediaAttachments={mediaAttachments.length > 0}
          mediaControls={<MediaPanel attachments={mediaAttachments} onChange={setMediaAttachments} provider={aiProvider} model={aiProvider === 'zai' ? zaiModel : aiProvider === 'deepseek' ? deepseekModel : aiProvider === 'github-copilot' ? githubCopilotModel : aiProvider === 'claude-code' ? claudeCodeModel : aiProvider === 'openai-codex' ? codexModelInput : aiProvider === 'ollama' ? ollamaModelInput : aiProvider === 'gemini-cli' ? getGeminiCliPrimaryModel() : aiProvider === 'gemini-api' ? getGeminiApiPrimaryModel() : String(readOfficialConfig(aiProvider).apiModel || '')} endpoint={typeof window !== 'undefined' ? localStorage.getItem('apa-zai-endpoint') || 'zai-global' : 'zai-global'} disabled={isChatting} />}
          onMediaJobUpdate={job => setChatthread(prev => prev.map(message => message.mediaJob?.id === job.id ? { ...message, mediaJob: job } : message.mediaJobs?.some(item => item.id === job.id) ? { ...message, mediaJobs: message.mediaJobs.map(item => item.id === job.id ? job : item) } : message))}
          onMediaAttach={file => setMediaAttachments(prev => prev.some(item => item.id === file.id) ? prev : [...prev, file])}
          onMediaInsert={async file => {
            if (isChatting) return;
            const response = await fetch(`/api/media?id=${file.id}`);
            if (!response.ok) { alert('No se pudo recuperar la imagen.'); return; }
            const blob = await response.blob();
            const src = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(blob); });
            saveCheckpoint();
            pushCanvasRevision([...(result?.blocks ?? []), { type: 'Figure', text: '', metadata: { src, title: file.name, mediaId: file.id } }], 'Insertar imagen generada');
          }}
          onFilesDrop={files => { if (isChatting) return; void (async () => { try { for (const file of files) { const attachment = await uploadMediaFile(file); setMediaAttachments(prev => [...prev, attachment]); } } catch (error) { alert((error as Error).message); } })(); }}
          isOpen={isChatOpen}
          chatWidth={chatWidth}
          setChatWidth={setChatWidth}
          chatDragRef={chatDragRef}
          chatSidebarRef={chatSidebarRef}
          chatDropActive={chatDropActive}
          setChatDropActive={setChatDropActive}
          setChatImageAttachment={setChatImageAttachment}
          chatView={chatView}
          setChatView={setChatView}
          setIsChatOpen={setIsChatOpen}
          emptyChatIntro={emptyChatIntro}
          emptyChatSuggestions={emptyChatSuggestions}
          handleChatSubmit={handleChatSubmit}
          onApprovePlan={handleApprovePlan}
          onContinueInterrupted={handleContinueInterrupted}
          onShowDocumentChanges={showDocumentChanges}
          onRejectPlan={handleRejectPlan}
          isChatting={isChatting}
          chatThread={chatThread}
          setRestoreDialog={setRestoreDialog}
          expandedThoughts={expandedThoughts}
          setExpandedThoughts={setExpandedThoughts}
          chatEndRef={chatEndRef}
          onChatScroll={handleChatScroll}
          createNewSession={createNewSession}
          canvasSelection={canvasSelection}
          setCanvasSelection={setCanvasSelection}
          chatAttachment={chatAttachment}
          setChatAttachment={setChatAttachment}
          chatImageAttachment={chatImageAttachment}
          chatPdfRef={chatPdfRef}
          chatImageRef={chatImageRef}
          handleChatPdfChange={handleChatPdfChange}
          handleChatImageChange={handleChatImageChange}
          attachMenuRef={attachMenuRef}
          attachMenuOpen={attachMenuOpen}
          setAttachMenuOpen={setAttachMenuOpen}
          isLoadingAttachment={isLoadingAttachment}
          chatInputAreaRef={chatInputAreaRef}
          stableOnSubmit={stableOnSubmit}
          stableOnPaste={stableOnPaste}
          stableOnValueChange={stableOnValueChange}
          resultBlocksExist={Boolean(result?.blocks)}
          onStop={() => cancelSessionJob(currentSessionIdRef.current)}
          onEnhancePrompt={handleEnhancePrompt}
          aiProvider={aiProvider}
          setAiProvider={setAiProvider}
          chatMode={chatMode}
          setChatMode={value => {
            const next = typeof value === 'function' ? value(chatMode) : value;
            switchChatMode(next);
          }}
          githubCopilotModel={githubCopilotModel}
          setGithubCopilotModel={setGithubCopilotModel}
          githubCopilotReasoningEffort={githubCopilotReasoningEffort}
          setGithubCopilotReasoningEffort={setGithubCopilotReasoningEffort}
          claudeCodeModel={claudeCodeModel}
          setClaudeCodeModel={setClaudeCodeModel}
          zaiModel={zaiModel}
          setZaiModel={setZaiModel}
          deepseekModel={deepseekModel}
          setDeepseekModel={setDeepseekModel}
          ollamaModelInput={ollamaModelInput}
          setOllamaModelInput={setOllamaModelInput}
          codexModelInput={codexModelInput}
          setCodexModelInput={setCodexModelInput}
          codexReasoningEffort={codexReasoningEffort}
          setCodexReasoningEffort={setCodexReasoningEffort}
          getGeminiApiPrimaryModel={getGeminiApiPrimaryModel}
          setGeminiApiPrimaryModel={setGeminiApiPrimaryModel}
          getGeminiCliPrimaryModel={getGeminiCliPrimaryModel}
          setGeminiCliPrimaryModel={setGeminiCliPrimaryModel}
        />
      </main>

      <DocumentAnalysisPanel
        open={isAnalysisOpen}
        status={analysisStatus}
        analysis={documentAnalysis}
        error={analysisError}
        modelLabel={selectedModelLabel}
        findingStates={findingStates}
        fixDisabled={isChatting}
        onClose={() => setIsAnalysisOpen(false)}
        onRun={() => { void runDocumentAnalysis(); }}
        onCancel={cancelDocumentAnalysis}
        onLocate={locateFinding}
        onFix={finding => sendFindingsToEditor([finding])}
        onFixMany={sendFindingsToEditor}
        onComment={commentFinding}
        onDismiss={dismissFinding}
      />

      {/* Modal: elección de modo al subir un .docx con bloques embebidos */}
      {showUploadModeDialog && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center">
          <div className="bg-white rounded-xl shadow-xl p-6 max-w-sm w-full mx-4">
            <h3 className="font-semibold text-gray-800 mb-2">{"\u00BFC\u00F3mo quieres cargar el documento?"}</h3>
            <p className="text-sm text-gray-500 mb-4">
              Este archivo contiene bloques de formato APA guardados previamente. Puedes restaurarlos o cargarlo como texto plano.
            </p>
            {uploadEmbeddedStale && (
              <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4" data-testid="upload-stale-warning">
                {"El texto de este archivo cambi\u00F3 despu\u00E9s de exportarlo (por ejemplo, se edit\u00F3 en Word). Si cargas los bloques guardados, esos cambios se perder\u00E1n; c\u00E1rgalo como texto plano para conservarlos."}
              </p>
            )}
            <div className="flex flex-col gap-2">
              <button
                onClick={() => handleUploadModeChoice('embedded')}
                className="w-full py-2 px-4 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors"
              >
                Cargar con bloques (formato original)
              </button>
              <button
                onClick={() => handleUploadModeChoice('plain')}
                className="w-full py-2 px-4 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50 transition-colors"
              >
                Cargar como texto plano
              </button>
              <button
                onClick={() => { setShowUploadModeDialog(false); setUploadPendingFile(null); }}
                className="text-xs text-gray-400 hover:text-gray-600 mt-1 transition-colors"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}



