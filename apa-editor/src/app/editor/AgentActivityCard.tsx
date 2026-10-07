import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, Brain, Check, ChevronDown, ChevronRight, ExternalLink, FileSearch, Globe, Loader2, Search } from 'lucide-react';
import { repairVisibleText, type ChatMessage, type ReasoningStep } from './chatSidebarShared';

/**
 * What the agent did for one answer: its thinking, the tools it ran and the
 * notes it wrote between them, in order. It is a status line plus a list
 * joined by a single rule, with no boxes of its own: while the agent works the
 * list is open; once it answers it folds into the status line.
 */

const PENDING_CONTENT = new Set(['', '__thinking__', '__searching__', '__verifying__', '__checkpoint__']);

function isMessageFinished(msg: ChatMessage): boolean {
  return typeof msg.content === 'string' && !PENDING_CONTENT.has(msg.content);
}

/** True when the message has activity to show (the card replaces the generic "Analizando…"). */
export function hasAgentActivity(msg: ChatMessage): boolean {
  return Boolean(msg.reasoningSteps?.length || msg.thoughts?.length || msg.thinkingStream);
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

/** The most recent line of a thought, for its one-line preview. */
function latestThoughtLine(text: string): string {
  return text.split('\n').map(line => line.trim()).filter(Boolean).at(-1) ?? '';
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

/** A row of the list: one step, or consecutive finished runs of the same tool. */
type TimelineEntry = { steps: ReasoningStep[]; state: StepState };

function groupTimeline(steps: ReasoningStep[], finished: boolean): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (const step of steps) {
    const state = stepState(step, finished);
    const previous = entries.at(-1);
    const groupable = step.phase === 'execute' && state === 'done';
    if (groupable && previous?.state === 'done' && previous.steps[0].phase === 'execute' && previous.steps[0].label === step.label) {
      previous.steps.push(step);
    } else {
      entries.push({ steps: [step], state });
    }
  }
  return entries;
}

const TIMING = /(?:^|\s*·\s*)(\d+(?:[.,]\d+)?\s*(?:ms|s))$/u;

/** Duration suffixes (" · 3 ms", or a bare "3 ms") belong to the step, not to the merged description. */
export function stripTiming(detail: string): string {
  return detail.replace(TIMING, '').trim();
}

function stepTiming(detail: string): string {
  return detail.match(TIMING)?.[1] ?? '';
}

/** Silence before the card says it is waiting on the model. */
const IDLE_NOTICE_MS = 2500;

/** Current time, ticking every second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** When the activity last changed (a new step, a step update or more thinking text), to the second of `now`. */
function useLastActivity(signature: string, now: number): number {
  const [state, setState] = useState(() => ({ signature, at: now }));
  if (state.signature !== signature) {
    const next = { signature, at: now };
    setState(next);
    return next.at;
  }
  return state.at;
}

function StepIcon({ phase, state }: { phase: ReasoningStep['phase']; state: StepState }) {
  const size = 'h-3 w-3 shrink-0';
  if (phase === 'message') return <span className="mx-[3px] h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" />;
  if (phase === 'thought') {
    return state === 'running'
      ? <Loader2 className={`${size} animate-spin text-indigo-400`} />
      : <Brain className={`${size} text-indigo-300`} />;
  }
  if (state === 'running') return <Loader2 className={`${size} animate-spin text-blue-500`} />;
  if (state === 'failed' || state === 'partial') return <AlertTriangle className={`${size} text-amber-500`} />;
  return <Check className={`${size} stroke-[3] text-emerald-500`} />;
}

function ThoughtRow({ step, state }: { step: ReasoningStep; state: StepState }) {
  const [open, setOpen] = useState(false);
  const text = readableThought(repairVisibleText(step.fullText || step.detail));
  const running = state === 'running';
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        className="flex w-full min-w-0 items-center gap-2 text-left text-[11px] text-slate-500 hover:text-slate-700"
      >
        <StepIcon phase="thought" state={state} />
        <span className="shrink-0 text-indigo-500">{running ? 'Pensando' : 'Pensamiento'}</span>
        <span className="min-w-0 flex-1 truncate text-slate-400">{latestThoughtLine(text)}</span>
        <ChevronRight className={`h-3 w-3 shrink-0 text-slate-300 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <p className="mt-1 ml-5 max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-500">
          {text}
        </p>
      )}
    </li>
  );
}

type Source = NonNullable<ChatMessage['sources']>[number];

function hostOf(uri: string): string {
  try { return new URL(uri).hostname.replace(/^www\./, ''); } catch { return uri; }
}

/** The list a tool row unfolds into: one line per call, and the sources for web searches. */
type DetailLine = { key: string; text: string; timing: string; count: number; icon?: 'search' | 'page' | 'find' };

/** One line per call; consecutive identical lines (the same page opened twice) merge into one with a count. */
export function detailLines(steps: ReasoningStep[]): DetailLine[] {
  const lines: DetailLine[] = [];
  for (const [i, step] of steps.entries()) {
    const text = repairVisibleText(stripTiming(step.detail ?? ''));
    const previous = lines.at(-1);
    if (text && previous?.text === text) {
      previous.count++;
      continue;
    }
    const icon = step.toolName !== 'web_search' ? undefined
      : step.searchAction === 'open_page' ? 'page'
      : step.searchAction === 'find_in_page' ? 'find'
      : 'search';
    lines.push({ key: `${step.stepIndex}-${i}`, text, timing: stepTiming(step.detail ?? ''), count: 1, icon });
  }
  return lines;
}

const DETAIL_ICONS = { search: Search, page: Globe, find: FileSearch };

function StepDetails({ steps, sources }: { steps: ReasoningStep[]; sources: Source[] }) {
  return (
    <div className="mt-1 ml-5 space-y-1">
      <ul className="space-y-0.5">
        {detailLines(steps).map(line => {
          const Icon = line.icon ? DETAIL_ICONS[line.icon] : null;
          return (
            <li key={line.key} className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-slate-500">
              {Icon && <Icon className="h-2.5 w-2.5 shrink-0 translate-y-[1px] text-slate-400" aria-hidden />}
              <span className="min-w-0 flex-1 break-words">
                {line.text || <span className="italic text-slate-400">sin detalle</span>}
                {line.count > 1 && <span className="ml-1 text-slate-400">×{line.count}</span>}
              </span>
              {line.timing && <span className="shrink-0 tabular-nums text-slate-300">{line.timing}</span>}
            </li>
          );
        })}
      </ul>
      {sources.length > 0 && (
        <div>
          <p className="text-[10.5px] font-medium uppercase tracking-wide text-slate-400">Fuentes ({sources.length})</p>
          <ul className="mt-0.5 space-y-0.5">
            {sources.map(source => (
              <li key={source.uri} className="min-w-0">
                <a
                  href={source.uri}
                  target="_blank"
                  rel="noreferrer noopener"
                  title={source.uri}
                  className="flex min-w-0 items-center gap-1 text-[11px] text-blue-600 hover:underline"
                >
                  <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                  <span className="min-w-0 truncate">{source.title && source.title !== source.uri ? source.title : hostOf(source.uri)}</span>
                  <span className="shrink-0 text-slate-400">· {hostOf(source.uri)}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function TimelineRow({ entry, sources }: { entry: TimelineEntry; sources: Source[] }) {
  const [open, setOpen] = useState(false);
  const [first] = entry.steps;
  const { state } = entry;

  if (first.phase === 'message') {
    return (
      <li className="flex items-baseline gap-2">
        <StepIcon phase="message" state={state} />
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-600">{repairVisibleText(first.detail)}</p>
      </li>
    );
  }

  if (first.phase === 'thought') return <ThoughtRow step={first} state={state} />;

  const label = repairVisibleText(first.label);
  const count = entry.steps.length;
  const details = detailLines(entry.steps).filter(line => line.text).map(line => line.count > 1 ? `${line.text} ×${line.count}` : line.text);
  const detail = details.join(', ');
  const tone = state === 'running' ? 'text-slate-800 font-medium' : state === 'done' ? 'text-slate-600' : 'text-amber-700';
  const isWebSearch = first.toolName === 'web_search';
  const rowSources = isWebSearch && state !== 'running' ? sources : [];
  // Searches always unfold (queries and sources); other tools when one line cannot hold their details.
  const expandable = (isWebSearch && (details.length > 0 || rowSources.length > 0)) || details.length > 1 || detail.length > 80;
  const summary = (
    <>
      <StepIcon phase={first.phase} state={state} />
      <span className={`shrink-0 ${tone}`}>
        {label}
        {count > 1 && <span className="ml-1 text-slate-400">×{count}</span>}
      </span>
      {detail && <span className="min-w-0 flex-1 truncate text-slate-400" title={detail}>{compact(detail, 160)}</span>}
    </>
  );
  if (!expandable) {
    return <li className="flex min-w-0 items-center gap-2 text-[11px]">{summary}</li>;
  }
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-2 text-left text-[11px] hover:text-slate-800"
      >
        {summary}
        {!detail && <span className="flex-1" />}
        <ChevronRight className={`h-3 w-3 shrink-0 text-slate-300 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && <StepDetails steps={entry.steps} sources={rowSources} />}
    </li>
  );
}

/** The silent stretch between visible events: the model is writing something not shown yet. */
function IdleRow({ since, now }: { since: number; now: number }) {
  const elapsed = now - since;
  if (elapsed < IDLE_NOTICE_MS) return null;
  return (
    <li className="flex min-w-0 items-center gap-2 text-[11px] text-slate-400" aria-live="polite">
      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-slate-400" />
      <span>Esperando al modelo…</span>
      <span className="tabular-nums text-slate-300">{formatDuration(elapsed)}</span>
    </li>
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
  const last = steps.at(-1);
  const now = useNow(!finished);
  const lastActivity = useLastActivity(`${steps.length}:${last?.stepIndex}:${last?.status}:${last?.detail?.length ?? 0}:${msg.thinkingStream?.length ?? 0}`, now);
  if (steps.length === 0) return null;

  const entries = groupTimeline(steps, finished);
  const actions = steps.filter(step => step.phase !== 'thought' && step.phase !== 'message');
  const problems = actions.filter(step => ['failed', 'partial'].includes(stepState(step, finished))).length;
  const running = finished ? [] : steps.filter(step => stepState(step, finished) === 'running');
  const current = running.at(-1);
  const webSources = (msg.sources ?? []).filter(source => source.kind !== 'bibliographic').slice(0, 12);

  // Open while the agent works, folded once it answers; a click flips that default.
  const isOpen = toggledCards.has(index) ? finished : !finished;
  const toggle = () => setToggledCards(prev => {
    const next = new Set(prev);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    return next;
  });

  let headline: string;
  if (!finished) headline = current ? `Trabajando · ${current.phase === 'thought' ? 'Pensando' : repairVisibleText(current.label)}` : 'Trabajando';
  else if (actions.length > 0) headline = `${actions.length} ${actions.length === 1 ? 'acción' : 'acciones'}${problems > 0 ? ` · ${problems} con aviso` : ''}`;
  else headline = 'Razonamiento';
  const meta = !finished
    ? actions.length > 0 ? `${actions.length} ${actions.length === 1 ? 'paso' : 'pasos'}` : ''
    : msg.costInfo?.durationMs ? formatDuration(msg.costInfo.durationMs) : '';

  return (
    <div className="mb-2 min-w-0 text-xs">
      <button
        type="button"
        onClick={toggle}
        className="group flex items-center gap-1.5 text-[11.5px] text-slate-500 transition-colors hover:text-slate-800"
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
        <span className={finished ? '' : 'font-medium text-slate-700'}>{headline}</span>
        {meta && <span className="tabular-nums text-slate-400">· {meta}</span>}
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-slate-300 transition-transform duration-200 group-hover:text-slate-500 ${isOpen ? 'rotate-180' : ''}`} />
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
            <ul className="ml-[6px] mt-1.5 space-y-1.5 border-l border-slate-200 pl-3">
              {entries.map((entry, i) => (
                <TimelineRow key={`${entry.steps[0].phase}-${entry.steps[0].stepIndex}-${i}`} entry={entry} sources={webSources} />
              ))}
              {!finished && running.length === 0 && <IdleRow since={lastActivity} now={now} />}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
