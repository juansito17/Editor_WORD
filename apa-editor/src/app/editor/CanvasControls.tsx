import React from 'react';
import { Download, Loader2, Redo2, Undo2 } from 'lucide-react';

interface CanvasToolbarProps {
  citationStyleLabel?: string;
  citationStyleShortLabel?: string;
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
}

export function CanvasToolbar({
  citationStyleLabel = 'APA 7',
  citationStyleShortLabel = 'APA',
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
}: CanvasToolbarProps) {
  return (
    <div className="mb-5 flex w-full max-w-204 flex-col gap-3">
      <div className="flex items-center justify-between gap-4 max-md:flex-col max-md:items-start">
        <p className="text-[11px] font-bold uppercase tracking-[0.24em] text-indigo-400">Vista estructural {citationStyleLabel}</p>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 text-xs text-slate-500 max-md:justify-start">
          <span>{blockCount} bloques</span>
          <span className="h-1 w-1 rounded-full bg-slate-300" />
          <span>{commentCount} comentarios</span>
          <span className="h-1 w-1 rounded-full bg-slate-300" />
          <span>{pendingCommentCount} pendientes</span>
          <span className="h-1 w-1 rounded-full bg-slate-300" />
          <span>{referenceWarningCount} alertas {citationStyleShortLabel}</span>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2">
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
