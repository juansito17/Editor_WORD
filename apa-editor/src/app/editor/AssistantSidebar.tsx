import React, { useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bot,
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
  X,
  Check,
} from 'lucide-react';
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

interface AssistantSidebarProps {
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
}

export function AssistantSidebar({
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
}: AssistantSidebarProps) {
  if (!isOpen) return null;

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
          <p className="text-blue-600 font-semibold text-sm">Soltar imagen</p>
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
                  <div className={`max-w-[90%] p-3 rounded-2xl text-sm shadow-sm ${msg.role === 'user'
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
                    {msg.role === 'assistant' && msg.costInfo && (
                      <div className="mt-1.5 pt-1.5 border-t border-neutral-100 text-[10px] text-neutral-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span>💰 ${msg.costInfo.totalCost.toFixed(6)} USD</span>
                        <span className="text-neutral-300">•</span>
                        <span>{msg.costInfo.inputTokens.toLocaleString()} entrada + {msg.costInfo.outputTokens.toLocaleString()} salida</span>
                        <span className="text-neutral-300">•</span>
                        <span className="truncate max-w-[120px]" title={msg.costInfo.model}>{msg.costInfo.model}</span>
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

          <form onSubmit={e => e.preventDefault()} className="bg-white p-4 pt-2 border-t-0">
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

            <div className="relative flex items-center gap-1">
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

              <div ref={attachMenuRef} className="relative shrink-0">
                <button
                  type="button"
                  title="Adjuntar archivo o imagen"
                  disabled={isChatting}
                  onClick={() => setAttachMenuOpen(prev => !prev)}
                  className="rounded-lg p-2 text-slate-500 transition-all hover:bg-indigo-50 hover:text-indigo-600 disabled:opacity-30"
                >
                  {isLoadingAttachment ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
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

              <ChatInputArea
                ref={chatInputAreaRef}
                onSubmit={stableOnSubmit}
                onPaste={stableOnPaste}
                onValueChange={stableOnValueChange}
                isChatting={isChatting}
                placeholder={resultBlocksExist ? 'Edita, agrega o pregunta...' : 'Describe el documento a crear...'}
                hasAttachment={Boolean(chatAttachment || chatImageAttachment.length)}
                onStop={onStop}
                onEnhancePrompt={onEnhancePrompt}
              />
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
  const steps: ReasoningStep[] = msg.reasoningSteps ?? [];
  const msgFinished = typeof msg.content === 'string' &&
    msg.content !== '' &&
    msg.content !== '__thinking__' &&
    msg.content !== '__searching__' &&
    msg.content !== '__checkpoint__';
  const { counts, activeStep, headerLabel, totalCount } = getProcessSummary(steps, msgFinished, msg.taskPlan);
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

  return (
    <div className="mb-2 rounded-lg border border-neutral-200 text-xs overflow-hidden font-mono">
      <button
        onClick={() => setExpandedThoughts(prev => {
          const next = new Set(prev);
          if (next.has(index)) next.delete(index);
          else next.add(index);
          return next;
        })}
        className="w-full cursor-pointer select-none px-3 py-1.5 font-medium text-neutral-500 flex items-center justify-between gap-1.5 hover:bg-neutral-100 transition-colors bg-neutral-50"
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

          {sortedSteps.length > 0 && (
            <div className="relative pl-1.5 space-y-3 py-1">
              {sortedSteps.map((step, stepIdx) => {
                const safeStepLabel = repairVisibleText(step.label);
                const safeStepDetail = repairVisibleText(step.detail);
                const state = getDisplayStepState(step, msgFinished);
                
                const isLast = stepIdx === sortedSteps.length - 1;
                
                // Iconos y colores según el estado
                const statusColor = state === 'failed'
                  ? 'bg-amber-100 border-amber-400 text-amber-600'
                  : state === 'running'
                    ? 'bg-blue-100 border-blue-500 text-blue-600'
                    : state === 'completed'
                      ? 'bg-emerald-100 border-emerald-500 text-emerald-600'
                      : 'bg-neutral-100 border-neutral-300 text-neutral-400';
                      
                const textColor = state === 'failed'
                  ? 'text-amber-700'
                  : state === 'running'
                    ? 'text-blue-700'
                    : state === 'completed'
                      ? 'text-neutral-800'
                      : 'text-neutral-500';

                return (
                  <div key={`${step.stepIndex}-${stepIdx}`} className="relative flex items-start gap-2.5">
                    {/* Columna izquierda: Icono y línea */}
                    <div className="relative flex flex-col items-center w-5 shrink-0">
                      <div className={`flex h-5 w-5 items-center justify-center rounded-full border-[1.5px] ${statusColor} z-10 bg-white`}>
                        {state === 'failed' ? (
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
                    <div className={`flex-1 text-[11px] min-w-0 pt-0.5 pb-2 ${textColor}`}>
                      <div className={`font-medium ${state === 'running' ? 'font-semibold text-blue-700' : ''}`}>{safeStepLabel}</div>
                      {safeStepDetail && (
                        <p className={`mt-1 whitespace-pre-wrap ${state === 'running' ? 'text-blue-600/80' : 'text-neutral-500'} bg-white/50 rounded-sm leading-relaxed`}>
                          {safeStepDetail}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {msg.thinkingStream && msg.content === '__thinking__' && (
            <ThinkingStreamPanel text={msg.thinkingStream} isActive />
          )}

          {msg.thoughts && msg.thoughts.length > 0 && (
            <details className="pt-1.5 border-t border-neutral-100 mt-1.5 group">
              <summary className="flex items-center gap-1.5 text-[11px] italic text-neutral-400 cursor-pointer select-none list-none hover:text-neutral-500 transition-colors">
                <span className="shrink-0 font-semibold not-italic">...</span>
                <span>Detalle del análisis - {msg.thoughts.reduce((sum, thought) => sum + thought.length, 0).toLocaleString()} caracteres</span>
                <span className="ml-auto text-[9px] not-italic group-open:rotate-180 transition-transform">?</span>
              </summary>
              <div className="mt-1.5 pl-4 border-l-2 border-neutral-100">
                {msg.thoughts.map((thought, thoughtIdx) => (
                  <p key={thoughtIdx} className="text-[10px] leading-relaxed text-neutral-400 font-mono whitespace-pre-wrap mt-1">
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
          <span className="shrink-0 text-emerald-500 text-[12px]">✓</span>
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

export function normalizeChatMarkdown(text: string): string {
  return text
    .replace(/([^\n#])(\s*#{1,6})(?=[^#\s])/g, '$1\n\n$2')
    .replace(/(^|\n)(#{1,6})(?=[^#\s])/g, '$1$2 ')
    .replace(
      /(^|\n)(#{1,6}\s+\d+(?:\.\d+)*\.\s+[^\n:]{3,120}?)(Omisiones?:|Elementos?\s+sobrantes?:|Formato\/Jerarquía:|Formato\/Jerarquia:|Contenido\s+general\s+conforme\.|Jerarquía:|Jerarquia:|Conforme\.)/g,
      '$1$2\n\n$3',
    )
    .replace(/([.!?])(\s*#{1,6}\s+\d)/g, '$1\n\n$2')
    .replace(/([.!?])((?:Omisiones?|Elementos?\s+sobrantes?|Formato\/Jerarquía|Formato\/Jerarquia|Jerarquía|Jerarquia|Conforme):)/g, '$1\n\n$2')
    .replace(/\n{3,}/g, '\n\n');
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
  return (
    <div className="my-2 w-full overflow-x-auto rounded-md border border-neutral-300 bg-white">
      <table className="w-full border-collapse text-xs">
        <thead className="bg-neutral-100">
          <tr>
            {header.map((cell, index) => (
              <th key={index} className="border-b border-neutral-300 px-2 py-1.5 text-left font-semibold text-neutral-700 whitespace-nowrap">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bodyRows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-neutral-200">
              {header.map((_, cellIndex) => (
                <td key={cellIndex} className="border-t border-neutral-200 px-2 py-1 align-top text-neutral-700">
                  {row[cellIndex] ?? ''}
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
      <p className="leading-relaxed flex items-center gap-1.5 text-xs">
        <span className="animate-spin inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
        Buscando en internet...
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
      '[&_blockquote]:border-l-2 [&_blockquote]:border-neutral-300 [&_blockquote]:pl-2 [&_blockquote]:italic [&_blockquote]:opacity-75 [&_blockquote]:my-1',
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
            }}
          >
            {part.text}
          </ReactMarkdown>
        )
      ))}
    </div>
  );
}
