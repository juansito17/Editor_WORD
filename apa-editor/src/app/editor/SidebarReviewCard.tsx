import React from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, ClipboardCheck, Loader2, MessageSquare, PencilLine, Sparkles, TriangleAlert } from 'lucide-react';

interface ReviewRowProps {
  icon: React.ReactNode;
  label: string;
  count: number;
  selectedIndex: number;
  onPrev: () => void;
  onNext: () => void;
  tone: 'amber' | 'indigo';
  /** Shown under the row while one of its items is selected. */
  detail?: string;
}

const toneClasses = {
  amber: 'bg-amber-50 text-amber-600',
  indigo: 'bg-indigo-50 text-indigo-600',
};

function ReviewRow({ icon, label, count, selectedIndex, onPrev, onNext, tone, detail }: ReviewRowProps) {
  const hasSelection = selectedIndex >= 0;
  const countLabel = count > 99 ? '99+' : String(count);

  return (
    <div className="rounded-lg px-2 py-1.5">
      <div className="flex min-h-7 items-center gap-2.5">
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${toneClasses[tone]}`}>
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-slate-700" title={label}>
          {label}
        </span>
        {hasSelection ? (
          <div className="flex shrink-0 items-center rounded-md ring-1 ring-slate-200">
            <button
              onClick={onPrev}
              className="rounded-l-md p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
              title="Anterior"
              aria-label={`${label}: anterior`}
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-9 px-1 text-center text-[11px] font-semibold tabular-nums text-slate-600">
              {selectedIndex + 1}/{countLabel}
            </span>
            <button
              onClick={onNext}
              className="rounded-r-md p-1 text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
              title="Siguiente"
              aria-label={`${label}: siguiente`}
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <button
            onClick={onNext}
            className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-100 hover:text-slate-900"
            title={`Ir a ${label.toLowerCase()}`}
            aria-label={`${label}: ir a la primera`}
          >
            <span className="tabular-nums">{countLabel}</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {hasSelection && detail ? (
        <p className="mt-1 line-clamp-3 pl-9.5 text-[11.5px] leading-snug text-slate-500" title={detail}>
          {detail}
        </p>
      ) : null}
    </div>
  );
}

export type SidebarAnalysisStatus = 'idle' | 'loading' | 'done' | 'error';

interface AnalyzeButtonProps {
  status: SidebarAnalysisStatus;
  findingCount: number;
  score?: number;
  onClick: () => void;
}

function AnalyzeButton({ status, findingCount, score, onClick }: AnalyzeButtonProps) {
  const meta = status === 'loading'
    ? 'Analizando…'
    : status === 'done'
      ? `${findingCount} ${findingCount === 1 ? 'hallazgo' : 'hallazgos'} · ${score ?? 0}/100`
      : status === 'error'
        ? 'Falló, toca para reintentar'
        : 'Revisa todo con tu modelo';

  return (
    <button
      onClick={onClick}
      className="group relative w-full overflow-hidden rounded-lg bg-gradient-to-r from-indigo-600 via-violet-600 to-fuchsia-600 p-px text-left shadow-sm shadow-indigo-500/20 transition hover:shadow-md hover:shadow-indigo-500/30"
    >
      <span className="flex items-center gap-2.5 rounded-[7px] bg-white/0 px-2.5 py-2 text-white transition group-hover:bg-white/10">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/15 ring-1 ring-white/25">
          {status === 'loading' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-semibold leading-tight">Análisis inteligente</span>
          <span className="block truncate text-[11px] leading-tight text-white/75">{meta}</span>
        </span>
        {status === 'done' && findingCount > 0 && (
          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-white px-1.5 text-[10px] font-bold text-violet-700">
            {findingCount > 99 ? '99+' : findingCount}
          </span>
        )}
      </span>
    </button>
  );
}

export interface SidebarReviewCardProps {
  styleLabel: string;
  warningCount: number;
  selectedWarningIndex: number;
  onPrevWarning: () => void;
  onNextWarning: () => void;
  pendingCount: number;
  selectedPendingIndex: number;
  onPrevPending: () => void;
  onNextPending: () => void;
  /** `[Completar: …]` markers the Canvas shows as alerts instead of text. */
  placeholderCount?: number;
  selectedPlaceholderIndex?: number;
  placeholderDetail?: string;
  onPrevPlaceholder?: () => void;
  onNextPlaceholder?: () => void;
  collapsed?: boolean;
  onExpand?: () => void;
  analysisStatus?: SidebarAnalysisStatus;
  analysisFindingCount?: number;
  analysisScore?: number;
  onAnalyze?: () => void;
}

export function SidebarReviewCard({
  styleLabel,
  warningCount,
  selectedWarningIndex,
  onPrevWarning,
  onNextWarning,
  pendingCount,
  selectedPendingIndex,
  onPrevPending,
  onNextPending,
  placeholderCount = 0,
  selectedPlaceholderIndex = -1,
  placeholderDetail,
  onPrevPlaceholder = () => {},
  onNextPlaceholder = () => {},
  collapsed,
  onExpand,
  analysisStatus = 'idle',
  analysisFindingCount = 0,
  analysisScore,
  onAnalyze,
}: SidebarReviewCardProps) {
  const total = warningCount + pendingCount + placeholderCount;

  if (collapsed) {
    const label = total > 0 ? `Revisión: ${total} por atender` : 'Revisión: todo en orden';
    return (
      <>
        <button
          onClick={onExpand}
          className="group relative flex h-11 w-11 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          aria-label={label}
        >
          {total > 0 ? <ClipboardCheck className="h-5 w-5" /> : <CheckCircle2 className="h-5 w-5 text-emerald-500" />}
          {total > 0 && (
            <span className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white">
              {total > 99 ? '99+' : total}
            </span>
          )}
          <div className="pointer-events-none absolute left-14 z-50 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100">
            {label}
          </div>
        </button>
        {onAnalyze && (
          <button
            onClick={onAnalyze}
            className="group relative flex h-11 w-11 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-600 via-violet-600 to-fuchsia-600 text-white shadow-sm transition hover:brightness-110"
            aria-label="Análisis inteligente"
          >
            {analysisStatus === 'loading' ? <Loader2 className="h-5 w-5 animate-spin" /> : <Sparkles className="h-5 w-5" />}
            {analysisStatus === 'done' && analysisFindingCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-1 text-[10px] font-bold text-violet-700 ring-1 ring-violet-200">
                {analysisFindingCount > 99 ? '99+' : analysisFindingCount}
              </span>
            )}
            <div className="pointer-events-none absolute left-14 z-50 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100">
              Análisis inteligente
            </div>
          </button>
        )}
      </>
    );
  }

  const analyzeButton = onAnalyze ? (
    <AnalyzeButton status={analysisStatus} findingCount={analysisFindingCount} score={analysisScore} onClick={onAnalyze} />
  ) : null;

  if (total === 0) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-2 rounded-lg px-2 py-1 text-[12px] font-medium text-emerald-700">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
          <span>Sin alertas ni pendientes</span>
        </div>
        {analyzeButton}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <section className="rounded-lg border border-slate-200 bg-white p-1 shadow-sm" aria-label="Revisión del documento">
        <div className="px-2 pb-0.5 pt-1 text-[11px] font-bold uppercase text-slate-500">Revisión</div>
        {warningCount > 0 && (
          <ReviewRow
            icon={<TriangleAlert className="h-4 w-4" />}
            label={`Referencias ${styleLabel} incompletas`}
            count={warningCount}
            selectedIndex={selectedWarningIndex}
            onPrev={onPrevWarning}
            onNext={onNextWarning}
            tone="amber"
          />
        )}
        {placeholderCount > 0 && (
          <ReviewRow
            icon={<PencilLine className="h-4 w-4" />}
            label="Datos por completar"
            count={placeholderCount}
            selectedIndex={selectedPlaceholderIndex}
            onPrev={onPrevPlaceholder}
            onNext={onNextPlaceholder}
            tone="amber"
            detail={placeholderDetail}
          />
        )}
        {pendingCount > 0 && (
          <ReviewRow
            icon={<MessageSquare className="h-4 w-4" />}
            label="Comentarios pendientes"
            count={pendingCount}
            selectedIndex={selectedPendingIndex}
            onPrev={onPrevPending}
            onNext={onNextPending}
            tone="indigo"
          />
        )}
      </section>
      {analyzeButton}
    </div>
  );
}
