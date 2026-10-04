import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Brain, Check, ChevronDown, Loader2 } from 'lucide-react';
import { repairVisibleText, type ChatMessage, type ReasoningStep } from './chatSidebarShared';

/**
 * What the agent did for one answer: its thinking, the tools it ran and the
 * short notes it wrote between them, in order. While the agent works the card
 * is open and the header shows the current action; when it finishes it
 * collapses into a one-line summary.
 */

const PENDING_CONTENT = new Set(['', '__thinking__', '__searching__', '__verifying__', '__checkpoint__']);

function isMessageFinished(msg: ChatMessage): boolean {
  return typeof msg.content === 'string' && !PENDING_CONTENT.has(msg.content);
}

/**
 * Reasoning summaries arrive as Markdown titles (`**Planning…**`), sometimes
 * glued together. Shown as plain text, one title per line.
 */
export function readableThought(value: string): string {
  return value
    .replace(/\*\*\*\*/g, '**\n\n**')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .trim();
}

function compact(value: string, limit: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** Steps in display order, including thoughts stored outside the timeline and the live one. */
function buildTimeline(msg: ChatMessage, finished: boolean): ReasoningStep[] {
  const base = msg.reasoningSteps ?? [];
  const lastIndex = base.reduce((max, step) => Math.max(max, Number(step.stepIndex) || 0), 0);
  const storedThoughts: ReasoningStep[] = base.some(step => step.phase === 'thought')
    ? []
    : (msg.thoughts ?? []).map((thought, i) => ({
      phase: 'thought', stepIndex: lastIndex + 0.01 + i / 100, label: 'Pensamiento', detail: thought, fullText: thought, status: 'completed',
    }));
  const liveThought: ReasoningStep[] = msg.thinkingStream && !finished
    ? [{ phase: 'thought', stepIndex: lastIndex + 0.5, label: 'Pensando', detail: msg.thinkingStream, fullText: msg.thinkingStream, status: 'running' }]
    : [];
  return [...base, ...storedThoughts, ...liveThought].sort((a, b) => a.stepIndex - b.stepIndex);
}

type StepState = 'running' | 'done' | 'failed' | 'partial';

function stepState(step: ReasoningStep, finished: boolean): StepState {
  if (step.outcome === 'failed' || step.status === 'failed') return 'failed';
  if (step.outcome === 'partial') return 'partial';
  if (!finished && step.status === 'running') return 'running';
  return 'done';
}

function StepIcon({ step, state }: { step: ReasoningStep; state: StepState }) {
  if (step.phase === 'message') {
    return <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" />;
  }
  if (step.phase === 'thought') {
    return state === 'running'
      ? <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-indigo-400" />
      : <Brain className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-400" />;
  }
  if (state === 'running') return <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-blue-500" />;
  if (state === 'failed' || state === 'partial') return <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />;
  return <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[3] text-emerald-500" />;
}

function TimelineRow({ step, finished }: { step: ReasoningStep; finished: boolean }) {
  const state = stepState(step, finished);
  const label = repairVisibleText(step.label);
  const detail = repairVisibleText(step.detail);

  if (step.phase === 'message') {
    return (
      <div className="flex gap-2">
        <StepIcon step={step} state={state} />
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-600">{detail}</p>
      </div>
    );
  }

  if (step.phase === 'thought') {
    const text = readableThought(repairVisibleText(step.fullText || step.detail));
    return (
      <details className="group" open={state === 'running'}>
        <summary className="flex cursor-pointer list-none items-start gap-2 text-[11px] text-indigo-600 hover:text-indigo-800">
          <StepIcon step={step} state={state} />
          <span className="min-w-0 flex-1 truncate">
            {state === 'running' ? 'Pensando…' : 'Pensamiento'}
            <span className="ml-1.5 text-indigo-400/80">{compact(text, 90)}</span>
          </span>
          <ChevronDown className="mt-0.5 h-3 w-3 shrink-0 text-indigo-300 transition-transform group-open:rotate-180" />
        </summary>
        <div className="ml-[22px] mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-indigo-50/60 px-2 py-1.5 text-[10.5px] leading-relaxed text-slate-600">
          {text}
        </div>
      </details>
    );
  }

  return (
    <div className="flex gap-2">
      <StepIcon step={step} state={state} />
      <div className="min-w-0 flex-1 text-[11px] leading-snug">
        <span className={state === 'running' ? 'font-medium text-blue-700' : state === 'done' ? 'text-slate-700' : 'text-amber-700'}>
          {label}
        </span>
        {detail && <span className="ml-1.5 break-words text-slate-400 [overflow-wrap:anywhere]">{compact(detail, 140)}</span>}
      </div>
    </div>
  );
}

export function AgentActivityCard({
  index,
  msg,
  toggledCards,
  setToggledCards,
}: {
  index: number;
  msg: ChatMessage;
  /** Cards whose default open/closed state the user flipped. */
  toggledCards: Set<number>;
  setToggledCards: React.Dispatch<React.SetStateAction<Set<number>>>;
}) {
  const finished = isMessageFinished(msg);
  const steps = buildTimeline(msg, finished);
  if (steps.length === 0) return null;

  const actions = steps.filter(step => step.phase !== 'thought' && step.phase !== 'message');
  const problems = actions.filter(step => ['failed', 'partial'].includes(stepState(step, finished))).length;
  const active = finished ? undefined : [...steps].reverse().find(step => step.status === 'running');

  // Open while the agent works, collapsed once it answers; a click flips that default.
  const isOpen = toggledCards.has(index) ? finished : !finished;
  const toggle = () => setToggledCards(prev => {
    const next = new Set(prev);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    return next;
  });

  let headline: string;
  if (!finished) {
    headline = active
      ? active.phase === 'thought' ? 'Pensando…' : `${repairVisibleText(active.label)}…`
      : 'Trabajando…';
  } else if (actions.length > 0) {
    headline = `${actions.length} ${actions.length === 1 ? 'acción' : 'acciones'}`;
    if (problems > 0) headline += ` · ${problems} con aviso`;
  } else {
    headline = 'Razonamiento';
  }
  const duration = finished && msg.costInfo?.durationMs ? formatDuration(msg.costInfo.durationMs) : '';

  return (
    <div className="mb-2 min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white text-xs">
      <button
        type="button"
        onClick={toggle}
        className="flex w-full items-center gap-2 px-2.5 py-2 text-left transition-colors hover:bg-slate-50"
      >
        {!finished ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-500" />
        ) : problems > 0 ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
        ) : actions.length > 0 ? (
          <Check className="h-3.5 w-3.5 shrink-0 stroke-[3] text-emerald-500" />
        ) : (
          <Brain className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
        )}
        <span className={`min-w-0 flex-1 truncate text-[11.5px] ${finished ? 'text-slate-600' : 'font-medium text-slate-800'}`}>
          {headline}
          {!finished && active?.detail && active.phase !== 'thought' && (
            <span className="ml-1.5 font-normal text-slate-400">{compact(repairVisibleText(active.detail), 60)}</span>
          )}
        </span>
        {duration && <span className="shrink-0 text-[10px] tabular-nums text-slate-400">{duration}</span>}
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="overflow-hidden"
          >
            <div className="space-y-1.5 border-t border-slate-100 px-2.5 py-2">
              {steps.map((step, i) => (
                <TimelineRow key={`${step.phase}-${step.stepIndex}-${i}`} step={step} finished={finished} />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
