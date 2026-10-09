import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  BookMarked,
  Check,
  CheckCircle2,
  Crosshair,
  Globe,
  FileWarning,
  Layers,
  Lightbulb,
  Loader2,
  MessageSquarePlus,
  PenLine,
  Quote,
  RefreshCw,
  Sparkles,
  TriangleAlert,
  Wand2,
  X,
} from 'lucide-react';
import type { AnalysisCategory, AnalysisFinding, AnalysisSeverity, DocumentAnalysis, FindingState } from '@/lib/documentAnalysis';

export type AnalysisStatus = 'idle' | 'loading' | 'done' | 'error';
export type { FindingState };

const SEVERITY_META: Record<AnalysisSeverity, { label: string; bar: string; chip: string; icon: React.ReactNode }> = {
  critical: {
    label: 'Crítico',
    bar: 'bg-rose-500',
    chip: 'bg-rose-50 text-rose-700 ring-rose-200',
    icon: <AlertOctagon className="h-3.5 w-3.5" />,
  },
  warning: {
    label: 'Importante',
    bar: 'bg-amber-400',
    chip: 'bg-amber-50 text-amber-700 ring-amber-200',
    icon: <TriangleAlert className="h-3.5 w-3.5" />,
  },
  suggestion: {
    label: 'Sugerencia',
    bar: 'bg-sky-400',
    chip: 'bg-sky-50 text-sky-700 ring-sky-200',
    icon: <Lightbulb className="h-3.5 w-3.5" />,
  },
};

const CATEGORY_META: Record<AnalysisCategory, { label: string; icon: React.ReactNode }> = {
  citas: { label: 'Citas', icon: <Quote className="h-3.5 w-3.5" /> },
  referencias: { label: 'Referencias', icon: <BookMarked className="h-3.5 w-3.5" /> },
  estructura: { label: 'Estructura', icon: <Layers className="h-3.5 w-3.5" /> },
  redaccion: { label: 'Redacción', icon: <PenLine className="h-3.5 w-3.5" /> },
  formato: { label: 'Formato', icon: <FileWarning className="h-3.5 w-3.5" /> },
  contenido: { label: 'Contenido', icon: <Lightbulb className="h-3.5 w-3.5" /> },
};

const LOADING_STEPS = [
  'Leyendo el documento completo',
  'Cruzando citas con referencias',
  'Verificando referencias en internet',
  'Evaluando estructura y títulos',
  'Revisando redacción y estilo',
  'Priorizando hallazgos',
];

function ReferenceVerificationCard({ summary }: { summary: NonNullable<DocumentAnalysis['referenceVerification']> }) {
  if (summary.error && summary.checked === 0) {
    return (
      <div className="mb-4 flex gap-2 rounded-xl bg-white px-3.5 py-3 text-[12px] leading-relaxed text-slate-500 shadow-sm ring-1 ring-slate-200">
        <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
        <span>No se pudieron verificar las referencias en internet.</span>
      </div>
    );
  }
  const items = [
    { value: summary.verified, label: 'confirmadas', tone: 'text-emerald-700' },
    { value: summary.withIssues, label: 'con discrepancias', tone: 'text-rose-700' },
    { value: summary.brokenLinks, label: 'enlaces caídos', tone: 'text-amber-700' },
    { value: summary.notFound, label: 'no localizadas', tone: 'text-sky-700' },
    { value: summary.unverifiable, label: 'sin verificar', tone: 'text-slate-500' },
  ].filter(item => item.value > 0);
  return (
    <div className="mb-4 rounded-xl bg-white px-3.5 py-3 shadow-sm ring-1 ring-slate-200">
      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">
        <Globe className="h-3.5 w-3.5" />
        Referencias verificadas en internet · {summary.checked}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
        {items.map(item => (
          <span key={item.label} className={item.tone}>
            <span className="font-bold tabular-nums">{item.value}</span> {item.label}
          </span>
        ))}
      </div>
      {summary.webSearch && summary.webSearch !== 'unavailable' && (summary.webChecked ?? 0) > 0 && (
        <p className="mt-1.5 text-[11px] text-slate-400">
          {summary.webChecked} que no estaban en CrossRef se buscaron en la web {summary.webSearch === 'model' ? 'con la búsqueda del modelo' : 'con el motor de búsqueda configurado'}.
        </p>
      )}
      {summary.webSearch === 'unavailable' && (
        <p className="mt-1.5 text-[11px] text-slate-400">
          El acceso seleccionado no tiene búsqueda web: las que no están en CrossRef no se pudieron buscar en la web.
        </p>
      )}
      {summary.skipped > 0 && (
        <p className="mt-1.5 text-[11px] text-slate-400">{summary.skipped} referencias no se revisaron por el límite de cada análisis.</p>
      )}
    </div>
  );
}

function formatAnalyzedAt(timestamp?: number): string | null {
  if (!timestamp) return null;
  const minutes = Math.round((Date.now() - timestamp) / 60000);
  if (minutes < 1) return 'justo ahora';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return new Date(timestamp).toLocaleDateString('es', { day: 'numeric', month: 'short' });
}

function scoreTone(score: number) {
  if (score >= 85) return { stroke: '#10b981', text: 'text-emerald-600', label: 'Excelente' };
  if (score >= 70) return { stroke: '#6366f1', text: 'text-indigo-600', label: 'Bien encaminado' };
  if (score >= 50) return { stroke: '#f59e0b', text: 'text-amber-600', label: 'Necesita trabajo' };
  return { stroke: '#f43f5e', text: 'text-rose-600', label: 'Requiere atención' };
}

function ScoreRing({ score }: { score: number }) {
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(score));
    return () => cancelAnimationFrame(frame);
  }, [score]);
  const tone = scoreTone(score);
  return (
    <div className="relative h-[88px] w-[88px] shrink-0">
      <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90">
        <circle cx="40" cy="40" r={radius} fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="7" />
        <circle
          cx="40"
          cy="40"
          r={radius}
          fill="none"
          stroke={tone.stroke}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - shown / 100)}
          style={{ transition: 'stroke-dashoffset 1.1s cubic-bezier(.2,.8,.2,1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold leading-none text-white tabular-nums">{score}</span>
        <span className="mt-0.5 text-[10px] font-medium text-white/60">/ 100</span>
      </div>
    </div>
  );
}

function LoadingState({ modelLabel, onCancel }: { modelLabel: string; onCancel: () => void }) {
  const [step, setStep] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStep(prev => Math.min(prev + 1, LOADING_STEPS.length - 1)), 2600);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-8 py-10 text-center">
      <div className="relative mb-6 flex h-20 w-20 items-center justify-center">
        <span className="absolute inset-0 animate-ping rounded-full bg-indigo-400/20" />
        <span className="absolute inset-2 rounded-full bg-gradient-to-br from-indigo-500 via-violet-500 to-fuchsia-500 shadow-lg shadow-indigo-500/30" />
        <Sparkles className="relative h-8 w-8 text-white" />
      </div>
      <h3 className="text-base font-semibold text-slate-900">Analizando tu documento…</h3>
      <p className="mt-1 text-xs text-slate-500">Con <span className="font-semibold text-slate-700">{modelLabel}</span></p>
      <ol className="mt-6 w-full max-w-xs space-y-2.5 text-left">
        {LOADING_STEPS.map((label, i) => (
          <li key={label} className={`flex items-center gap-2.5 text-[13px] transition-opacity duration-500 ${i > step ? 'opacity-35' : 'opacity-100'}`}>
            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${i < step ? 'bg-emerald-500 text-white' : i === step ? 'bg-indigo-100 text-indigo-600' : 'bg-slate-100 text-slate-400'}`}>
              {i < step ? <Check className="h-3 w-3" /> : i === step ? <Loader2 className="h-3 w-3 animate-spin" /> : <span className="h-1.5 w-1.5 rounded-full bg-current" />}
            </span>
            <span className={i === step ? 'font-medium text-slate-800' : 'text-slate-500'}>{label}</span>
          </li>
        ))}
      </ol>
      <button onClick={onCancel} className="mt-8 text-xs font-medium text-slate-500 underline-offset-4 hover:text-slate-800 hover:underline">
        Cancelar
      </button>
    </div>
  );
}

interface FindingCardProps {
  finding: AnalysisFinding;
  order: number;
  state?: FindingState;
  fixDisabled: boolean;
  onLocate: () => void;
  onFix: () => void;
  onComment: () => void;
  onDismiss: () => void;
}

function FindingCard({ finding, order, state, fixDisabled, onLocate, onFix, onComment, onDismiss }: FindingCardProps) {
  const severity = SEVERITY_META[finding.severity];
  const category = CATEGORY_META[finding.category];
  const canLocate = finding.blockIndices.length > 0;
  const done = state === 'sent' || state === 'commented';

  return (
    <article
      className={`group relative animate-rise-in overflow-hidden rounded-xl border bg-white shadow-sm transition hover:shadow-md ${done ? 'border-emerald-200' : 'border-slate-200'}`}
      style={{ animationDelay: `${Math.min(order, 10) * 45}ms` }}
    >
      <span className={`absolute inset-y-0 left-0 w-1 ${done ? 'bg-emerald-400' : severity.bar}`} />
      <div className="py-3 pl-4 pr-3">
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${severity.chip}`}>
            {severity.icon}
            {severity.label}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
            {category.icon}
            {category.label}
          </span>
          {done && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
              <Check className="h-3 w-3" />
              {state === 'sent' ? 'Enviado al editor' : 'Comentado'}
            </span>
          )}
          <button
            onClick={onDismiss}
            className="ml-auto rounded-md p-1 text-slate-300 opacity-0 transition hover:bg-slate-100 hover:text-slate-600 group-hover:opacity-100 focus:opacity-100"
            title="Descartar"
            aria-label="Descartar hallazgo"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <h4 className="text-[13.5px] font-semibold leading-snug text-slate-900">{finding.title}</h4>
        {finding.detail && <p className="mt-1 text-[12.5px] leading-relaxed text-slate-600">{finding.detail}</p>}

        {finding.excerpt && (
          <button
            onClick={canLocate ? onLocate : undefined}
            className={`mt-2 block w-full rounded-lg border-l-2 border-slate-300 bg-slate-50 px-2.5 py-1.5 text-left text-[12px] italic leading-relaxed text-slate-500 ${canLocate ? 'cursor-pointer hover:border-indigo-400 hover:bg-indigo-50/60' : 'cursor-default'}`}
          >
            “{finding.excerpt}”
          </button>
        )}

        {finding.suggestion && (
          <div className="mt-2 flex gap-2 rounded-lg bg-gradient-to-r from-indigo-50 to-violet-50 px-2.5 py-2 text-[12px] leading-relaxed text-indigo-900">
            <Wand2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-indigo-500" />
            <span>{finding.suggestion}</span>
          </div>
        )}

        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <button
            onClick={onFix}
            disabled={fixDisabled}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-3 py-1.5 text-[12px] font-semibold text-white shadow-sm transition hover:from-indigo-500 hover:to-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {state === 'sent' ? 'Reintentar' : 'Arreglar con IA'}
          </button>
          {canLocate && (
            <button
              onClick={onLocate}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900"
            >
              <Crosshair className="h-3.5 w-3.5" />
              Ver
            </button>
          )}
          {state !== 'commented' && (
            <button
              onClick={onComment}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-slate-600 ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-slate-900"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              Comentar
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

export interface DocumentAnalysisPanelProps {
  open: boolean;
  status: AnalysisStatus;
  analysis: DocumentAnalysis | null;
  error: string | null;
  modelLabel: string;
  findingStates: Record<string, FindingState>;
  fixDisabled: boolean;
  onClose: () => void;
  onRun: () => void;
  onCancel: () => void;
  onLocate: (finding: AnalysisFinding) => void;
  onFix: (finding: AnalysisFinding) => void;
  onFixMany: (findings: AnalysisFinding[]) => void;
  onComment: (finding: AnalysisFinding) => void;
  onDismiss: (finding: AnalysisFinding) => void;
}

export function DocumentAnalysisPanel({
  open,
  status,
  analysis,
  error,
  modelLabel,
  findingStates,
  fixDisabled,
  onClose,
  onRun,
  onCancel,
  onLocate,
  onFix,
  onFixMany,
  onComment,
  onDismiss,
}: DocumentAnalysisPanelProps) {
  const [severityFilter, setSeverityFilter] = useState<AnalysisSeverity | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<AnalysisCategory | 'all'>('all');

  const [filtersFor, setFiltersFor] = useState(analysis?.analyzedAt);
  if (filtersFor !== analysis?.analyzedAt) {
    setFiltersFor(analysis?.analyzedAt);
    setSeverityFilter('all');
    setCategoryFilter('all');
  }

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const active = useMemo(
    () => (analysis?.findings ?? []).filter(finding => findingStates[finding.id] !== 'dismissed'),
    [analysis, findingStates],
  );
  const severityCounts = useMemo(() => {
    const counts: Record<AnalysisSeverity, number> = { critical: 0, warning: 0, suggestion: 0 };
    active.forEach(finding => { counts[finding.severity] += 1; });
    return counts;
  }, [active]);
  const categoryCounts = useMemo(() => {
    const counts = new Map<AnalysisCategory, number>();
    active.forEach(finding => counts.set(finding.category, (counts.get(finding.category) ?? 0) + 1));
    return counts;
  }, [active]);
  const visible = active.filter(finding =>
    (severityFilter === 'all' || finding.severity === severityFilter)
    && (categoryFilter === 'all' || finding.category === categoryFilter));
  const fixable = visible.filter(finding => !findingStates[finding.id]);

  if (!open) return null;

  const tone = analysis ? scoreTone(analysis.score) : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-slate-900/25 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />
      <aside
        className="relative flex h-full w-full max-w-[460px] flex-col bg-slate-50 shadow-2xl animate-panel-in"
        role="dialog"
        aria-label="Análisis inteligente"
      >
        <header className="relative overflow-hidden bg-gradient-to-br from-indigo-600 via-violet-600 to-fuchsia-600 px-5 pb-5 pt-4 text-white">
          <div className="pointer-events-none absolute -right-10 -top-16 h-48 w-48 rounded-full bg-white/10 blur-2xl" />
          <div className="relative flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/15 ring-1 ring-white/25">
              <Sparkles className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-[15px] font-bold leading-tight">Análisis inteligente</h2>
              <p className="truncate text-[11px] text-white/70">
                Con {analysis?.model || modelLabel}
                {status === 'done' && formatAnalyzedAt(analysis?.analyzedAt) && ` · ${formatAnalyzedAt(analysis?.analyzedAt)}`}
              </p>
            </div>
            {status === 'done' && (
              <button onClick={onRun} className="rounded-lg p-1.5 text-white/80 transition hover:bg-white/15 hover:text-white" title="Volver a analizar" aria-label="Volver a analizar">
                <RefreshCw className="h-4 w-4" />
              </button>
            )}
            <button onClick={onClose} className="rounded-lg p-1.5 text-white/80 transition hover:bg-white/15 hover:text-white" title="Cerrar" aria-label="Cerrar">
              <X className="h-4 w-4" />
            </button>
          </div>

          {status === 'done' && analysis && tone && (
            <div className="relative mt-4 flex items-center gap-4">
              <ScoreRing score={analysis.score} />
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-white/60">{tone.label}</div>
                <div className="text-[15px] font-semibold leading-snug">{analysis.verdict || 'Diagnóstico listo'}</div>
                <div className="mt-2 flex gap-1.5">
                  {(['critical', 'warning', 'suggestion'] as AnalysisSeverity[]).map(severity => (
                    <button
                      key={severity}
                      onClick={() => setSeverityFilter(prev => (prev === severity ? 'all' : severity))}
                      className={`rounded-lg px-2 py-1 text-left transition ${severityFilter === severity ? 'bg-white text-slate-900' : 'bg-white/12 hover:bg-white/20'}`}
                    >
                      <div className="text-sm font-bold leading-none tabular-nums">{severityCounts[severity]}</div>
                      <div className={`mt-0.5 text-[10px] ${severityFilter === severity ? 'text-slate-500' : 'text-white/70'}`}>{SEVERITY_META[severity].label}</div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </header>

        {status === 'loading' && <LoadingState modelLabel={modelLabel} onCancel={onCancel} />}

        {status === 'error' && (
          <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-rose-500">
              <AlertOctagon className="h-6 w-6" />
            </span>
            <h3 className="text-sm font-semibold text-slate-900">No se pudo completar el análisis</h3>
            <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-500">{error}</p>
            <button onClick={onRun} className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700">
              <RefreshCw className="h-3.5 w-3.5" />
              Reintentar
            </button>
          </div>
        )}

        {status === 'idle' && (
          <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
            <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-fuchsia-500 text-white shadow-lg shadow-indigo-500/25">
              <Sparkles className="h-7 w-7" />
            </span>
            <h3 className="text-sm font-semibold text-slate-900">Revisión completa con IA</h3>
            <p className="mt-1 max-w-xs text-xs leading-relaxed text-slate-500">
              Revisa citas, referencias, estructura y redacción, comprueba las referencias en internet y te propone arreglos que puedes aplicar con un clic.
            </p>
            <button onClick={onRun} className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:from-indigo-500 hover:to-violet-500">
              <Sparkles className="h-3.5 w-3.5" />
              Analizar con {modelLabel}
            </button>
          </div>
        )}

        {status === 'done' && analysis && (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-4">
              {analysis.summary && (
                <p className="mb-3 rounded-xl bg-white px-3.5 py-3 text-[12.5px] leading-relaxed text-slate-600 shadow-sm ring-1 ring-slate-200">
                  {analysis.summary}
                </p>
              )}

              {analysis.referenceVerification && <ReferenceVerificationCard summary={analysis.referenceVerification} />}

              {analysis.strengths.length > 0 && (
                <div className="mb-4 rounded-xl bg-emerald-50/70 px-3.5 py-3 ring-1 ring-emerald-100">
                  <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-emerald-700">Lo que ya está bien</div>
                  <ul className="space-y-1">
                    {analysis.strengths.map(strength => (
                      <li key={strength} className="flex gap-2 text-[12px] leading-relaxed text-emerald-900">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        <span>{strength}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {active.length > 0 && (
                <div className="-mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
                  <button
                    onClick={() => setCategoryFilter('all')}
                    className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold transition ${categoryFilter === 'all' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'}`}
                  >
                    Todo · {active.length}
                  </button>
                  {[...categoryCounts.entries()].map(([category, count]) => (
                    <button
                      key={category}
                      onClick={() => setCategoryFilter(prev => (prev === category ? 'all' : category))}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-[11px] font-semibold transition ${categoryFilter === category ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'}`}
                    >
                      {CATEGORY_META[category].icon}
                      {CATEGORY_META[category].label} · {count}
                    </button>
                  ))}
                </div>
              )}

              {visible.length === 0 ? (
                <div className="flex flex-col items-center rounded-xl border border-dashed border-slate-200 bg-white px-4 py-8 text-center">
                  <CheckCircle2 className="mb-2 h-8 w-8 text-emerald-500" />
                  <p className="text-sm font-semibold text-slate-800">
                    {active.length === 0 ? '¡Nada por corregir!' : 'Nada con este filtro'}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {active.length === 0 ? 'El modelo no encontró problemas pendientes.' : 'Prueba con otra categoría.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {visible.map((finding, order) => (
                    <FindingCard
                      key={finding.id}
                      finding={finding}
                      order={order}
                      state={findingStates[finding.id]}
                      fixDisabled={fixDisabled}
                      onLocate={() => onLocate(finding)}
                      onFix={() => onFix(finding)}
                      onComment={() => onComment(finding)}
                      onDismiss={() => onDismiss(finding)}
                    />
                  ))}
                </div>
              )}
            </div>

            {fixable.length > 1 && (
              <footer className="border-t border-slate-200 bg-white px-4 py-3">
                <button
                  onClick={() => onFixMany(fixable)}
                  disabled={fixDisabled}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 via-violet-600 to-fuchsia-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Wand2 className="h-4 w-4" />
                  Arreglar {fixable.length} {severityFilter !== 'all' || categoryFilter !== 'all' ? 'filtrados' : 'hallazgos'} con IA
                </button>
                {fixDisabled && <p className="mt-1.5 text-center text-[11px] text-slate-400">El editor está ocupado; espera a que termine.</p>}
              </footer>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
