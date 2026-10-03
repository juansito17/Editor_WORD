import React, { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { AnimatePresence, motion } from 'framer-motion';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bot,
  Brain,
  ChevronDown,
  FilePlus,
  ImagePlus,
  Loader2,
  MessageSquare,
  Paperclip,
  Plus,
  PlusCircle,
  Undo2,
  User,
  Wrench,
  X,
  Check,
} from 'lucide-react';
import { type AiProviderId } from '@/lib/llm/registry';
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
import {
  getDisplayStepState,
  getProcessSummary,
  repairVisibleText,
  type ChatImageAttachment,
  type ChatMessage,
  type ReasoningStep,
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
  onRejectPlan: (messageIndex: number) => void;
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
  onRejectPlan,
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
  if (!isOpen) return null;

  const providerOptions: Array<{ value: AiProviderId; label: string }> = [
    { value: 'openai-api', label: 'OpenAI API' },
    { value: 'anthropic-api', label: 'Anthropic API' },
    { value: 'openai-codex', label: 'Codex' },
    { value: 'gemini-api', label: 'Gemini API' },
    { value: 'gemini-cli', label: 'Gemini CLI' },
    { value: 'github-copilot', label: 'Copilot' },
    { value: 'claude-code', label: 'Claude Code' },
    { value: 'zai', label: 'Z.AI' },
    { value: 'deepseek', label: 'DeepSeek' },
    { value: 'ollama', label: 'Ollama' },
  ];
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
        if (onFilesDrop) { onFilesDrop(Array.from(e.dataTransfer.files)); return; }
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

            {chatThread.map((msg, i) => {
              if (msg.content === '__checkpoint__') return null;
              const isPendingPlanningMessage = msg.role === 'assistant'
                && (
                  msg.planApproval?.status === 'pending'
                  || (!msg.planApproval
                    && msg.taskPlan?.taskType === 'planning_edit'
                    && /Plan de edici[oó]n pendiente de aprobaci[oó]n|Apruebas que pase a modo Edit/i.test(msg.content))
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
                      onClick={() => setRestoreDialog({
                        id: prevCheckpoint.id,
                        label: prevCheckpoint.label,
                        pendingInput: typeof msg.content === 'string' ? msg.content : '',
                        pendingImages: msg.images ?? [],
                      })}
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
                      ? <MessageProcessCard index={i} msg={msg} expandedThoughts={expandedThoughts} setExpandedThoughts={setExpandedThoughts} />
                      : null}
                    <MessageBody msg={msg} />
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
                    {msg.role === 'assistant' && msg.costInfo && (
                      <div className="mt-1.5 border-t border-neutral-100 pt-1.5 text-[10px] text-neutral-400">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                          <span className="font-medium text-neutral-500">${msg.costInfo.totalCost.toFixed(6)} USD</span>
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
                          <span>{(msg.costInfo.billableInputTokens ?? Math.max(0, msg.costInfo.inputTokens - (msg.costInfo.cacheHitTokens ?? 0))).toLocaleString()} entrada facturable</span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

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
                accept=".pdf,application/pdf"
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

              <div className="mt-1 flex h-6 items-center gap-1.5 pt-1 text-[11px] text-slate-500">
                <div ref={attachMenuRef} className="relative shrink-0">
                  <button
                    type="button"
                    title="Adjuntar archivo o imagen"
                    disabled={isChatting}
                    onClick={() => mediaControls ? document.getElementById('chat-media-files')?.click() : setAttachMenuOpen(prev => !prev)}
                    className="flex h-5 w-5 items-center justify-center rounded text-slate-500 transition-all hover:bg-white/70 hover:text-indigo-600 disabled:opacity-30"
                  >
                    {isLoadingAttachment ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  </button>
                  {attachMenuOpen && (
                    <div
                      className="absolute bottom-full left-0 mb-1 w-44 bg-white border border-neutral-200 rounded-xl shadow-lg overflow-hidden z-50"
                      onMouseLeave={() => setAttachMenuOpen(false)}
                    >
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

                <label className="flex min-w-0 flex-1 items-center gap-1">
                  {aiProvider === 'openai-api' || aiProvider === 'anthropic-api' ? <span className="truncate text-slate-500">Modelo API ↑</span> : aiProvider === 'ollama' ? (
                    <input
                      value={ollamaModelInput}
                      disabled={isChatting}
                      onChange={e => {
                        setOllamaModelInput(e.target.value);
                        if (typeof window !== 'undefined') localStorage.setItem('apa-ollama-model', e.target.value.trim());
                      }}
                      className="min-w-0 bg-transparent font-medium text-slate-700 outline-none placeholder:text-slate-400 disabled:opacity-60"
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
                      className="min-w-0 bg-transparent font-medium text-slate-700 outline-none disabled:opacity-60"
                      title="Modelo"
                    >
                      {(aiProvider === 'openai-codex' ? CODEX_MODEL_OPTIONS
                        : aiProvider === 'gemini-api' ? Array.from(new Set([getGeminiApiPrimaryModel(), ...GEMINI_REST_MODEL_OPTIONS]))
                          : aiProvider === 'gemini-cli' ? GEMINI_CLI_MODEL_OPTIONS
                            : aiProvider === 'github-copilot' ? GITHUB_COPILOT_MODEL_OPTIONS
                              : aiProvider === 'claude-code' ? CLAUDE_CODE_MODEL_OPTIONS
                                : aiProvider === 'zai' ? ZAI_MODEL_OPTIONS
                                  : DEEPSEEK_MODEL_OPTIONS).map(model => <option key={model} value={model}>{model}</option>)}
                    </select>
                  )}
                </label>

                <label className="flex min-w-0 max-w-[34%] items-center">
                  <select
                    value={aiProvider}
                    disabled={isChatting}
                    onChange={e => updateProvider(e.target.value as AiProviderId)}
                    className="min-w-0 bg-transparent font-medium text-slate-400 outline-none disabled:opacity-60"
                    title="Proveedor"
                  >
                    {providerOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>

                {(aiProvider === 'openai-codex' || (aiProvider === 'github-copilot' && githubCopilotReasoningEffortOptions.length > 0)) && (
                  <>
                    <span className="text-slate-300">·</span>
                    <label className="flex min-w-0 items-center">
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
                      className="bg-transparent font-medium text-slate-600 outline-none disabled:opacity-60"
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

function MessageProcessCard({
  index,
  msg,
  expandedThoughts,
  setExpandedThoughts,
}: {
  index: number;
  msg: ChatMessage;
  expandedThoughts: Set<number>;
  setExpandedThoughts: React.Dispatch<React.SetStateAction<Set<number>>>;
}) {
  const isOpen = expandedThoughts.has(index);
  const baseSteps: ReasoningStep[] = msg.reasoningSteps ?? [];
  const msgFinished = typeof msg.content === 'string' &&
    msg.content !== '' &&
    msg.content !== '__thinking__' &&
    msg.content !== '__searching__' &&
    msg.content !== '__checkpoint__';

  const baseHasThoughts = baseSteps.some(step => step.phase === 'thought');
  const maxBaseStepIndex = baseSteps.reduce((max, step) => Math.max(max, Number(step.stepIndex) || 0), 0);
  const fallbackThoughtSteps: ReasoningStep[] = baseHasThoughts
    ? []
    : (msg.thoughts ?? []).map((thought, thoughtIdx) => ({
        phase: 'thought' as const,
        stepIndex: maxBaseStepIndex + 0.01 + thoughtIdx / 100,
        label: `Pensamiento ${thoughtIdx + 1}`,
        detail: summarizeProcessText(repairVisibleText(thought), 180),
        fullText: thought,
        status: 'completed' as const,
        outcome: 'ok' as const,
      }));
  const liveThinkingStep: ReasoningStep[] = msg.thinkingStream && msg.content === '__thinking__'
    ? [{
        phase: 'thought',
        stepIndex: maxBaseStepIndex + fallbackThoughtSteps.length + 0.05,
        label: 'Pensando...',
        detail: summarizeProcessText(repairVisibleText(msg.thinkingStream), 180),
        fullText: msg.thinkingStream,
        status: 'running',
      }]
    : [];
  const rawSteps = [...baseSteps, ...fallbackThoughtSteps, ...liveThinkingStep].sort((a, b) => a.stepIndex - b.stepIndex);
  const steps = rawSteps.map((step, stepIdx) => {
    if (step.status !== 'running' || stepIdx === rawSteps.length - 1) return step;
    return { ...step, status: 'completed' as const, outcome: step.outcome ?? 'ok' as const };
  });
  const { counts, activeStep, headerLabel, totalCount } = getProcessSummary(steps, msgFinished, msg.taskPlan);
  const safeHeaderLabel = repairVisibleText(headerLabel);
  const safeActiveDetail = repairVisibleText(activeStep?.detail);
  const hasRunning = counts.running > 0;
  const hasPending = counts.pending > 0;
  const hasFailures = counts.failed > 0;
  const planCount = msg.taskPlan?.steps.length ?? 0;
  const visibleTotal = Math.max(totalCount, planCount, 1);
  const progressValue = Math.max(8, Math.min(100, Math.round((counts.completed / visibleTotal) * 100)));
  const activeSummary = activeStep?.phase === 'thought'
    ? 'Organizando la respuesta y revisando el contexto disponible.'
    : safeActiveDetail;
  const statusLabel = hasFailures
    ? 'Revisar'
    : hasRunning
      ? 'En curso'
      : hasPending
        ? 'Preparando'
        : 'Completado';
  const processTone = hasFailures
    ? 'text-amber-700'
    : hasRunning
      ? 'text-blue-600'
      : hasPending
        ? 'text-sky-600'
        : 'text-neutral-600';

  return (
    <div className="mb-2 min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white text-xs shadow-sm">
      <button
        type="button"
        onClick={() => setExpandedThoughts(prev => {
          const next = new Set(prev);
          if (next.has(index)) next.delete(index);
          else next.add(index);
          return next;
        })}
        className="group w-full cursor-pointer select-none px-3 py-2.5 text-left transition-colors hover:bg-slate-50/80"
      >
        <div className="flex items-start gap-2">
          {hasFailures ? (
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-50 text-[11px] font-semibold text-amber-600">!</span>
          ) : hasRunning ? (
            <span className="mt-0.5 shrink-0 inline-block h-4 w-4 rounded-full border-2 border-blue-400 border-t-transparent animate-spin" />
          ) : hasPending ? (
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center text-sky-500">
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
            </span>
          ) : (
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
              <Check className="h-3 w-3 stroke-[3]" />
            </span>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <div className={`min-w-0 flex-1 truncate text-[12px] font-semibold ${processTone}`}>{safeHeaderLabel}</div>
              <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
                hasFailures ? 'bg-amber-50 text-amber-700'
                  : hasRunning ? 'bg-blue-50 text-blue-700'
                    : hasPending ? 'bg-sky-50 text-sky-700'
                      : 'bg-emerald-50 text-emerald-700'
              }`}>
                {statusLabel}
              </span>
            </div>
            {(activeStep?.detail || totalCount > 0 || planCount > 0) && (
              <div className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug text-neutral-500">
                {activeStep?.detail
                  ? activeSummary
                  : totalCount > 0
                    ? `${counts.completed} listo${counts.completed !== 1 ? 's' : ''} · ${counts.pending} pendiente${counts.pending !== 1 ? 's' : ''}${counts.failed > 0 ? ` · ${counts.failed} alerta${counts.failed !== 1 ? 's' : ''}` : ''}`
                    : `${planCount} paso${planCount !== 1 ? 's' : ''} planificado${planCount !== 1 ? 's' : ''}`}
              </div>
            )}
            {(totalCount > 0 || planCount > 0) && (
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${hasFailures ? 'bg-amber-400' : hasRunning ? 'bg-blue-500' : 'bg-emerald-500'}`}
                  style={{ width: `${hasRunning || hasPending ? progressValue : 100}%` }}
                />
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1 pt-0.5">
            <span className="text-[10px] tabular-nums text-neutral-400">{totalCount > 0 ? totalCount : planCount}</span>
            <ChevronDown className={`h-3.5 w-3.5 text-neutral-400 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
          </div>
        </div>
      </button>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="overflow-hidden"
          >
            <div className="border-t border-slate-100 bg-slate-50/40 px-3 pb-3 pt-2">
              {msg.taskPlan && (
                <div className="mb-3 rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                  <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-neutral-400">
                    <span className="font-semibold uppercase tracking-wide">Plan</span>
                    <span>{msg.taskPlan.steps.length} paso{msg.taskPlan.steps.length !== 1 ? 's' : ''}</span>
                    <span>·</span>
                    <span>{msg.taskPlan.estimatedLoops === 1 ? '1 iteración estimada' : `${msg.taskPlan.estimatedLoops} iteraciones estimadas`}</span>
                    {msg.taskPlan.selectedSkills.length > 0 && (
                      <>
                        <span>·</span>
                        <span>{msg.taskPlan.selectedSkills.length} habilidad{msg.taskPlan.selectedSkills.length !== 1 ? 'es' : ''}</span>
                      </>
                    )}
                  </div>
                  {msg.taskPlan.steps.length > 0 && (
                    <ol className="space-y-1 text-[10.5px] text-neutral-600">
                      {msg.taskPlan.steps.slice(0, 6).map((planStep, planIdx) => (
                        <li key={planIdx} className="flex gap-2">
                          <span className="w-4 shrink-0 tabular-nums text-neutral-300">{planIdx + 1}.</span>
                          <span className="min-w-0 flex-1">{repairVisibleText(planStep)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )}

              {steps.length > 0 && (
                <div className="relative">
                  <div className="absolute bottom-2 left-[7px] top-2 w-px bg-slate-200" />
                  <div className="space-y-2">
                    {steps.map((step, stepIdx) => {
                      const safeStepLabel = repairVisibleText(step.label);
                      const safeStepDetail = repairVisibleText(step.detail);
                      const safeFullText = repairVisibleText(step.fullText);
                      const state = getDisplayStepState(step, msgFinished);
                      const isThoughtStep = step.phase === 'thought';
                      const phaseChanged = stepIdx === 0 || steps[stepIdx - 1]?.phase !== step.phase;
                      const markerClass = isThoughtStep
                        ? 'border-indigo-300 bg-indigo-50 text-indigo-500'
                        : state === 'failed'
                          ? 'border-amber-400 bg-amber-50 text-amber-600'
                          : state === 'running'
                            ? 'border-blue-500 bg-blue-50 text-blue-600'
                            : state === 'completed'
                              ? 'border-emerald-500 bg-emerald-50 text-emerald-600'
                              : 'border-neutral-300 bg-white text-neutral-400';
                      const textColor = isThoughtStep
                        ? 'text-indigo-700'
                        : state === 'failed'
                          ? 'text-amber-700'
                          : state === 'running'
                            ? 'text-blue-700'
                            : 'text-neutral-700';

                      return (
                        <motion.div
                          key={`${step.stepIndex}-${stepIdx}`}
                          initial={{ opacity: 0, y: 4 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.16, delay: Math.min(stepIdx * 0.015, 0.12) }}
                          className="relative pl-6"
                        >
                          {phaseChanged && (
                            <div className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-slate-400">
                              {getPhaseLabel(step.phase)}
                            </div>
                          )}
                          <div className={`absolute left-0 top-4 z-10 flex h-3.5 w-3.5 items-center justify-center rounded-full border ${markerClass}`}>
                            {isThoughtStep ? (
                              <Brain className="h-2.5 w-2.5" />
                            ) : state === 'failed' ? (
                              <span className="text-[9px] font-bold leading-none">!</span>
                            ) : state === 'running' ? (
                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                            ) : state === 'completed' ? (
                              <Check className="h-2.5 w-2.5 stroke-[3]" />
                            ) : (
                              <span className="h-1.5 w-1.5 rounded-full bg-current" />
                            )}
                          </div>

                          <div className="min-w-0 pb-1">
                            <div className={`flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] font-medium ${textColor}`}>
                              <span className="truncate">{safeStepLabel}</span>
                              {state === 'running' && (
                                <span className="h-1.5 w-1.5 rounded-full bg-blue-400 animate-pulse" />
                              )}
                              {step.toolName && (
                                <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-500">
                                  <Wrench className="h-2.5 w-2.5 shrink-0" />
                                  <span className="truncate">{formatToolName(step.toolName)}</span>
                                </span>
                              )}
                            </div>

                            {safeStepDetail && (
                              isThoughtStep ? (
                                <details className="group mt-1">
                                  <summary className="flex cursor-pointer select-none items-center gap-1 text-[10px] text-indigo-500 transition-colors hover:text-indigo-700 list-none">
                                    <span className="min-w-0 flex-1 truncate">{summarizeProcessText(safeStepDetail, 150)}</span>
                                    {safeFullText && (
                                      <span className="shrink-0 text-[9px] tabular-nums text-indigo-300">{safeFullText.length.toLocaleString()} car.</span>
                                    )}
                                    <ChevronDown className="h-3 w-3 shrink-0 text-indigo-300 transition-transform duration-200 group-open:rotate-180" />
                                  </summary>
                                  <div className="mt-1 max-h-44 overflow-y-auto break-words [overflow-wrap:anywhere] rounded-md bg-indigo-50/60 px-2 py-1.5 text-[10px] leading-relaxed text-slate-600 whitespace-pre-wrap">
                                    {safeFullText || safeStepDetail}
                                    {state === 'running' && (
                                      <span className="ml-0.5 inline-block h-3 w-1 bg-indigo-400 align-middle animate-pulse" />
                                    )}
                                  </div>
                                </details>
                              ) : (
                                <p title={safeStepDetail} className={`mt-0.5 break-words [overflow-wrap:anywhere] text-[10px] leading-relaxed ${state === 'running' ? 'text-blue-600/80' : 'text-neutral-500'}`}>
                                  {summarizeProcessText(safeStepDetail, 180)}
                                </p>
                              )
                            )}
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function _LegacyMessageProcessCard({
  index,
  msg,
  expandedThoughts,
  setExpandedThoughts,
}: {
  index: number;
  msg: ChatMessage;
  expandedThoughts: Set<number>;
  setExpandedThoughts: React.Dispatch<React.SetStateAction<Set<number>>>;
}) {
  const isOpen = expandedThoughts.has(index);
  const steps: ReasoningStep[] = msg.reasoningSteps ?? [];
  const msgFinished = typeof msg.content === 'string' &&
    msg.content !== '' &&
    msg.content !== '__thinking__' &&
    msg.content !== '__searching__' &&
    msg.content !== '__checkpoint__';
  const { counts, activeStep, headerLabel, totalCount } = getProcessSummary(steps, msgFinished, msg.taskPlan);
  const hasTimelineThoughts = steps.some(step => step.phase === 'thought');
  const safeHeaderLabel = repairVisibleText(headerLabel);
  const safeActiveDetail = repairVisibleText(activeStep?.detail);
  const hasRunning = counts.running > 0;
  const hasPending = counts.pending > 0;
  const hasFailures = counts.failed > 0;
  const processTone = hasFailures
    ? 'text-amber-700'
    : hasRunning
      ? 'text-blue-600'
      : hasPending
        ? 'text-sky-600'
        : 'text-neutral-600';

  // Orden estrictamente cronológico
  const sortedSteps = [...steps].sort((a, b) => a.stepIndex - b.stepIndex);
  const groupedSteps = groupProcessSteps(sortedSteps);

  return (
    <div className="mb-2 overflow-hidden rounded-lg border border-slate-200 bg-white text-xs shadow-sm">
      <button
        onClick={() => setExpandedThoughts(prev => {
          const next = new Set(prev);
          if (next.has(index)) next.delete(index);
          else next.add(index);
          return next;
        })}
        className="w-full cursor-pointer select-none bg-slate-50 px-3 py-2 text-left transition-colors hover:bg-slate-100"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {hasFailures ? (
            <span className="shrink-0 text-amber-500 text-[11px]">!</span>
          ) : hasRunning ? (
            <span className="shrink-0 inline-block w-3 h-3 rounded-full border-2 border-blue-400 border-t-transparent animate-spin" />
          ) : hasPending ? (
            <span className="shrink-0 text-sky-500 text-[11px]">•</span>
          ) : (
            <span className="shrink-0 text-emerald-500 text-[11px]">?</span>
          )}
          <div className="min-w-0">
            <div className={`truncate ${processTone}`}>{safeHeaderLabel}</div>
            {(activeStep?.detail || totalCount > 0 || (msg.taskPlan?.steps?.length ?? 0) > 0) && (
              <div className="truncate text-[10px] text-neutral-400">
                {activeStep?.detail
                  ? safeActiveDetail
                  : totalCount > 0
                    ? `${counts.completed} completado${counts.completed !== 1 ? 's' : ''} - ${counts.pending} pendiente${counts.pending !== 1 ? 's' : ''}${counts.failed > 0 ? ` - ${counts.failed} con alerta` : ''}`
                    : `${msg.taskPlan?.steps?.length ?? 0} paso${(msg.taskPlan?.steps?.length ?? 0) !== 1 ? 's' : ''} planificado${(msg.taskPlan?.steps?.length ?? 0) !== 1 ? 's' : ''}`}
              </div>
            )}
          </div>
        </div>
        <span className={`shrink-0 transition-transform duration-200 text-neutral-400 text-[10px] ${isOpen ? 'rotate-180' : ''}`}>?</span>
      </button>

      {isOpen && (
        <div className="px-2.5 pb-2.5 pt-2 border-t border-neutral-100 space-y-0.5">
          {msg.taskPlan && (
            <div className="mb-2 rounded-md border border-neutral-100 bg-neutral-50 px-2 py-1.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-neutral-500">
                <span className="font-semibold uppercase tracking-wide text-neutral-400">Plan</span>
                <span>{msg.taskPlan.steps.length} paso{msg.taskPlan.steps.length !== 1 ? 's' : ''}</span>
                <span>-</span>
                <span>{msg.taskPlan.estimatedLoops === 1 ? '1 iteración estimada' : `${msg.taskPlan.estimatedLoops} iteraciones estimadas`}</span>
                {msg.taskPlan.selectedSkills.length > 0 && (
                  <>
                    <span>-</span>
                    <span>{msg.taskPlan.selectedSkills.length} habilidad{msg.taskPlan.selectedSkills.length !== 1 ? 'es' : ''}</span>
                  </>
                )}
              </div>
              {msg.taskPlan.steps.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {msg.taskPlan.steps.slice(0, 6).map((planStep, planIdx) => (
                    <span key={planIdx} className="rounded bg-white px-1.5 py-0.5 text-[10px] text-neutral-500 border border-neutral-200">
                      {repairVisibleText(planStep)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {groupedSteps.length > 0 && (
            <div className="space-y-3 py-1">
              {groupedSteps.map(group => (
                <div key={`${group.phase}-${group.startIndex}`} className="space-y-1.5">
                  <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    <span>{getPhaseLabel(group.phase)}</span>
                    <span className="h-px flex-1 bg-slate-100" />
                    <span>{group.steps.length}</span>
                  </div>
                  <div className="space-y-1.5">
                    {group.steps.map((step, stepIdx) => {
                      const safeStepLabel = repairVisibleText(step.label);
                      const safeStepDetail = repairVisibleText(step.detail);
                      const safeFullText = repairVisibleText(step.fullText);
                      const state = getDisplayStepState(step, msgFinished);
                      const isThoughtStep = step.phase === 'thought';

                      const isLast = stepIdx === sortedSteps.length - 1;

                      // Iconos y colores según el estado
                      const statusColor = isThoughtStep
                        ? 'bg-indigo-50 border-indigo-300 text-indigo-500'
                        : state === 'failed'
                        ? 'bg-amber-100 border-amber-400 text-amber-600'
                        : state === 'running'
                          ? 'bg-blue-100 border-blue-500 text-blue-600'
                          : state === 'completed'
                            ? 'bg-emerald-100 border-emerald-500 text-emerald-600'
                            : 'bg-neutral-100 border-neutral-300 text-neutral-400';

                      const textColor = isThoughtStep
                        ? 'text-indigo-700'
                        : state === 'failed'
                        ? 'text-amber-700'
                        : state === 'running'
                          ? 'text-blue-700'
                          : state === 'completed'
                            ? 'text-neutral-800'
                            : 'text-neutral-500';

                      return (
                        <div key={`${step.stepIndex}-${stepIdx}`} className="relative flex items-start gap-2.5 rounded-md border border-slate-200 bg-white px-2.5 py-2">
                          {/* Columna izquierda: Icono y línea */}
                          <div className="relative flex flex-col items-center w-5 shrink-0">
                            <div className={`flex h-5 w-5 items-center justify-center rounded-full border-[1.5px] ${statusColor} z-10 bg-white`}>
                              {isThoughtStep ? (
                                <Brain className="w-3 h-3" />
                              ) : state === 'failed' ? (
                                <span className="text-[10px] font-bold">!</span>
                              ) : state === 'running' ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : state === 'completed' ? (
                                <Check className="w-3 h-3 stroke-[3]" />
                              ) : (
                                <div className="h-1.5 w-1.5 rounded-full bg-neutral-300" />
                              )}
                            </div>
                            {!isLast && (
                              <div className={`absolute top-5 w-[2px] h-[calc(100%+12px)] ${state === 'completed' ? 'bg-emerald-200' : 'bg-neutral-200'}`} />
                            )}
                          </div>

                          {/* Columna derecha: Contenido del paso */}
                          <div className={`flex-1 text-[11px] min-w-0 pt-0.5 ${textColor}`}>
                            <div className={`flex min-w-0 flex-wrap items-center gap-1.5 font-medium ${state === 'running' ? 'font-semibold text-blue-700' : ''}`}>
                              <span className="truncate">{safeStepLabel}</span>
                              {step.toolName && (
                                <span className="inline-flex max-w-full items-center gap-1 rounded bg-slate-50 px-1.5 py-0.5 text-[10px] text-slate-500 ring-1 ring-slate-200">
                                  <Wrench className="h-2.5 w-2.5 shrink-0" />
                                  <span className="truncate">{formatToolName(step.toolName)}</span>
                                </span>
                              )}
                            </div>
                            {safeStepDetail && (
                              isThoughtStep ? (
                                <details className="mt-1 group rounded border border-indigo-100 bg-indigo-50/50">
                                  <summary className="flex cursor-pointer select-none items-center gap-1 px-2 py-1 text-[10px] text-indigo-600 list-none">
                                    <span className="min-w-0 flex-1 truncate">{summarizeProcessText(safeStepDetail, 150)}</span>
                                    {safeFullText && (
                                      <span className="shrink-0 text-[9px] tabular-nums text-indigo-300">{safeFullText.length.toLocaleString()} car.</span>
                                    )}
                                    <ChevronDown className="h-3 w-3 shrink-0 text-indigo-400 transition-transform group-open:rotate-180" />
                                  </summary>
                                  <div className="max-h-44 overflow-y-auto border-t border-indigo-100 px-2 py-1.5 text-[10px] leading-relaxed text-slate-600 whitespace-pre-wrap">
                                    {safeFullText || safeStepDetail}
                                  </div>
                                </details>
                              ) : (
                                <p title={safeStepDetail} className={`mt-1 ${state === 'running' ? 'text-blue-600/80' : 'text-neutral-500'} leading-relaxed`}>
                                  {summarizeProcessText(safeStepDetail, 180)}
                                </p>
                              )
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          {msg.thinkingStream && msg.content === '__thinking__' && (
            <ThinkingStreamPanel text={msg.thinkingStream} isActive />
          )}

          {msg.thoughts && msg.thoughts.length > 0 && !hasTimelineThoughts && (
            <details className="pt-2 border-t border-slate-100 mt-2 group">
              <summary className="flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer select-none list-none hover:text-slate-700 transition-colors">
                <Brain className="h-3 w-3 shrink-0" />
                <span>Detalle del análisis - {msg.thoughts.reduce((sum, thought) => sum + thought.length, 0).toLocaleString()} caracteres</span>
                <ChevronDown className="ml-auto h-3 w-3 transition-transform group-open:rotate-180" />
              </summary>
              <div className="mt-2 max-h-56 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2">
                {msg.thoughts.map((thought, thoughtIdx) => (
                  <p key={thoughtIdx} className="mt-1 first:mt-0 text-[10px] leading-relaxed text-slate-500 whitespace-pre-wrap">
                    {repairVisibleText(thought)}
                  </p>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

function groupProcessSteps(steps: ReasoningStep[]) {
  const groups: Array<{ phase: ReasoningStep['phase']; startIndex: number; steps: ReasoningStep[] }> = [];
  for (const step of steps) {
    const last = groups.at(-1);
    if (last && last.phase === step.phase) {
      last.steps.push(step);
    } else {
      groups.push({ phase: step.phase, startIndex: step.stepIndex, steps: [step] });
    }
  }
  return groups;
}

function getPhaseLabel(phase: ReasoningStep['phase']) {
  switch (phase) {
    case 'plan':
      return 'Planificación';
    case 'skill_route':
      return 'Especialización';
    case 'execute':
      return 'Herramientas';
    case 'verify':
      return 'Verificación';
    case 'reflect':
      return 'Síntesis';
    case 'thought':
      return 'Pensamiento';
    default:
      return 'Proceso';
  }
}

function summarizeProcessText(value: string, limit: number) {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (compact.length <= limit) return compact;
  return `${compact.slice(0, Math.max(0, limit - 1)).trimEnd()}...`;
}

function formatToolName(name: string) {
  return name.replace(/^skill_/, '').replace(/_/g, ' ');
}

/** Panel colapsable que muestra el pensamiento del modelo en streaming (tiempo real). */
function ThinkingStreamPanel({ text, isActive }: { text: string; isActive: boolean }) {
  const [collapsed, setCollapsed] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const prevLenRef = useRef(0);

  // Auto-scroll cuando llega nuevo texto
  useEffect(() => {
    if (text.length > prevLenRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
    prevLenRef.current = text.length;
  }, [text]);

  const charCount = text.length;

  return (
    <div className="rounded-md border border-indigo-100 bg-indigo-50/40 overflow-hidden">
      <button
        type="button"
        onClick={() => setCollapsed(c => !c)}
        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-[10px] font-medium text-indigo-600 hover:bg-indigo-50 transition-colors select-none"
      >
        {isActive ? (
          <span className="shrink-0 inline-block w-3 h-3 rounded-full border-2 border-indigo-400 border-t-transparent animate-spin" />
        ) : (
          <Check className="h-3 w-3 shrink-0 text-emerald-500" />
        )}
        <span className="flex-1 text-left truncate">
          {isActive ? 'Pensando...' : 'Pensamiento completado'}
        </span>
        <span className="text-indigo-300 text-[9px] tabular-nums">{charCount.toLocaleString()} car.</span>
        <ChevronDown
          className={`w-3 h-3 text-indigo-400 transition-transform duration-200 ${collapsed ? '' : 'rotate-180'}`}
        />
      </button>

      {!collapsed && (
        <div
          ref={scrollRef}
          className="max-h-48 overflow-y-auto px-2.5 pb-2 text-[10px] leading-relaxed text-neutral-500 font-mono whitespace-pre-wrap break-words border-t border-indigo-100"
        >
          {repairVisibleText(text)}
          {isActive && (
            <span className="inline-block w-1.5 h-3 bg-indigo-400 animate-pulse ml-0.5 align-middle" />
          )}
        </div>
      )}
    </div>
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
    .replace(/([!?])\s*(\d+\.\s+[\p{L}0-9*])/gu, '$1\n$2');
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
  return text.replace(/(^|[\s(])((?:https?:\/\/|www\.)[^\s<>\)*]+)(?=$|[\s).,;:!?*])/g, (_match, prefix: string, rawUrl: string) => {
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
  let result = text.replace(/(\*\*|__)([^\*\n_]+?)\1([\p{L}\d])/gu, '$1$2$1 $3');
  result = result.replace(/(\*\*|__)([^\*\n_]+?)\1\r?\n([\p{L}\d])/gu, '$1$2$1 $3');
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
      <table className="w-full min-w-[360px] table-fixed border-collapse text-[11px]">
        <thead className="bg-neutral-100">
          <tr>
            {header.map((cell, index) => (
              <th key={index} className="border-b border-neutral-300 px-2 py-1.5 text-left font-semibold text-neutral-700">
                {renderCell(cell)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bodyRows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-neutral-200">
              {header.map((_, cellIndex) => (
                <td key={cellIndex} className="border-t border-neutral-200 px-2 py-1 align-top text-neutral-700 break-words [overflow-wrap:anywhere]">
                  {renderCell(row[cellIndex] ?? '')}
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
    return (
      <div className="leading-relaxed flex flex-col gap-1 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full shrink-0" />
          Analizando...
        </span>
        {msg.thoughts && msg.thoughts.length > 0 && (
          <p className="text-neutral-400 text-[11px] leading-snug mt-0.5 line-clamp-3">
            {repairVisibleText(msg.thoughts[msg.thoughts.length - 1])}
          </p>
        )}
      </div>
    );
  }

  if (msg.content === '__searching__') {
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
