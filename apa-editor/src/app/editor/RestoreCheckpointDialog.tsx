import { History } from 'lucide-react';

interface RestoreDialogState {
  id: string;
  label: string;
}

interface RestoreCheckpointDialogProps {
  restoreDialog: RestoreDialogState | null;
  onRestore: (checkpointId: string, withChanges: boolean) => void;
  onClose: () => void;
}

export function RestoreCheckpointDialog({
  restoreDialog,
  onRestore,
  onClose,
}: RestoreCheckpointDialogProps) {
  if (!restoreDialog) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="bg-white rounded-2xl shadow-2xl p-6 w-80 flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center shrink-0">
            <History className="w-5 h-5 text-emerald-600" />
          </div>
          <div>
            <p className="font-bold text-neutral-800 text-sm">Restaurar {restoreDialog.label}</p>
            <p className="text-xs text-neutral-500">Como deseas volver?</p>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <button
            onClick={() => onRestore(restoreDialog.id, false)}
            className="flex flex-col items-start gap-0.5 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 hover:bg-emerald-100 transition-all text-left"
          >
            <span className="font-semibold text-emerald-800 text-sm">Sin cambios</span>
            <span className="text-xs text-emerald-600">Vuelve el documento y el chat al estado exacto del checkpoint</span>
          </button>
          <button
            onClick={() => onRestore(restoreDialog.id, true)}
            className="flex flex-col items-start gap-0.5 bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 hover:bg-blue-100 transition-all text-left"
          >
            <span className="font-semibold text-blue-800 text-sm">Con cambios</span>
            <span className="text-xs text-blue-600">Mantiene los cambios del documento pero regresa el chat a este punto</span>
          </button>
          <button
            onClick={onClose}
            className="text-xs text-neutral-400 hover:text-neutral-600 py-1 text-center"
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
