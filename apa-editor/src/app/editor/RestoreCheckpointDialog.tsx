import { useEffect, useLayoutEffect, useRef } from 'react';
import { FileStack, History, MessageSquareText } from 'lucide-react';

interface RestoreDialogState {
  id: string;
  label: string;
  pendingInput?: string;
  pendingImages?: unknown[];
  pendingAttachments?: unknown[];
  anchor?: { top: number; bottom: number; left: number; right: number };
}

interface RestoreCheckpointDialogProps {
  restoreDialog: RestoreDialogState | null;
  onRestore: (checkpointId: string, withChanges: boolean) => void;
  onClose: () => void;
}

const WIDTH = 288;
const MARGIN = 8;

export function RestoreCheckpointDialog({
  restoreDialog,
  onRestore,
  onClose,
}: RestoreCheckpointDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  // Opens next to the restore button (placed before paint); falls back to the bottom-right corner.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!restoreDialog || !panel) return;
    const height = panel.offsetHeight;
    const { innerWidth, innerHeight } = window;
    const anchor = restoreDialog.anchor;
    let top = innerHeight - height - 24;
    let left = innerWidth - WIDTH - 24;
    if (anchor) {
      const below = anchor.bottom + 6;
      top = below + height + MARGIN <= innerHeight ? below : Math.max(MARGIN, anchor.top - height - 6);
      left = Math.min(Math.max(MARGIN, anchor.left), innerWidth - WIDTH - MARGIN);
    }
    panel.style.top = `${top}px`;
    panel.style.left = `${left}px`;
  }, [restoreDialog]);

  useEffect(() => {
    if (!restoreDialog) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    panelRef.current?.querySelector('button')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [restoreDialog, onClose]);

  if (!restoreDialog) return null;

  const attachmentCount = (restoreDialog.pendingAttachments?.length ?? 0) + (restoreDialog.pendingImages?.length ?? 0);

  return (
    <div className="fixed inset-0 z-[60]" onMouseDown={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-label="Restaurar a este punto"
        onMouseDown={(event) => event.stopPropagation()}
        style={{ width: WIDTH }}
        className="fixed rounded-lg border border-neutral-200 bg-white p-1 text-left shadow-lg ring-1 ring-black/5"
      >
        <p className="px-2.5 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-neutral-400">Restaurar a este punto</p>
        <button
          onClick={() => onRestore(restoreDialog.id, false)}
          className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-neutral-100 focus:bg-neutral-100 focus:outline-none"
        >
          <History className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
          <span>
            <span className="block text-[13px] text-neutral-800">Documento y chat</span>
            <span className="block text-[11px] leading-snug text-neutral-500">Deshace los cambios del documento posteriores a este mensaje.</span>
          </span>
        </button>
        <button
          onClick={() => onRestore(restoreDialog.id, true)}
          className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-neutral-100 focus:bg-neutral-100 focus:outline-none"
        >
          <MessageSquareText className="mt-0.5 h-4 w-4 shrink-0 text-neutral-500" />
          <span>
            <span className="block text-[13px] text-neutral-800">Solo el chat</span>
            <span className="block text-[11px] leading-snug text-neutral-500">Conserva el documento actual.</span>
          </span>
        </button>
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-neutral-100 px-2.5 pb-1 pt-2">
          <span className="flex items-center gap-1.5 text-[11px] text-neutral-400">
            {attachmentCount > 0 && <FileStack className="h-3 w-3" />}
            {attachmentCount > 0 ? 'El mensaje y sus adjuntos vuelven al chat.' : 'El mensaje vuelve al chat.'}
          </span>
          <button onClick={onClose} className="text-[11px] text-neutral-500 hover:text-neutral-800">
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
