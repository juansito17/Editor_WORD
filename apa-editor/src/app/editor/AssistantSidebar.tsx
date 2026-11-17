import React, { useEffect } from 'react';
import Image from 'next/image';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bot,
  FilePlus,
  FolderGit2,
  Highlighter,
  ImagePlus,
  Loader2,
  MessageSquare,
  Paperclip,
  Plus,
  PlusCircle,
  Undo2,
  StepForward,
  User,
  X,
  Check,
} from 'lucide-react';
import { type AiProviderId } from '@/lib/llm/registry';
import { isProviderAvailable } from '@/lib/edition';
import { droppedDirectories, folderDropEvents, readDroppedDirectory } from '@/lib/media/folderUpload';
import {
  CODEX_MODEL_OPTIONS,
  DEEPSEEK_MODEL_OPTIONS,
  GEMINI_CLI_MODEL_OPTIONS,
  GEMINI_REST_MODEL_OPTIONS,
  ZAI_MODEL_OPTIONS,
  type CodexReasoningEffort,
  type DeepSeekModelId,
  type GeminiRestModelId,
  type ZaiModelId,
} from './pageHelpers';
import {
  GITHUB_COPILOT_MODEL_OPTIONS,
  getGitHubCopilotReasoningEffortOptions,
  type GitHubCopilotModelId,
  type GitHubCopilotReasoningEffort,
} from '@/lib/githubCopilotModels';
import {
  CLAUDE_CODE_MODEL_OPTIONS,
  type ClaudeCodeModelId,
} from '@/lib/claudeCodeModels';
import { ChatInputArea, type ChatInputAreaHandle } from './ChatInputArea';
import { AgentActivityCard, hasAgentActivity } from './AgentActivityCard';
import { ProjectCoverageCard } from './ProjectCoverageCard';
import { useCodexAccountModels } from './useCodexAccountModels';
import {
  type ChatImageAttachment,
  type ChatMessage,
} from './chatSidebarShared';
import { parsePipeTableRows } from './pageHelpers';
import { MediaJobCard, MediaPreview } from './MediaPanel';
import type { MediaAttachment, MediaJob } from '@/lib/media/types';
import { OfficialApiSettings } from './OfficialApiSettings';

interface RestoreDialogState {
  id: string;
  label: string;
  pendingInput?: string;
  pendingImages?: ChatImageAttachment[];
  pendingAttachments?: MediaAttachment[];
  anchor?: { top: number; bottom: number; left: number; right: number };
}

interface CanvasSelection {
  blockIndices: number[];
  selectedText: string;
}

type ChatMode = 'plan' | 'edit';

function formatDurationMs(durationMs?: number): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return null;
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

interface AssistantSidebarProps {
  mediaControls?: React.ReactNode;
  hasMediaAttachments?: boolean;
  onMediaInsert?: (file: MediaAttachment) => void | Promise<void>;
  onMediaAttach?: (file: MediaAttachment) => void;
  onMediaJobUpdate?: (job: MediaJob) => void;
  onFilesDrop?: (files: File[]) => void;
  isOpen: boolean;
  chatWidth: number;
  setChatWidth: React.Dispatch<React.SetStateAction<number>>;
  chatDragRef: React.RefObject<{ startX: number; startWidth: number; lastWidth?: number } | null>;
  chatSidebarRef: React.RefObject<HTMLElement | null>;
  chatDropActive: boolean;
  setChatDropActive: React.Dispatch<React.SetStateAction<boolean>>;
  setChatImageAttachment: React.Dispatch<React.SetStateAction<ChatImageAttachment[]>>;
  chatView: 'chat' | 'history';
  setChatView: React.Dispatch<React.SetStateAction<'chat' | 'history'>>;
  setIsChatOpen: React.Dispatch<React.SetStateAction<boolean>>;
  emptyChatIntro: string;
  emptyChatSuggestions: Array<{ title: string; description: string; prompt: string }>;
  handleChatSubmit: (message: string) => void | Promise<void>;
  onApprovePlan: (messageIndex: number) => void | Promise<void>;
  /** Continues an answer that stopped before finishing (`msg.resume`). */
  onContinueInterrupted: (messageIndex: number) => void;
  onRejectPlan: (messageIndex: number) => void;
  /** Marks again in the document the blocks a message changed; returns how many are still there. */
  onShowDocumentChanges: (changes: NonNullable<ChatMessage['documentChanges']>) => number;
  isChatting: boolean;
  chatThread: ChatMessage[];
  setRestoreDialog: React.Dispatch<React.SetStateAction<RestoreDialogState | null>>;
  expandedThoughts: Set<number>;
  setExpandedThoughts: React.Dispatch<React.SetStateAction<Set<number>>>;
  chatEndRef: React.RefObject<HTMLDivElement | null>;
  onChatScroll: React.UIEventHandler<HTMLDivElement>;
  createNewSession: (preserveDocument: boolean) => void;
  canvasSelection: CanvasSelection | null;
  setCanvasSelection: React.Dispatch<React.SetStateAction<CanvasSelection | null>>;
  chatAttachment: { name: string; text: string } | null;
  setChatAttachment: React.Dispatch<React.SetStateAction<{ name: string; text: string } | null>>;
  chatImageAttachment: ChatImageAttachment[];
  chatPdfRef: React.RefObject<HTMLInputElement | null>;
  chatImageRef: React.RefObject<HTMLInputElement | null>;
  handleChatPdfChange: (e: React.ChangeEvent<HTMLInputElement>) => void | Promise<void>;
  handleChatImageChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  attachMenuRef: React.RefObject<HTMLDivElement | null>;
  attachMenuOpen: boolean;
  setAttachMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isLoadingAttachment: boolean;
  chatInputAreaRef: React.RefObject<ChatInputAreaHandle | null>;
  stableOnSubmit: (msg: string) => void;
  stableOnPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  stableOnValueChange: (value: string) => void;
  resultBlocksExist: boolean;
  onStop: () => void;
  onEnhancePrompt?: (currentValue: string) => Promise<string>;
  aiProvider: AiProviderId;
  setAiProvider: React.Dispatch<React.SetStateAction<AiProviderId>>;
  chatMode: ChatMode;
  setChatMode: React.Dispatch<React.SetStateAction<ChatMode>>;
  githubCopilotModel: GitHubCopilotModelId;
  setGithubCopilotModel: React.Dispatch<React.SetStateAction<GitHubCopilotModelId>>;
  githubCopilotReasoningEffort: GitHubCopilotReasoningEffort;
  setGithubCopilotReasoningEffort: React.Dispatch<React.SetStateAction<GitHubCopilotReasoningEffort>>;
  claudeCodeModel: ClaudeCodeModelId;
  setClaudeCodeModel: React.Dispatch<React.SetStateAction<ClaudeCodeModelId>>;
  zaiModel: ZaiModelId;
  setZaiModel: React.Dispatch<React.SetStateAction<ZaiModelId>>;
  deepseekModel: DeepSeekModelId;
  setDeepseekModel: React.Dispatch<React.SetStateAction<DeepSeekModelId>>;
  ollamaModelInput: string;
  setOllamaModelInput: React.Dispatch<React.SetStateAction<string>>;
  codexModelInput: string;
  setCodexModelInput: React.Dispatch<React.SetStateAction<string>>;
  codexReasoningEffort: CodexReasoningEffort;
  setCodexReasoningEffort: React.Dispatch<React.SetStateAction<CodexReasoningEffort>>;
  getGeminiApiPrimaryModel: () => GeminiRestModelId;
  setGeminiApiPrimaryModel: (model: GeminiRestModelId) => void;
  getGeminiCliPrimaryModel: () => GeminiRestModelId;
  setGeminiCliPrimaryModel: (model: GeminiRestModelId) => void;
}

export function AssistantSidebar({
  mediaControls, hasMediaAttachments, onMediaInsert, onMediaAttach, onMediaJobUpdate, onFilesDrop,
  isOpen,
  chatWidth,
  setChatWidth,
  chatDragRef,
  chatSidebarRef,
  chatDropActive,
  setChatDropActive,
  setChatImageAttachment,
  chatView,
  setChatView,
  setIsChatOpen,
  emptyChatIntro,
  emptyChatSuggestions,
  handleChatSubmit,
  onApprovePlan,
  onContinueInterrupted,
  onRejectPlan,
  onShowDocumentChanges,
  isChatting,
  chatThread,
  setRestoreDialog,
  expandedThoughts,
  setExpandedThoughts,
  chatEndRef,
  onChatScroll,
  createNewSession,
  canvasSelection,
  setCanvasSelection,
  chatAttachment,
  setChatAttachment,
  chatImageAttachment,
  chatPdfRef,
  chatImageRef,
  handleChatPdfChange,
  handleChatImageChange,
  attachMenuRef,
  attachMenuOpen,
  setAttachMenuOpen,
  isLoadingAttachment,
  chatInputAreaRef,
  stableOnSubmit,
  stableOnPaste,
  stableOnValueChange,
  resultBlocksExist,
  onStop,
  onEnhancePrompt,
  aiProvider,
  setAiProvider,
  chatMode,
  setChatMode,
  githubCopilotModel,
  setGithubCopilotModel,
  githubCopilotReasoningEffort,
  setGithubCopilotReasoningEffort,
  claudeCodeModel,
  setClaudeCodeModel,
  zaiModel,
  setZaiModel,
  deepseekModel,
  setDeepseekModel,
  ollamaModelInput,
  setOllamaModelInput,
  codexModelInput,
  setCodexModelInput,
  codexReasoningEffort,
  setCodexReasoningEffort,
  getGeminiApiPrimaryModel,
  setGeminiApiPrimaryModel,
  getGeminiCliPrimaryModel,
  setGeminiCliPrimaryModel,
}: AssistantSidebarProps) {
  // Codex offers only the models of the signed-in plan; a stored model the plan
  // does not serve is replaced, so the selector shows the model actually used.
  const codexAccountModels = useCodexAccountModels(isOpen && aiProvider === 'openai-codex');
  useEffect(() => {
    if (!codexAccountModels || codexAccountModels.includes(codexModelInput)) return;
    setCodexModelInput(codexAccountModels[0]);
    try { localStorage.setItem('apa-codex-model', codexAccountModels[0]); } catch { /* storage unavailable */ }
  }, [codexAccountModels, codexModelInput, setCodexModelInput]);
  // Message whose changed blocks are no longer in the document (deleted since).
  const [missingChangesIndex, setMissingChangesIndex] = React.useState<number | null>(null);

  if (!isOpen) return null;

  const providerOptions = ([
    { value: 'openai-api', label: 'OpenAI API' },
    { value: 'anthropic-api', label: 'Anthropic API' },
    { value: 'openai-codex', label: 'Codex' },
    { value: 'gemini-api', label: 'Gemini API' },
    { value: 'gemini-cli', label: 'Gemini CLI' },
    { value: 'github-copilot', label: 'Copilot' },
    { value: 'claude-code', label: 'Claude (suscripción)' },
    { value: 'zai', label: 'Z.AI' },
    { value: 'deepseek', label: 'DeepSeek' },
    { value: 'ollama', label: 'Ollama' },
  ] satisfies Array<{ value: AiProviderId; label: string }>).filter(option => isProviderAvailable(option.value));
  const githubCopilotReasoningEffortOptions = getGitHubCopilotReasoningEffortOptions(githubCopilotModel);

  const currentModelLabel =
    aiProvider === 'openai-codex' ? codexModelInput
      : aiProvider === 'gemini-api' ? getGeminiApiPrimaryModel()
        : aiProvider === 'gemini-cli' ? getGeminiCliPrimaryModel()
          : aiProvider === 'github-copilot' ? githubCopilotModel
            : aiProvider === 'claude-code' ? claudeCodeModel
              : aiProvider === 'zai' ? zaiModel
                : aiProvider === 'deepseek' ? deepseekModel
                  : ollamaModelInput || 'ollama';
  const updateProvider = (value: AiProviderId) => {
    setAiProvider(value);
    if (typeof window !== 'undefined') localStorage.setItem('apa-ai-provider', value);
  };

  return (
    <aside
      ref={chatSidebarRef}
      className={`relative z-20 flex flex-col border-l border-slate-200 bg-white shadow-2xl animate-in slide-in-from-right duration-300 transition-colors ${chatDropActive ? 'bg-blue-50' : ''}`}
      style={{ width: chatWidth, minWidth: 280, maxWidth: 900, flexShrink: 0 }}
      onDragOver={e => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer.types.includes('Files')) setChatDropActive(true);
      }}
      onDragLeave={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setChatDropActive(false);
      }}
      onDrop={e => {
        e.preventDefault();
        e.stopPropagation();
        setChatDropActive(false);
        // A dropped folder goes to the folder review; the browser only exposes its entries during the event.
        const directories = mediaControls ? droppedDirectories(e.dataTransfer) : [];
        if (directories.length) {
          void readDroppedDirectory(directories[0])
            .then(files => folderDropEvents?.dispatchEvent(new CustomEvent('folder', { detail: files })))
            .catch(error => alert(`No se pudo leer la carpeta: ${(error as Error).message}`));
        }
        const directoryNames = new Set(directories.map(directory => directory.name));
        const droppedFiles = Array.from(e.dataTransfer.files).filter(file => !(directoryNames.has(file.name) && !file.type));
        if (onFilesDrop) { if (droppedFiles.length) onFilesDrop(droppedFiles); return; }
        const files = Array.from(e.dataTransfer.files).filter(file => file.type.startsWith('image/'));
        files.forEach(file => {
          const reader = new FileReader();
          reader.onload = ev => {
            const result = ev.target?.result as string;
            if (!result) return;
            const [meta, data] = result.split(',');
            const mimeType = meta.split(':')[1].split(';')[0];
            setChatImageAttachment(prev => [...prev, { name: file.name, data, mimeType }]);
          };
          reader.readAsDataURL(file);
        });
      }}
    >
      {chatDropActive && (
        <div className="absolute inset-0 z-40 flex items-center justify-center pointer-events-none rounded-sm border-2 border-dashed border-blue-400 bg-blue-50/70">
          <p className="text-blue-600 font-semibold text-sm">Soltar archivo</p>
        </div>
      )}

      <div
        className="absolute left-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-blue-400 transition-colors z-30 group"
        onMouseDown={e => {
          e.preventDefault();
          chatDragRef.current = { startX: e.clientX, startWidth: chatWidth };
          const onMove = (ev: MouseEvent) => {
            if (!chatDragRef.current) return;
            const delta = chatDragRef.current.startX - ev.clientX;
            const next = Math.min(900, Math.max(280, chatDragRef.current.startWidth + delta));
            if (chatSidebarRef.current) {
              chatSidebarRef.current.style.width = `${next}px`;
            }
            chatDragRef.current.lastWidth = next;
          };
          const onUp = () => {
            if (chatDragRef.current?.lastWidth !== undefined) {
              setChatWidth(chatDragRef.current.lastWidth);
            }
            chatDragRef.current = null;
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
          };
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        }}
      />

      <div className="border-b border-slate-200 bg-slate-50/70">
        <div className="flex items-center justify-between px-4 pt-3 pb-0">
          <div className="flex gap-1 rounded-t-xl bg-white/70 px-1">
            <button
              onClick={() => setChatView('chat')}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-t-lg border-b-2 transition-all ${chatView === 'chat'
                ? 'border-indigo-500 text-indigo-600 bg-white'
                : 'border-transparent text-slate-400 hover:text-slate-600'
                }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Chat
            </button>
          </div>
          <div className="flex items-center gap-1 pb-1">
            <button onClick={() => setIsChatOpen(false)} className="p-1 text-slate-400 hover:text-slate-600">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {chatView === 'chat' && (
        <>
          <div className="flex-1 overflow-y-auto bg-slate-50/40 p-4 space-y-4" onScroll={onChatScroll}>
            {chatThread.length === 0 && (
              <div className="text-center py-8 px-4">
                <div className="bg-blue-50 w-12 h-12 rounded-2xl flex items-center justify-center mx-auto mb-4">
                  <Bot className="w-6 h-6 text-blue-600" />
                </div>
                <h4 className="font-bold text-neutral-800 mb-1">{"\u00A1Hola!"}</h4>
                <p className="text-xs text-neutral-500 leading-relaxed mb-4">{emptyChatIntro}</p>
                <div className="flex flex-col gap-2">
                  {emptyChatSuggestions.map(suggestion => (
                    <button
                      key={suggestion.title}
                      onClick={() => handleChatSubmit(suggestion.prompt)}
                      disabled={isChatting}
                      className="text-left bg-white border border-neutral-200 rounded-xl px-3 py-2.5 hover:border-blue-400 hover:bg-blue-50 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <div className="text-xs font-semibold text-neutral-800">{suggestion.title}</div>
                      <div className="mt-1 text-[11px] leading-relaxed text-neutral-500">{suggestion.description}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(() => {
              const lastAssistantIndex = chatThread.findLastIndex(msg => msg.role === 'assistant' && msg.content !== '__checkpoint__');
              return chatThread.map((msg, i) => {
              if (msg.content === '__checkpoint__') return null;
              const isPendingPlanningMessage = msg.role === 'assistant'
                && (
                  msg.planApproval?.status === 'pending'
                  || (!msg.planApproval
                    && msg.taskPlan?.taskType === 'planning_edit')
                );
              const prevCheckpoint = msg.role === 'user'
                ? (() => {
                  for (let j = i - 1; j >= 0; j -= 1) {
                    if (chatThread[j].checkpoint) return chatThread[j].checkpoint ?? null;
                    if (chatThread[j].role === 'user') break;
                  }
                  return null;
                })()
                : null;

              return (
                <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} items-end gap-1`}>
                  {msg.role === 'user' && prevCheckpoint && (
                    <button
                      onClick={(event) => {
                        const rect = event.currentTarget.getBoundingClientRect();
                        setRestoreDialog({
                        id: prevCheckpoint.id,
                        label: prevCheckpoint.label,
                        pendingInput: typeof msg.content === 'string' ? msg.content : '',
                        pendingImages: msg.images ?? [],
                        pendingAttachments: msg.attachments ?? [],
                        anchor: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
                        });
                      }}
                      className="shrink-0 w-6 h-6 rounded-full bg-neutral-100 border border-neutral-200 flex items-center justify-center hover:bg-neutral-200 transition-colors mb-0.5"
                      title="Restaurar a este punto"
                    >
                      <Undo2 className="w-3 h-3 text-neutral-500" />
                    </button>
                  )}
                  <div className={`min-w-0 max-w-[90%] overflow-hidden p-3 rounded-2xl text-sm shadow-sm ${msg.role === 'user'
                    ? 'bg-blue-600 text-white rounded-br-none'
                    : 'bg-white border border-neutral-200 text-neutral-800 rounded-bl-none'
                    }`}
                  >
                    <div className="flex items-center space-x-2 mb-1 opacity-70">
                      {msg.role === 'user' ? <User className="w-3 h-3" /> : <Bot className="w-3 h-3" />}
                      <span className="text-[9px] uppercase font-bold tracking-widest">
                        {msg.role === 'user' ? 'Tú' : 'IA'}
                      </span>
                    </div>
                    {(msg.reasoningSteps && msg.reasoningSteps.length > 0) || (msg.thoughts && msg.thoughts.length > 0) || (msg.thinkingStream && msg.content === '__thinking__')
                      ? <AgentActivityCard index={i} msg={msg} toggledCards={expandedThoughts} setToggledCards={setExpandedThoughts} />
                      : null}
                    <MessageBody msg={msg} />
                    {msg.projectActivity && msg.projectActivity.length > 0 && <ProjectCoverageCard activity={msg.projectActivity} />}
                    {msg.attachments?.map(file => <MediaPreview key={file.id} attachment={file} onInsert={onMediaInsert} />)}
                    {msg.mediaJobs?.map(job => <MediaJobCard key={job.id} initialJob={job} onUpdate={onMediaJobUpdate} onInsert={onMediaInsert} onAttach={onMediaAttach} />)}
                    {msg.mediaJob && <MediaJobCard initialJob={msg.mediaJob} onUpdate={onMediaJobUpdate} onInsert={onMediaInsert} onAttach={onMediaAttach} />}
                    {msg.sources && msg.sources.length > 0 && <div className="mt-2 border-t pt-2 text-xs"><p className="font-semibold">Fuentes</p>{msg.sources.map(source => /^https?:\/\//.test(source.uri) && <p key={source.uri}><a href={source.uri} target="_blank" rel="noreferrer" className="text-blue-700 underline">{source.title}</a>{source.kind === 'bibliographic' && ' · bibliográfica'}</p>)}</div>}
                    {isPendingPlanningMessage && (
                      <div className="mt-3 flex flex-wrap gap-2 border-t border-indigo-100 pt-3">
                        {msg.planApproval?.noChangesNeeded ? (
                          <>
                            <div className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 text-xs font-semibold text-emerald-700">
                              <Check className="h-3.5 w-3.5" />
                              Sin cambios necesarios
                            </div>
                            <button
                              type="button"
                              onClick={() => onRejectPlan(i)}
                              disabled={isChatting}
                              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <X className="h-3.5 w-3.5" />
                              Cerrar
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => onApprovePlan(i)}
                              disabled={isChatting}
                              className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" />
                              Aprobar y editar
                            </button>
                            <button
                              type="button"
                              onClick={() => onRejectPlan(i)}
                              disabled={isChatting}
                              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <X className="h-3.5 w-3.5" />
                              Rechazar
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    {msg.role === 'assistant' && msg.planApproval?.status === 'approved' && (
                      <div className="mt-3 rounded-md border border-emerald-100 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700">
                        Plan aprobado. Ejecutando en modo Edit.
                      </div>
                    )}
                    {msg.role === 'assistant' && msg.planApproval?.status === 'rejected' && (
                      <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-500">
                        Plan rechazado. No se modificó el documento.
                      </div>
                    )}
                    {msg.role === 'assistant' && msg.resume && !msg.resume.continued && i === lastAssistantIndex && (
                      <div className="mt-2">
                        <button
                          type="button"
                          onClick={() => onContinueInterrupted(i)}
                          disabled={isChatting}
                          className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                          title="Retoma la tarea sin repetir los cambios ya aplicados"
                        >
                          <StepForward className="h-3.5 w-3.5" />
                          Continuar
                        </button>
                      </div>
                    )}
                    {msg.role === 'assistant' && msg.documentChanges && msg.documentChanges.keys.length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const found = onShowDocumentChanges(msg.documentChanges!);
                            setMissingChangesIndex(found === 0 ? i : null);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100"
                          title="Resalta en el documento los bloques que cambió esta respuesta"
                        >
                          <Highlighter className="h-3.5 w-3.5" />
                          Ver cambios ({msg.documentChanges.keys.length})
                        </button>
                        {missingChangesIndex === i && (
                          <span className="text-[11px] text-neutral-500">Esos bloques ya no están en el documento.</span>
                        )}
                      </div>
                    )}
                    {msg.role === 'assistant' && msg.costInfo && (
                      <div className="mt-1.5 border-t border-neutral-100 pt-1.5 text-[10px] text-neutral-400">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="font-medium text-neutral-500">
                            {msg.costInfo.billing === 'subscription' ? 'Suscripción' : `$${msg.costInfo.totalCost.toFixed(6)} USD`}
                          </span>
                          <span className="text-neutral-300">-</span>
                          <span className="truncate max-w-[150px]" title={msg.costInfo.model}>{msg.costInfo.model}</span>
                          {formatDurationMs(msg.costInfo.durationMs) && (
                            <>
                              <span className="text-neutral-300">-</span>
                              <span>{formatDurationMs(msg.costInfo.durationMs)}</span>
                            </>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span>{msg.costInfo.inputTokens.toLocaleString()} entrada</span>
                          <span>{msg.costInfo.outputTokens.toLocaleString()} salida</span>
                          <span>{(msg.costInfo.cacheHitTokens ?? 0).toLocaleString()} cache</span>
                          {msg.costInfo.billing !== 'subscription' && (
                            <span>{(msg.costInfo.billableInputTokens ?? Math.max(0, msg.costInfo.inputTokens - (msg.costInfo.cacheHitTokens ?? 0))).toLocaleString()} entrada facturable</span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
              });
            })()}

            <div ref={chatEndRef} />
          </div>

          <div className="flex gap-2 border-t border-slate-100 bg-white px-4 pt-3 pb-0">
            <button
              onClick={() => createNewSession(false)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600 transition-all hover:bg-indigo-50 hover:text-indigo-600"
            >
              <PlusCircle className="w-3 h-3" />
              Nuevo lienzo
            </button>
            <button
              onClick={() => createNewSession(true)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600 transition-all hover:bg-slate-200"
            >
              <FilePlus className="w-3 h-3" />
              Mismo doc
            </button>
          </div>

          {canvasSelection && (
            <div className="mx-4 mb-1 flex items-center gap-2 bg-violet-50 border border-violet-200 rounded-lg px-3 py-1.5 text-xs">
              <span className="text-violet-600 shrink-0">?</span>
              <span className="text-violet-700 font-medium flex-1 min-w-0 truncate">
                &ldquo;{canvasSelection.selectedText.length > 80 ? `${canvasSelection.selectedText.slice(0, 80)}...` : canvasSelection.selectedText}&rdquo;
              </span>
              <button
                type="button"
                onClick={() => {
                  setCanvasSelection(null);
                  window.getSelection()?.removeAllRanges();
                }}
                className="flex-shrink-0 text-violet-400 hover:text-violet-600"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          <form onSubmit={e => e.preventDefault()} className="max-h-[65vh] overflow-y-auto bg-white p-4 pt-2 border-t-0">
            {mediaControls}
            {(aiProvider === 'openai-api' || aiProvider === 'anthropic-api') && <details className="mb-2 rounded border p-2 text-xs"><summary>Acceso {aiProvider}</summary><OfficialApiSettings key={aiProvider} provider={aiProvider} /></details>}
            {chatAttachment && (
              <div className="flex items-center gap-2 mb-2 px-3 py-1.5 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-700 font-medium">
                <Paperclip className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate flex-1">{chatAttachment.name}</span>
                <button type="button" onClick={() => setChatAttachment(null)} className="shrink-0 hover:text-blue-900">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {chatImageAttachment.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                {chatImageAttachment.map((img, i) => (
                  <div key={i} className="relative group">
                    <Image
                      src={`data:${img.mimeType};base64,${img.data}`}
                      alt={img.name}
                      title={img.name}
                      width={64}
                      height={64}
                      unoptimized
                      className="h-16 w-16 object-cover rounded-lg border border-blue-200"
                    />
                    <button
                      type="button"
                      onClick={() => setChatImageAttachment(prev => prev.filter((_, j) => j !== i))}
                      className="absolute -top-1.5 -right-1.5 bg-white border border-neutral-200 rounded-full p-0.5 shadow-sm opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-50"
                    >
                      <X className="w-3 h-3 text-neutral-500 hover:text-red-500" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className={`relative rounded-lg border border-slate-200 bg-neutral-100 px-3 py-2 shadow-sm transition-all focus-within:border-blue-400 focus-within:ring-1 focus-within:ring-blue-400 ${chatMode === 'plan' ? 'border-l-2 border-l-indigo-500' : 'border-l-2 border-l-blue-500'}`}>
              <input
                ref={chatPdfRef}
                type="file"
                accept=".pdf,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="hidden"
                onChange={handleChatPdfChange}
              />
              <input
                ref={chatImageRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleChatImageChange}
              />

              <div className="relative flex items-center">
                <ChatInputArea
                  ref={chatInputAreaRef}
                  onSubmit={stableOnSubmit}
                  onPaste={stableOnPaste}
                  onValueChange={stableOnValueChange}
                  isChatting={isChatting}
                  placeholder={resultBlocksExist ? 'Edita, agrega o pregunta...' : 'Describe el documento a crear...'}
                  hasAttachment={Boolean(chatAttachment || chatImageAttachment.length || hasMediaAttachments)}
                  onStop={onStop}
                  onEnhancePrompt={onEnhancePrompt}
                  variant="embedded"
                />
              </div>

              {/* Each select sizes to its own value; on a narrow panel the row wraps instead of clipping. */}
              <div className="mt-1 flex min-h-6 flex-wrap items-center gap-x-1.5 gap-y-0.5 pt-1 text-[11px] text-slate-500">
                <div ref={attachMenuRef} className="relative flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    title="Adjuntar archivo o carpeta"
                    aria-expanded={attachMenuOpen}
                    disabled={isChatting}
                    onClick={() => setAttachMenuOpen(prev => !prev)}
                    className="flex h-5 w-5 items-center justify-center rounded text-slate-500 transition-all hover:bg-white/70 hover:text-indigo-600 disabled:opacity-30"
                  >
                    {isLoadingAttachment ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  </button>
                  {attachMenuOpen && (
                    <div
                      className="absolute bottom-full left-0 mb-1 w-44 bg-white border border-neutral-200 rounded-xl shadow-lg overflow-hidden z-50"
                      onMouseLeave={() => setAttachMenuOpen(false)}
                    >
                      {mediaControls ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setAttachMenuOpen(false);
                              document.getElementById('chat-media-files')?.click();
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-neutral-700 hover:bg-blue-50 hover:text-blue-700 transition-all disabled:opacity-40"
                          >
                            <Paperclip className="w-4 h-4 shrink-0" />
                            Subir archivo
                          </button>
                          <button
                            type="button"
                            title="Código, documentos o datos para que el asistente los lea; también puedes arrastrar la carpeta al chat"
                            onClick={() => {
                              setAttachMenuOpen(false);
                              document.getElementById('chat-project-folder')?.click();
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-neutral-700 hover:bg-blue-50 hover:text-blue-700 transition-all disabled:opacity-40"
                          >
                            <FolderGit2 className="w-4 h-4 shrink-0" />
                            Subir carpeta
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isLoadingAttachment}
                            onClick={() => {
                              setAttachMenuOpen(false);
                              chatPdfRef.current?.click();
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-neutral-700 hover:bg-blue-50 hover:text-blue-700 transition-all disabled:opacity-40"
                          >
                            <Paperclip className="w-4 h-4 shrink-0" />
                            Archivo / PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAttachMenuOpen(false);
                              chatImageRef.current?.click();
                            }}
                            className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-neutral-700 hover:bg-blue-50 hover:text-blue-700 transition-all disabled:opacity-40"
                          >
                            <ImagePlus className="w-4 h-4 shrink-0" />
                            Imagen
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  title="Modo plan: responde con estrategia y no modifica el documento"
                  disabled={isChatting}
                  onClick={() => setChatMode('plan')}
                  className={`h-5 rounded px-1 font-semibold transition-all disabled:opacity-50 ${chatMode === 'plan' ? 'text-indigo-700' : 'text-slate-400 hover:text-slate-600'}`}
                >
                  Plan
                </button>
                <button
                  type="button"
                  title="Modo edit: permite aplicar cambios al documento"
                  disabled={isChatting}
                  onClick={() => setChatMode('edit')}
                  className={`h-5 rounded px-1 font-semibold transition-all disabled:opacity-50 ${chatMode === 'edit' ? 'text-blue-700' : 'text-slate-400 hover:text-slate-600'}`}
                >
                  Act
                </button>

                <span className="text-slate-300">·</span>

                <label className="flex min-w-0 items-center gap-1">
                  {aiProvider === 'openai-api' || aiProvider === 'anthropic-api' ? <span className="truncate text-slate-500">Modelo API ↑</span> : aiProvider === 'ollama' ? (
                    <input
                      value={ollamaModelInput}
                      disabled={isChatting}
                      onChange={e => {
                        setOllamaModelInput(e.target.value);
                        if (typeof window !== 'undefined') localStorage.setItem('apa-ollama-model', e.target.value.trim());
                      }}
                      className="field-sizing-content min-w-[4rem] max-w-[10rem] bg-transparent font-medium text-slate-700 outline-none placeholder:text-slate-400 disabled:opacity-60"
                      placeholder="modelo"
                      title="Modelo"
                    />
                  ) : (
                    <select
                      value={currentModelLabel}
                      disabled={isChatting}
                      onChange={e => {
                        const value = e.target.value;
                        if (aiProvider === 'openai-codex') {
                          setCodexModelInput(value);
                          if (typeof window !== 'undefined') localStorage.setItem('apa-codex-model', value);
                        } else if (aiProvider === 'gemini-api') {
                          setGeminiApiPrimaryModel(value as GeminiRestModelId);
                        } else if (aiProvider === 'gemini-cli') {
                          setGeminiCliPrimaryModel(value as GeminiRestModelId);
                        } else if (aiProvider === 'github-copilot') {
                          setGithubCopilotModel(value as GitHubCopilotModelId);
                          if (typeof window !== 'undefined') localStorage.setItem('apa-github-copilot-model', value);
                        } else if (aiProvider === 'claude-code') {
                          setClaudeCodeModel(value as ClaudeCodeModelId);
                          if (typeof window !== 'undefined') localStorage.setItem('apa-claude-code-model', value);
                        } else if (aiProvider === 'zai') {
                          setZaiModel(value as ZaiModelId);
                          if (typeof window !== 'undefined') localStorage.setItem('apa-zai-model', value);
                        } else if (aiProvider === 'deepseek') {
                          setDeepseekModel(value as DeepSeekModelId);
                          if (typeof window !== 'undefined') localStorage.setItem('apa-deepseek-model', value);
                        }
                      }}
                      className="field-sizing-content max-w-[10rem] cursor-pointer truncate bg-transparent font-medium text-slate-700 outline-none disabled:cursor-default disabled:opacity-60"
                      title="Modelo"
                    >
                      {(aiProvider === 'openai-codex' ? (codexAccountModels ?? CODEX_MODEL_OPTIONS)
                        : aiProvider === 'gemini-api' ? Array.from(new Set([getGeminiApiPrimaryModel(), ...GEMINI_REST_MODEL_OPTIONS]))
                          : aiProvider === 'gemini-cli' ? GEMINI_CLI_MODEL_OPTIONS
                            : aiProvider === 'github-copilot' ? GITHUB_COPILOT_MODEL_OPTIONS
                              : aiProvider === 'claude-code' ? CLAUDE_CODE_MODEL_OPTIONS
                                : aiProvider === 'zai' ? ZAI_MODEL_OPTIONS
                                  : DEEPSEEK_MODEL_OPTIONS).map(model => <option key={model} value={model}>{model}</option>)}
                    </select>
                  )}
                </label>

                <label className="ml-1 flex min-w-0 items-center">
                  <select
                    value={aiProvider}
                    disabled={isChatting}
                    onChange={e => updateProvider(e.target.value as AiProviderId)}
                    className="field-sizing-content max-w-[9rem] cursor-pointer truncate bg-transparent font-medium text-slate-400 outline-none disabled:cursor-default disabled:opacity-60"
                    title="Proveedor"
                  >
                    {providerOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>

                {(aiProvider === 'openai-codex' || (aiProvider === 'github-copilot' && githubCopilotReasoningEffortOptions.length > 0)) && (
                  <>
                    <label className="ml-1 flex min-w-0 items-center">
                    <select
                      value={aiProvider === 'openai-codex' ? codexReasoningEffort : githubCopilotReasoningEffort}
                      disabled={isChatting}
                      onChange={e => {
                        if (aiProvider === 'openai-codex') {
                          const value = e.target.value as CodexReasoningEffort;
                          setCodexReasoningEffort(value);
                          if (typeof window !== 'undefined') localStorage.setItem('apa-codex-reasoning-effort', value);
                        } else {
                          const value = e.target.value as GitHubCopilotReasoningEffort;
                          setGithubCopilotReasoningEffort(value);
                          if (typeof window !== 'undefined') localStorage.setItem('apa-github-copilot-reasoning-effort', value);
                        }
                      }}
                      className="field-sizing-content cursor-pointer bg-transparent font-medium text-slate-600 outline-none disabled:cursor-default disabled:opacity-60"
                      title="Nivel de esfuerzo"
                    >
                      {(aiProvider === 'openai-codex' ? ['low', 'medium', 'high', 'xhigh'] : githubCopilotReasoningEffortOptions).map(option => (
                        <option key={option} value={option}>{option}</option>
                      ))}
                    </select>
                    </label>
                  </>
                )}
              </div>
            </div>
          </form>
        </>
      )}
    </aside>
  );
}

/**
 * Corrige tablas markdown que el LLM escribe sin saltos de línea entre filas.
 * Solo aplica el fix seguro: "||" como delimitador de fila.
 * La reparación principal ocurre en el servidor (fixMarkdownTablesInText).
 */
function fixInlineMarkdownTables(text: string): string {
  if (!text.includes('|')) return text;
  // "||" es un delimitador de fila en tablas inline (celda vacía entre dos pipes).
  // Es seguro porque "||" nunca aparece en texto normal.
  return text.replace(/\|\|/g, '|\n|');
}

/**
 * Normaliza markdown generado por el LLM para que ReactMarkdown lo renderice
 * correctamente:
 *
 * 1. Separa con línea en blanco las líneas que empiezan con marcadores de
 *    bloque (**, ##, -, 1., >) cuando la línea anterior no está vacía.
 *
 * 2. Inserta un espacio antes de ** o * que cierran inmediatamente después
 *    de una URL. El autolinkeo GFM consume los asteriscos como parte del
 *    link si están pegados, rompiendo el bold/italic resultante.
 *    Ejemplo: "https://example.com/**" -> "https://example.com/ **"
 */
function normalizeMarkdownForChat(text: string): string {
  if (!text) return text;
  const result = text.replace(/(https?:\/\/[^\s)>"']+?)(\.?\*{1,2}(?!\w))/g, (_m: string, url: string, marker: string) => url + ' ' + marker);
  const segs = result.split('\n');
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const prev = out[out.length - 1];
    const isBlockStart = /^(#{1,6}\s|\*\*|[-*+]\s|\d+\.\s|>\s)/.test(seg.trimStart());
    if (isBlockStart && prev !== undefined && prev.trim() !== '') {
      out.push('');
    }
    out.push(seg);
  }
  return out.join('\n');
}

function separateGluedMarkdownTables(text: string): string {
  if (!text.includes('|')) return text;
  const lines = text.split('\n');

  return lines
    .map((line, index) => {
      const trimmed = line.trimStart();
      const nextLine = lines[index + 1]?.trim() ?? '';
      const nextIsSeparator = /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/.test(nextLine);
      if (!nextIsSeparator || trimmed.startsWith('|')) return line;

      const pipeIndex = line.indexOf('|');
      if (pipeIndex <= 0) return line;

      const before = line.slice(0, pipeIndex).trimEnd();
      const tableRow = line.slice(pipeIndex).trimStart();
      if (!before || (tableRow.match(/\|/g)?.length ?? 0) < 2) return line;

      return `${before}\n\n${tableRow}`;
    })
    .join('\n');
}

function compactBrokenMarkdownTableBlocks(text: string): string {
  if (!text.includes('|')) return text;
  const lines = text.split('\n');
  const output: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const tableLike = line.trim().startsWith('|') || /^[\s|:-]+$/.test(line.trim());
    if (!tableLike) {
      output.push(line);
      index += 1;
      continue;
    }

    const block: string[] = [];
    while (index < lines.length) {
      const current = lines[index];
      const trimmed = current.trim();
      const isBlank = trimmed === '';
      const isTableLine = trimmed.includes('|') || /^[|:-]+$/.test(trimmed);
      if (!isBlank && !isTableLine) break;
      block.push(current);
      index += 1;
    }

    const needsRepair = block.some(row => {
      const trimmed = row.trim();
      return trimmed === '' || trimmed === '|' || (trimmed.includes('|') && !trimmed.startsWith('|'));
    });
    let compacted = block
      .map(row => row.trim())
      .filter(row => row !== '' && row !== '|');
    const pipeRows = compacted.filter(row => row.includes('|'));
    if (needsRepair && pipeRows.length >= 2) {
      compacted = normalizeBrokenTableRows(compacted);
      output.push(compacted.join('\n'));
    } else {
      output.push(...block);
    }
  }

  return output.join('\n');
}

function countPipeCells(line: string): number {
  return line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cell => cell.trim())
    .filter(Boolean).length;
}

function isSeparatorRow(line: string): boolean {
  const cells = line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cell => cell.trim())
    .filter(Boolean);
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

function normalizeBrokenTableRows(rows: string[]): string[] {
  const separatorIndex = rows.findIndex(isSeparatorRow);
  if (separatorIndex <= 0) return rows;

  const separatorCells = countPipeCells(rows[separatorIndex]);
  const headerCells = countPipeCells(rows[separatorIndex - 1]);
  const firstDataRow = rows.slice(separatorIndex + 1).find(row => row.includes('|'));
  const firstDataCell = firstDataRow
    ?.replace(/^\|/, '')
    .split('|')[0]
    ?.trim();
  const rowsForNormalization = rows.filter((row, rowIndex) => (
    rowIndex <= separatorIndex || !isSeparatorRow(row.trim())
  ));

  const normalizedRows = rowsForNormalization.map(row => {
    const trimmed = row.trim();
    if (isSeparatorRow(trimmed)) return `| ${Array.from({ length: countPipeCells(trimmed) }, () => '---').join(' | ')} |`;
    const withLeadingPipe = trimmed.startsWith('|') ? trimmed : `| ${trimmed}`;
    return withLeadingPipe.endsWith('|') ? withLeadingPipe : `${withLeadingPipe} |`;
  });

    if (
      separatorCells === headerCells + 1 &&
      firstDataCell &&
      /^\d+\.?$/.test(firstDataCell)
    ) {
      normalizedRows[separatorIndex - 1] = normalizedRows[separatorIndex - 1].replace(/^\|/, '| N.º |');
    }

  return normalizedRows;
}

function cleanupOrphanPipeRows(text: string): string {
  if (!text.includes('|')) return text;
  const lines = text.split('\n');
  const output: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    const previous = output[output.length - 1]?.trim() ?? '';
    const next = lines[index + 1]?.trim() ?? '';
    const previousIsTableRow = previous.includes('|') && previous !== '|';
    const nextIsTableRow = next.includes('|') && next !== '|';

    if (trimmed === '|') {
      continue;
    }

    if (
      /^\|\s*:?-{3,}:?\s*\|$/.test(trimmed) &&
      !previousIsTableRow &&
      !nextIsTableRow
    ) {
      output.push('---');
      continue;
    }

    output.push(lines[index]);
  }

  return output.join('\n');
}

function normalizeGluedLists(text: string): string {
  const dash = '[-\u2010-\u2015\u2212]';
  return text
    .replace(new RegExp(`(:)\\s*${dash}\\s*([A-Z]):`, 'g'), '$1\n$2:')
    .replace(new RegExp(`(APA\\s+7:)\\s*${dash}\\s*([A-Z]:)`, 'gi'), '$1\n$2')
    .replace(new RegExp(`(^|\\n)\\s*${dash}\\s*([A-Z]):`, 'g'), '$1$2:')
    .replace(/([^:\n][\p{L}0-9)][.!?]?)\s*-\s+([\p{L}0-9*])/gu, '$1\n- $2')
    // Only a list glued on the same line; existing line breaks stay as written.
    .replace(/([!?])[ \t]*(\d+\.\s+[\p{L}0-9*])/gu, '$1\n$2');
}

function normalizeGluedNumberedLists(text: string): string {
  return text
    .split('\n')
    .map(line => {
      const markers = [...line.matchAll(/\s+\d+\.\s+(?!\d)[\p{L}0-9*]/gu)];
      if (markers.length < 2) return line;
      return line.replace(/\s+(\d+\.\s+(?!\d)[\p{L}0-9*])/gu, '\n$1');
    })
    .join('\n');
}

function separateKnownSummaryTitles(text: string): string {
  const titles = [
    'Correcciones aplicadas',
    'Referencias huérfanas eliminadas',
    'URLs agregadas a referencias incompletas',
    'Corrección de formato en cita',
    'Todo en regla.',
  ];

  return titles.reduce((current, title) => {
    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return current
      .replace(new RegExp(`([^\\n])(${escaped})(?=[A-ZÁÉÍÓÚÑ])`, 'g'), '$1\n\n$2')
      .replace(new RegExp(`(${escaped})(?=[A-ZÁÉÍÓÚÑ])`, 'g'), '$1\n\n');
  }, text);
}

function separateClosingSummary(text: string): string {
  return text.replace(/([a-záéíóúñ])Todo en regla\./gi, '$1\n\nTodo en regla.');
}

function convertTabbedBlocksToMarkdownTables(text: string): string {
  if (!text.includes('\t')) return text;
  const lines = text.split('\n');
  const output: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.includes('\t')) {
      output.push(line);
      continue;
    }

    const block: string[] = [];
    while (index < lines.length && lines[index].includes('\t')) {
      block.push(lines[index]);
      index += 1;
    }
    index -= 1;

    const rows = block
      .map(row => row.split('\t').map(cell => cell.trim()))
      .filter(row => row.length >= 2 && row.some(Boolean));
    const width = Math.max(...rows.map(row => row.length));

    if (rows.length < 2 || width < 2) {
      output.push(...block);
      continue;
    }

    output.push(
      rows
        .map(row => {
          const padded = Array.from({ length: width }, (_, cellIndex) => row[cellIndex] ?? '');
          return `| ${padded.join(' | ')} |`;
        })
        .flatMap((row, rowIndex) => (
          rowIndex === 0
            ? [row, `| ${Array.from({ length: width }, () => '---').join(' | ')} |`]
            : [row]
        ))
        .join('\n'),
    );
  }

  return output.join('\n');
}

function autolinkBareUrls(text: string): string {
  // A "(" right after "]" opens the destination of a markdown link that is already written.
  return text.replace(/(^|[\s]|(?<!\])\()((?:https?:\/\/|www\.)[^\s<>\)*]+)(?=$|[\s).,;:!?*])/g, (_match, prefix: string, rawUrl: string) => {
    const href = rawUrl.startsWith('www.') ? `https://${rawUrl}` : rawUrl;
    return `${prefix}[${rawUrl}](${href})`;
  });
}

function normalizeBoldQuestionBlocks(text: string): string {
  return text
    .replace(/([^\n])(\*\*¿)/g, '$1\n\n$2')
    .replace(/(\*\*[^*\n]+[?:]\*\*)(?=\S)/g, '$1\n\n')
    .split('\n')
    .map(line => {
      const markerCount = line.match(/\*\*/g)?.length ?? 0;
      return markerCount % 2 === 1 ? line.replace(/\*\*\s*$/, '') : line;
    })
    .join('\n');
}

function separateGluedBoldText(text: string): string {
  // The span is matched whether or not text is glued to it, and the glue is checked
  // afterwards. Requiring the glue inside the pattern would make a span that is not
  // glued fail and let the engine pair its closing marker with the next opening one.
  let result = text.replace(/(\*\*|__)([^\*\n_]+?)\1(?=([\p{L}\d])?)/gu, (match, mark: string, body: string, glued?: string) => (
    glued ? `${mark}${body}${mark} ` : match
  ));
  // A bold label glued to its value on the next line, unless that line starts
  // its own block (list item, heading, quote): joining it would merge list items.
  result = result.replace(/(\*\*|__)([^\*\n_]+?)\1(\r?\n(?![ \t]*(?:\d+[.)][ \t]|[-*+][ \t]|#|>))(?=[\p{L}\d]))?/gu, (match, mark: string, body: string, lineBreak?: string) => (
    lineBreak ? `${mark}${body}${mark} ` : match
  ));
  return result;
}



export function normalizeChatMarkdown(text: string): string {
  const normalized = autolinkBareUrls(convertTabbedBlocksToMarkdownTables(normalizeGluedNumberedLists(normalizeGluedLists(normalizeBoldQuestionBlocks(separateClosingSummary(separateKnownSummaryTitles(cleanupOrphanPipeRows(compactBrokenMarkdownTableBlocks(separateGluedMarkdownTables(text))))))))))
    .replace(/([^\n#])(\s*#{1,6}\s+)/g, '$1\n\n$2')
    .replace(/([^\n#])(\s*#{1,6})(?=[^#\s])/g, '$1\n\n$2')
    .replace(/(^|\n)(#{1,6})(?=[^#\s])/g, '$1$2 ')
    .replace(/([^\n])((?:Referencias huérfanas eliminadas|URLs agregadas a referencias incompletas|Corrección de formato en cita)(?=[A-ZÁÉÍÓÚÑ]))/g, '$1\n\n$2')
    .replace(/((?:Referencias huérfanas eliminadas|URLs agregadas a referencias incompletas|Corrección de formato en cita))(?=[A-ZÁÉÍÓÚÑ])/g, '$1\n\n')
    .replace(
      /(^|\n)(#{1,6}\s+\d+(?:\.\d+)*\.\s+[^\n:]{3,120}?)(Omisiones?:|Elementos?\s+sobrantes?:|Formato\/Jerarquía:|Formato\/Jerarquia:|Contenido\s+general\s+conforme\.|Jerarquía:|Jerarquia:|Conforme\.)/g,
      '$1$2\n\n$3',
    )
    .replace(/([.!?])(\s*#{1,6}\s+\d)/g, '$1\n\n$2')
    .replace(/([.!?])((?:Omisiones?|Elementos?\s+sobrantes?|Formato\/Jerarquía|Formato\/Jerarquia|Jerarquía|Jerarquia|Conforme):)/g, '$1\n\n$2')
    .replace(/\n{3,}/g, '\n\n');

  return separateGluedBoldText(normalized);
}

type ChatContentPart =
  | { type: 'markdown'; text: string }
  | { type: 'table'; rows: string[][] };

function findLikelyTableStart(text: string): number {
  const patterns = [
    /\|[^|\n]+\|[^|\n]+\|[^|\n]+\|/,
    /\n\s*\|[^|\n]+\|/,
  ];
  const indices = patterns
    .map(pattern => {
      const match = pattern.exec(text);
      return match ? match.index : -1;
    })
    .filter(index => index >= 0);
  return indices.length ? Math.min(...indices) : -1;
}

function splitChatTables(text: string): ChatContentPart[] {
  const fixed = fixInlineMarkdownTables(normalizeChatMarkdown(text));
  const parts: ChatContentPart[] = [];
  let cursor = 0;

  while (cursor < fixed.length) {
    const remaining = fixed.slice(cursor);
    const localStart = findLikelyTableStart(remaining);
    if (localStart === -1) {
      const tail = remaining.trim();
      if (tail) parts.push({ type: 'markdown', text: tail });
      break;
    }

    const start = cursor + localStart;
    const before = fixed.slice(cursor, start).trim();
    if (before) parts.push({ type: 'markdown', text: before });

    let end = fixed.length;
    const afterStart = fixed.slice(start);
    const nextSection = afterStart.search(/\n\s*(?:#{1,6}\s|\d+\.\s|[A-ZÁÉÍÓÚÑ][^\n]{0,80}:)/);
    if (nextSection > 0) end = start + nextSection;

    const candidate = fixed.slice(start, end).trim();
    const rows = parsePipeTableRows(candidate);
    if (rows) {
      parts.push({ type: 'table', rows });
      cursor = end;
    } else {
      parts.push({ type: 'markdown', text: fixed.slice(start, start + 1) });
      cursor = start + 1;
    }
  }

  return parts;
}

function ChatTable({ rows }: { rows: string[][] }) {
  const [header, ...bodyRows] = rows;
  const renderCell = (cell: string) => (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        p: ({ children }) => <>{children}</>,
        a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">{children}</a>,
      }}
    >
      {autolinkBareUrls(cell)}
    </ReactMarkdown>
  );

  return (
    <div className="my-2 w-full overflow-x-auto rounded-md border border-neutral-300 bg-white">
      <table className="min-w-full border-collapse text-[11px] leading-snug">
        <thead className="bg-neutral-100">
          <tr>
            {header.map((cell, index) => (
              <th key={index} className="border-b border-neutral-300 px-2 py-1.5 text-left align-bottom font-semibold text-neutral-700">
                <div className="min-w-[7rem] max-w-[16rem] whitespace-normal break-words">{renderCell(cell)}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bodyRows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-neutral-200">
              {header.map((_, cellIndex) => (
                <td key={cellIndex} className="border-t border-neutral-200 px-2 py-1.5 align-top text-neutral-700">
                  <div className="min-w-[7rem] max-w-[16rem] break-words [&_code]:whitespace-pre-wrap [&_code]:break-words">{renderCell(row[cellIndex] ?? '')}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MessageBody({ msg }: { msg: ChatMessage }) {
  if (msg.content === '__thinking__') {
    // The activity card above already shows that the agent is working.
    if (hasAgentActivity(msg)) return null;
    return (
      <div className="leading-relaxed flex flex-col gap-1 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full shrink-0" />
          Analizando...
        </span>
      </div>
    );
  }

  if (msg.content === '__searching__') {
    // The activity card already shows the search step.
    if (hasAgentActivity(msg)) return null;
    return (
      <p role="status" aria-live="polite" className="leading-relaxed flex items-center gap-1.5 text-xs">
        <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
        {msg.activityLabel ?? 'Buscando en internet...'}
      </p>
    );
  }

  if (msg.content === '__verifying__') {
    return (
      <p className="leading-relaxed flex items-center gap-1.5 text-xs">
        <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
        Verificando links...
      </p>
    );
  }

  if (msg.content === '__generating_chart__') {
    return (
      <p className="leading-relaxed flex items-center gap-1.5 text-xs">
        <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
        Generando gráfica con Python/matplotlib...
      </p>
    );
  }

  if (msg.role === 'user') {
    return (
      <div className="leading-relaxed break-words min-w-0">
        {msg.images && msg.images.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {msg.images.map((img, idx) => (
              <Image
                key={idx}
                src={`data:${img.mimeType};base64,${img.data}`}
                alt={img.name}
                title={img.name}
                width={80}
                height={80}
                unoptimized
                className="h-20 w-20 object-cover rounded-lg border border-blue-400/40"
              />
            ))}
          </div>
        )}
        {msg.content && <p className="whitespace-pre-wrap">{msg.content}</p>}
        {msg.selectionPreview && (
          <details className="mt-2 rounded-lg border border-blue-400/40 bg-blue-700/20 text-xs open:bg-blue-700/10">
            <summary className="cursor-pointer select-none px-2.5 py-1.5 font-semibold text-blue-100 list-none flex items-center gap-1.5">
              <span>Selección del canvas</span>
              <span className="ml-auto opacity-60 text-[10px]">?</span>
            </summary>
            <p className="px-2.5 pb-2.5 pt-1 border-t border-blue-400/30 text-blue-100/90 leading-relaxed whitespace-pre-wrap">
              {msg.selectionPreview}
            </p>
          </details>
        )}
      </div>
    );
  }

  return (
    <div className={[
      'leading-relaxed break-words min-w-0',
      // Default markdown styling via child selectors (like canvas/prose)
      '[&_p]:mb-1.5 [&_p]:last:mb-0 [&_p]:leading-relaxed',
      '[&_strong]:font-semibold',
      '[&_em]:italic',
      '[&_ul]:list-disc [&_ul]:pl-4 [&_ul]:mb-1.5 [&_ul]:space-y-0.5',
      '[&_ol]:list-decimal [&_ol]:pl-4 [&_ol]:mb-1.5 [&_ol]:space-y-0.5',
      '[&_li]:leading-relaxed [&_li]:break-words',
      '[&_code]:bg-neutral-100 [&_code]:text-neutral-700 [&_code]:text-[11px] [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_code]:font-mono',
      '[&_pre]:my-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-neutral-200 [&_pre]:bg-neutral-950 [&_pre]:p-2.5',
      '[&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_pre_code]:text-neutral-100 [&_pre_code]:whitespace-pre [&_pre_code]:text-[11px]',
      '[&_blockquote]:border-l-2 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-2 [&_blockquote]:italic [&_blockquote]:opacity-75 [&_blockquote]:my-1',
      '[&_hr]:my-3 [&_hr]:border-0 [&_hr]:border-t [&_hr]:border-neutral-200',
      '[&_h1]:font-bold [&_h1]:text-sm [&_h1]:mb-1',
      '[&_h2]:font-bold [&_h2]:text-sm [&_h2]:mb-1',
      '[&_h3]:font-semibold [&_h3]:text-sm [&_h3]:mb-1',
      // Tables
      '[&_table]:w-full [&_table]:border-collapse [&_table]:text-xs [&_table]:my-2',
      '[&_thead]:bg-neutral-100',
      '[&_tr]:border-b [&_tr]:border-neutral-200',
      '[&_th]:border [&_th]:border-neutral-300 [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_th]:text-neutral-700 [&_th]:whitespace-nowrap',
      '[&_td]:border [&_td]:border-neutral-300 [&_td]:px-2 [&_td]:py-1 [&_td]:align-top [&_td]:break-words',
    ].join(' ')}>
      {splitChatTables(msg.content).map((part, index) => (
        part.type === 'table' ? (
          <ChatTable key={`table-${index}`} rows={part.rows} />
        ) : (
          <ReactMarkdown
            key={`markdown-${index}`}
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">{children}</a>,
              hr: () => <hr aria-hidden="true" />,
            }}
          >
            {normalizeMarkdownForChat(part.text)}
          </ReactMarkdown>
        )
      ))}
    </div>
  );
}
