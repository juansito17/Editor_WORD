import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, Eye, History, Loader2, Minus, Plus, Redo2, RotateCcw, Undo2, X } from 'lucide-react';
import { CANVAS_ZOOM_MAX, CANVAS_ZOOM_MIN, useCanvasZoomValue, type CanvasZoomController } from './useCanvasZoom';

export interface CanvasHistoryEntry {
  source: 'import' | 'auto-structure' | 'chat';
  summary: string;
  createdAt: number;
  blockCount: number;
}

const HISTORY_SOURCE_LABELS: Record<CanvasHistoryEntry['source'], string> = {
  import: 'Importación',
  'auto-structure': 'Estructura',
  chat: 'Chat',
};

// Los resúmenes del chat traen markdown; se aplanan a una línea y se renderizan negritas, cursivas y código.
function flattenSummaryMarkdown(summary: string): string {
  return summary
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\s*\n+\s*/g, ' ')
    .trim();
}

function plainSummary(summary: string): string {
  return flattenSummaryMarkdown(summary).replace(/\*\*|__|`/g, '').replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, '$1$2');
}

function RevisionSummary({ summary }: { summary: string }) {
  const text = flattenSummaryMarkdown(summary || '') || 'Cambio sin descripción';
  const parts: React.ReactNode[] = [];
  const regex = /\*\*([^*]+?)\*\*|`([^`]+)`|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text))) {
    if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index));
    if (match[1] !== undefined) parts.push(<strong key={match.index} className="font-semibold">{match[1]}</strong>);
    else if (match[2] !== undefined) parts.push(<code key={match.index} className="rounded bg-slate-100 px-1 font-mono text-[0.85em]">{match[2]}</code>);
    else parts.push(<em key={match.index}>{match[3]}</em>);
    lastIndex = regex.lastIndex;
  }
  // Un ** sin cerrar (resumen cortado) no debe mostrarse literal.
  if (lastIndex < text.length) parts.push(text.slice(lastIndex).replace(/\*\*/g, ''));
  return <>{parts}</>;
}

function formatRevisionTime(timestamp: number): string {
  const date = new Date(timestamp);
  const isToday = new Date().toDateString() === date.toDateString();
  return isToday
    ? date.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString('es', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count.toLocaleString('es')} ${count === 1 ? singular : plural}`;
}

interface CanvasToolbarProps {
  citationStyleLabel?: string;
  citationStyleShortLabel?: string;
  pageCount?: number;
  wordCount?: number;
  tableCount?: number;
  figureCount?: number;
  referenceCount?: number;
  blockCount: number;
  commentCount: number;
  pendingCommentCount: number;
  referenceWarningCount: number;
  canUndo: boolean;
  canRedo: boolean;
  hasResult: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onDownload: () => void;
  historyEntries: CanvasHistoryEntry[];
  historyIndex: number;
  previewReturnIndex: number | null;
  onPreviewRevision: (index: number) => void;
  onGoToLatest: () => void;
}

export function CanvasToolbar({
  citationStyleLabel = 'APA 7',
  citationStyleShortLabel = 'APA',
  pageCount = 0,
  wordCount = 0,
  tableCount = 0,
  figureCount = 0,
  referenceCount = 0,
  blockCount,
  commentCount,
  pendingCommentCount,
  referenceWarningCount,
  canUndo,
  canRedo,
  hasResult,
  onUndo,
  onRedo,
  onDownload,
  historyEntries,
  historyIndex,
  previewReturnIndex,
  onPreviewRevision,
  onGoToLatest,
}: CanvasToolbarProps) {
  // Solo se muestran las cifras distintas de cero; las alertas y pendientes se resaltan.
  const allStats: { key: string; count: number; label: string; tone?: 'warning' }[] = [
    { key: 'pages', count: pageCount, label: pluralize(pageCount, 'página', 'páginas') },
    { key: 'words', count: wordCount, label: pluralize(wordCount, 'palabra', 'palabras') },
    { key: 'tables', count: tableCount, label: pluralize(tableCount, 'tabla', 'tablas') },
    { key: 'figures', count: figureCount, label: pluralize(figureCount, 'figura', 'figuras') },
    { key: 'references', count: referenceCount, label: pluralize(referenceCount, 'referencia', 'referencias') },
    { key: 'comments', count: commentCount, label: pluralize(commentCount, 'comentario', 'comentarios') },
    { key: 'pending', count: pendingCommentCount, label: pluralize(pendingCommentCount, 'pendiente', 'pendientes'), tone: 'warning' },
    { key: 'alerts', count: referenceWarningCount, label: `${pluralize(referenceWarningCount, 'alerta', 'alertas')} ${citationStyleShortLabel}`, tone: 'warning' },
    { key: 'blocks', count: blockCount, label: pluralize(blockCount, 'bloque', 'bloques') },
  ];
  const stats = allStats.filter(stat => stat.count > 0);

  return (
    <div className="mb-5 flex w-full max-w-204 flex-col gap-3">
      <div className="flex items-center justify-between gap-4 max-md:flex-col max-md:items-start">
        <p className="text-[11px] font-bold uppercase tracking-[0.24em] text-indigo-400">Vista estructural {citationStyleLabel}</p>
        {stats.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 text-xs text-slate-500 max-md:justify-start">
            {stats.map((stat, index) => (
              <React.Fragment key={stat.key}>
                {index > 0 && <span className="h-1 w-1 rounded-full bg-slate-300" />}
                <span className={stat.tone === 'warning' ? 'font-medium text-amber-600' : undefined}>{stat.label}</span>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2">
        <CanvasHistoryMenu
          entries={historyEntries}
          activeIndex={historyIndex}
          previewReturnIndex={previewReturnIndex}
          onPreview={onPreviewRevision}
          onGoToLatest={onGoToLatest}
        />
        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          className="flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          title="Deshacer cambio aplicado por el chat"
        >
          <Undo2 className="h-4 w-4" />
          <span>Retroceder</span>
        </button>
        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          className="flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
          title="Rehacer cambio aplicado por el chat"
        >
          <Redo2 className="h-4 w-4" />
          <span>Adelantar</span>
        </button>
        {hasResult && (
          <button
            type="button"
            onClick={onDownload}
            className="flex h-10 items-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800"
          >
            <Download className="h-4 w-4" />
            <span>Exportar a Word</span>
          </button>
        )}
      </div>
    </div>
  );
}

interface CanvasHistoryMenuProps {
  entries: CanvasHistoryEntry[];
  activeIndex: number;
  previewReturnIndex: number | null;
  onPreview: (index: number) => void;
  onGoToLatest: () => void;
}

function CanvasHistoryMenu({ entries, activeIndex, previewReturnIndex, onPreview, onGoToLatest }: CanvasHistoryMenuProps) {
  const [open, setOpen] = useState(false);
  const [panelPosition, setPanelPosition] = useState<{ top: number; left: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const latestIndex = entries.length - 1;
  // La versión "actual" es la que el usuario tenía antes de entrar a vista previa.
  const currentIndex = previewReturnIndex ?? activeIndex;

  useEffect(() => {
    if (!open) return;
    // El lienzo tiene scroll propio y recortaría un panel absoluto; se posiciona fijo respecto al botón.
    const updatePosition = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const panelWidth = Math.min(384, window.innerWidth - 16);
      const left = Math.min(Math.max(rect.right - panelWidth, 8), window.innerWidth - panelWidth - 8);
      setPanelPosition({ top: rect.bottom + 8, left });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative" onClick={event => event.stopPropagation()}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(prev => !prev)}
        disabled={entries.length === 0}
        aria-expanded={open}
        className={`flex h-10 items-center gap-2 rounded-lg border px-3 text-sm font-medium shadow-sm transition disabled:cursor-not-allowed disabled:opacity-40 ${open ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'}`}
        title="Ver historial de cambios del documento"
      >
        <History className="h-4 w-4" />
        <span>Historial</span>
        {entries.length > 0 && (
          <span className="rounded-full bg-slate-100 px-1.5 text-[11px] font-semibold text-slate-500">{entries.length}</span>
        )}
      </button>

      {open && panelPosition && (
        <div
          style={{ top: panelPosition.top, left: panelPosition.left }}
          className="fixed z-50 w-96 max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl animate-in fade-in slide-in-from-top-1">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-3">
            <div>
              <p className="text-sm font-semibold text-slate-800">Historial de cambios</p>
              <p className="text-xs text-slate-500">Haz clic en una versión para previsualizarla</p>
            </div>
            <button
              type="button"
              onClick={() => { onGoToLatest(); setOpen(false); }}
              disabled={activeIndex === latestIndex && previewReturnIndex === null}
              className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Ir a la más reciente
            </button>
          </div>
          <ol className="max-h-96 overflow-y-auto py-1">
            {entries.map((entry, index) => ({ entry, index })).reverse().map(({ entry, index }) => {
              const isViewing = index === activeIndex;
              const isCurrent = index === currentIndex;
              const isFuture = index > currentIndex;
              return (
                <li key={`${entry.createdAt}-${index}`}>
                  <button
                    type="button"
                    onClick={() => onPreview(index)}
                    title={plainSummary(entry.summary || '')}
                    className={`flex w-full items-start gap-3 px-4 py-2.5 text-left transition hover:bg-slate-50 ${isViewing ? 'bg-indigo-50/70' : ''}`}
                  >
                    <span className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${isCurrent ? 'bg-indigo-600 text-white' : isFuture ? 'border border-dashed border-slate-300 text-slate-400' : 'bg-slate-100 text-slate-500'}`}>
                      {isCurrent ? <Check className="h-3 w-3" /> : index + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`line-clamp-2 text-sm leading-snug ${isFuture ? 'text-slate-400' : 'text-slate-600'} ${isCurrent ? 'font-medium' : 'font-normal'}`}>
                        <RevisionSummary summary={entry.summary} />
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-400">
                        <span>{formatRevisionTime(entry.createdAt)}</span>
                        <span>·</span>
                        <span>{HISTORY_SOURCE_LABELS[entry.source] ?? entry.source}</span>
                        <span>·</span>
                        <span>{entry.blockCount} bloques</span>
                        {index === latestIndex && <span className="font-semibold text-emerald-600">Más reciente</span>}
                        {isCurrent && previewReturnIndex !== null && <span className="font-semibold text-indigo-600">Actual</span>}
                      </span>
                    </span>
                    {isViewing && previewReturnIndex !== null && (
                      <Eye className="mt-1 h-4 w-4 shrink-0 text-indigo-500" aria-label="En vista previa" />
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}

interface CanvasHistoryPreviewBannerProps {
  entry: CanvasHistoryEntry | null;
  revisionNumber: number;
  onRestore: () => void;
  onExit: () => void;
}

export function CanvasHistoryPreviewBanner({ entry, revisionNumber, onRestore, onExit }: CanvasHistoryPreviewBannerProps) {
  if (!entry) return null;

  return (
    <div
      className="sticky top-0 z-30 mb-4 flex w-full max-w-204 flex-wrap items-center justify-between gap-3 rounded-lg border border-indigo-200 bg-indigo-50 px-5 py-3 shadow-sm animate-in fade-in slide-in-from-top-2"
      onClick={event => event.stopPropagation()}
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white">
          <Eye className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-500">Vista previa · versión {revisionNumber}</p>
          <p className="line-clamp-2 text-sm text-indigo-900" title={plainSummary(entry.summary || '')}>
            <RevisionSummary summary={entry.summary} />
          </p>
          <p className="text-xs text-indigo-700">
            {formatRevisionTime(entry.createdAt)} · Solo lectura. Restaura esta versión o vuelve a la actual.
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onExit}
          className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-100"
        >
          <X className="h-3.5 w-3.5" />
          Volver a la actual
        </button>
        <button
          type="button"
          onClick={onRestore}
          className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-700"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Restaurar esta versión
        </button>
      </div>
    </div>
  );
}

interface CanvasChangeBannerProps {
  count: number;
  onDismiss: () => void;
}

export function CanvasChangeBanner({ count, onDismiss }: CanvasChangeBannerProps) {
  if (count <= 0) return null;

  return (
    <div className="mb-4 flex w-full max-w-204 flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-5 py-3 shadow-sm animate-in fade-in slide-in-from-top-2">
      <div className="flex items-center gap-3">
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-amber-400 text-sm font-bold text-white">
          {count}
        </div>
        <div>
          <p className="text-sm font-semibold text-amber-900">
            {count === 1 ? '1 bloque modificado' : `${count} bloques modificados`}
          </p>
          <p className="text-xs text-amber-700">
            Los cambios estan resaltados en amarillo. Revisa cada bloque antes de exportar.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={event => {
          event.stopPropagation();
          onDismiss();
        }}
        className="rounded-lg px-3 py-1.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100"
      >
        Entendido
      </button>
    </div>
  );
}

interface CanvasProcessingOverlayProps {
  visible: boolean;
  progressStatus: string;
}

export function CanvasProcessingOverlay({ visible, progressStatus }: CanvasProcessingOverlayProps) {
  if (!visible) return null;

  return (
    <div
      className="fixed bottom-0 left-0 right-0 top-16 z-50 flex items-center justify-center bg-slate-950/55 backdrop-blur-sm"
      role="status"
      aria-live="polite"
    >
      <div className="flex min-w-80 flex-col items-center rounded-lg border border-slate-200 bg-white p-8 shadow-2xl">
        <Loader2 className="mb-6 h-12 w-12 animate-spin text-indigo-600" />
        <p className="mb-2 text-center text-lg font-bold text-slate-800">IA en movimiento</p>
        {progressStatus && (
          <div className="flex items-center gap-2 rounded-full border border-indigo-100 bg-indigo-50 px-4 py-2 font-mono text-xs text-indigo-700">
            <span className="h-2 w-2 animate-pulse rounded-full bg-indigo-400" />
            <span>{progressStatus}</span>
          </div>
        )}
      </div>
    </div>
  );
}

interface CanvasZoomControlsProps {
  controller: CanvasZoomController;
}

// Control flotante anclado a la esquina del lienzo, fuera del área que se desplaza.
export function CanvasZoomControls({ controller }: CanvasZoomControlsProps) {
  const zoom = useCanvasZoomValue(controller);
  const percent = Math.round(zoom * 100);
  const { zoomIn: onZoomIn, zoomOut: onZoomOut, resetZoom: onReset } = controller;
  return (
    <div
      className="absolute bottom-4 right-6 z-40 flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white/95 p-1 text-slate-600 shadow-md backdrop-blur"
      onClick={event => event.stopPropagation()}
      role="group"
      aria-label="Zoom del lienzo"
    >
      <button
        type="button"
        onClick={onZoomOut}
        disabled={zoom <= CANVAS_ZOOM_MIN}
        className="flex h-8 w-8 items-center justify-center rounded-md transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
        title="Alejar (Ctrl + -)"
        aria-label="Alejar"
      >
        <Minus className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={onReset}
        className="h-8 min-w-14 rounded-md px-2 text-xs font-semibold tabular-nums transition hover:bg-slate-100"
        title="Restablecer al 100 % (Ctrl + 0)"
        aria-label={`Zoom ${percent} %, restablecer al 100 %`}
      >
        {percent} %
      </button>
      <button
        type="button"
        onClick={onZoomIn}
        disabled={zoom >= CANVAS_ZOOM_MAX}
        className="flex h-8 w-8 items-center justify-center rounded-md transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
        title="Acercar (Ctrl + +)"
        aria-label="Acercar"
      >
        <Plus className="h-4 w-4" />
      </button>
    </div>
  );
}
