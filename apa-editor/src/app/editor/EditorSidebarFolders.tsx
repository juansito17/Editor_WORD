import React from 'react';
import { Folder, FolderOpen, Loader2, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';

import {
  isSidebarMenuClick,
  SESSION_DRAG_TYPE,
  SidebarSessionCard,
  sortSidebarFolders,
  sortSidebarSessions,
  type SidebarFolder,
  type SidebarSession,
  type SidebarSessionJobStatus,
} from './EditorSidebarHistory';

type FolderedSession = SidebarSession & { folderId?: string | null };

/** Chats shown in an open folder before "Mostrar más". */
const FOLDER_PREVIEW_COUNT = 5;
const COLLAPSED_FOLDERS_KEY = 'apa-sidebar-collapsed-folders';
/** Drop target id of the loose chats list (taking a chat out of its folder). */
const LOOSE_DROP_TARGET = '__loose__';

function readCollapsedFolders(): Set<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(COLLAPSED_FOLDERS_KEY) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

interface SidebarHistoryTreeProps<T extends FolderedSession> {
  sessions: T[];
  folders: SidebarFolder[];
  currentSessionId: string | null;
  sessionJobStatus: Record<string, SidebarSessionJobStatus | undefined>;
  visibleSessionCount: number;
  menuSessionId: string | null;
  onShowMoreSessions: () => void;
  onToggleMenu: (sessionId: string) => void;
  onRestore: (session: T) => void;
  onToggleFavorite: (sessionId: string, event: React.MouseEvent) => void;
  onRename: (sessionId: string, event: React.MouseEvent) => void;
  onDelete: (sessionId: string, event: React.MouseEvent) => void;
  onMoveToFolder: (sessionId: string, folderId: string | null) => void;
  onMoveToNewFolder: (sessionId: string) => void;
  onRenameFolder: (folderId: string) => void;
  onTogglePinFolder: (folderId: string) => void;
  onDeleteFolder: (folderId: string) => void;
}

/** The sidebar history: folders first (like a file tree), then the chats that are in none. */
export function SidebarHistoryTree<T extends FolderedSession>({
  sessions,
  folders,
  currentSessionId,
  sessionJobStatus,
  visibleSessionCount,
  menuSessionId,
  onShowMoreSessions,
  onToggleMenu,
  onRestore,
  onToggleFavorite,
  onRename,
  onDelete,
  onMoveToFolder,
  onMoveToNewFolder,
  onRenameFolder,
  onTogglePinFolder,
  onDeleteFolder,
}: SidebarHistoryTreeProps<T>) {
  const [collapsedFolders, setCollapsedFolders] = React.useState<Set<string>>(() => new Set());
  const [fullyShownFolders, setFullyShownFolders] = React.useState<Set<string>>(() => new Set());
  const [folderMenuId, setFolderMenuId] = React.useState<string | null>(null);
  const [dropTarget, setDropTarget] = React.useState<string | null>(null);

  // Read after mount: the server render has no localStorage.
  React.useEffect(() => setCollapsedFolders(readCollapsedFolders()), []);

  React.useEffect(() => {
    if (!folderMenuId) return;
    const close = (event: MouseEvent) => {
      if (!isSidebarMenuClick(event)) setFolderMenuId(null);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [folderMenuId]);

  const toggleFolder = (folderId: string) => {
    setCollapsedFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      try { localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify([...next])); } catch { /* per-browser nicety only */ }
      return next;
    });
  };

  const toggleFullyShown = (folderId: string) => {
    setFullyShownFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  };

  const orderedFolders = React.useMemo(() => sortSidebarFolders(folders), [folders]);

  const { byFolder, loose } = React.useMemo(() => {
    const folderIds = new Set(folders.map(folder => folder.id));
    const grouped = new Map<string, T[]>();
    const looseSessions: T[] = [];
    for (const session of sortSidebarSessions(sessions)) {
      if (session.folderId && folderIds.has(session.folderId)) {
        const list = grouped.get(session.folderId) ?? [];
        list.push(session);
        grouped.set(session.folderId, list);
      } else {
        looseSessions.push(session);
      }
    }
    return { byFolder: grouped, loose: looseSessions };
  }, [folders, sessions]);

  const dropProps = (targetId: string, folderId: string | null) => ({
    onDragOver: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes(SESSION_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (dropTarget !== targetId) setDropTarget(targetId);
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
    },
    onDrop: (event: React.DragEvent) => {
      const sessionId = event.dataTransfer.getData(SESSION_DRAG_TYPE);
      setDropTarget(null);
      if (!sessionId) return;
      event.preventDefault();
      onMoveToFolder(sessionId, folderId);
    },
  });

  const renderSession = (session: T) => (
    <SidebarSessionCard
      key={session.id}
      session={session}
      folders={orderedFolders}
      active={session.id === currentSessionId}
      jobStatus={sessionJobStatus[session.id]}
      menuOpen={menuSessionId === session.id}
      onRestore={() => onRestore(session)}
      onToggleMenu={(event) => {
        event.stopPropagation();
        setFolderMenuId(null);
        onToggleMenu(session.id);
      }}
      onToggleFavorite={(event) => onToggleFavorite(session.id, event)}
      onRename={(event) => onRename(session.id, event)}
      onDelete={(event) => onDelete(session.id, event)}
      onMoveToFolder={(folderId) => onMoveToFolder(session.id, folderId)}
      onMoveToNewFolder={() => onMoveToNewFolder(session.id)}
    />
  );

  return (
    <>
      {orderedFolders.map(folder => {
        const folderSessions = byFolder.get(folder.id) ?? [];
        const open = !collapsedFolders.has(folder.id);
        const showAll = fullyShownFolders.has(folder.id);
        const shown = showAll ? folderSessions : folderSessions.slice(0, FOLDER_PREVIEW_COUNT);
        const hasActive = folderSessions.some(session => session.id === currentSessionId);
        const isRunning = folderSessions.some(session => sessionJobStatus[session.id] === 'running');
        const FolderIcon = open ? FolderOpen : Folder;

        return (
          <div key={folder.id} {...dropProps(folder.id, folder.id)}>
            <div
              className={`group relative flex items-center rounded-lg transition-colors ${
                dropTarget === folder.id ? 'bg-indigo-100 ring-2 ring-indigo-300' : 'hover:bg-slate-200/60'
              }`}
            >
              <button
                onClick={() => toggleFolder(folder.id)}
                aria-expanded={open}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
              >
                <FolderIcon className={`h-4 w-4 shrink-0 ${hasActive && !open ? 'text-indigo-600' : 'text-slate-500'}`} />
                {folder.pinned && <Pin className="h-3 w-3 shrink-0 text-amber-500" aria-label="Fijada" />}
                <span className={`truncate text-[13px] font-semibold ${hasActive && !open ? 'text-indigo-800' : 'text-slate-800'}`}>
                  {folder.name}
                </span>
                {isRunning && <Loader2 className="h-3 w-3 shrink-0 animate-spin text-indigo-600" aria-label="Trabajando" />}
                <span className="ml-auto shrink-0 text-[11px] font-medium text-slate-400 group-hover:hidden">
                  {folderSessions.length}
                </span>
              </button>
              <button
                data-sidebar-menu
                onClick={(event) => {
                  event.stopPropagation();
                  if (menuSessionId) onToggleMenu(menuSessionId);
                  setFolderMenuId(prev => prev === folder.id ? null : folder.id);
                }}
                className={`mr-1 rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus:opacity-100 group-hover:opacity-100 ${folderMenuId === folder.id ? 'opacity-100' : 'opacity-0'}`}
                title="Opciones de carpeta"
                aria-label="Opciones de carpeta"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>

              {folderMenuId === folder.id && (
                <div
                  data-sidebar-menu
                  className="absolute right-2 top-8 z-30 min-w-44 rounded-lg border border-slate-200 bg-white p-1 shadow-xl"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    onClick={() => { setFolderMenuId(null); onTogglePinFolder(folder.id); }}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-slate-700 transition hover:bg-slate-100"
                  >
                    {folder.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                    <span>{folder.pinned ? 'Quitar fijado' : 'Fijar'}</span>
                  </button>
                  <button
                    onClick={() => { setFolderMenuId(null); onRenameFolder(folder.id); }}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-slate-700 transition hover:bg-slate-100"
                  >
                    <Pencil className="h-4 w-4" />
                    <span>Cambiar nombre</span>
                  </button>
                  <button
                    onClick={() => { setFolderMenuId(null); onDeleteFolder(folder.id); }}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-red-600 transition hover:bg-red-50"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>Borrar carpeta</span>
                  </button>
                </div>
              )}
            </div>

            {open && (
              <div className="mb-2 ml-4 mt-1 space-y-1 border-l border-slate-200 pl-2">
                {folderSessions.length === 0 ? (
                  <p className="px-2 py-1.5 text-[12px] text-slate-400">Arrastra chats aquí</p>
                ) : (
                  shown.map(renderSession)
                )}
                {folderSessions.length > FOLDER_PREVIEW_COUNT && (
                  <button
                    onClick={() => toggleFullyShown(folder.id)}
                    className="w-full rounded-lg px-2 py-1.5 text-left text-[12px] font-medium text-slate-400 transition hover:bg-slate-200/60 hover:text-slate-600"
                  >
                    {showAll ? 'Mostrar menos' : `Mostrar más (${folderSessions.length - FOLDER_PREVIEW_COUNT})`}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}

      <div
        {...dropProps(LOOSE_DROP_TARGET, null)}
        className={`space-y-1.5 rounded-lg transition-colors ${folders.length > 0 ? 'mt-3' : ''} ${
          dropTarget === LOOSE_DROP_TARGET ? 'bg-indigo-50 ring-2 ring-indigo-200' : ''
        }`}
      >
        {folders.length > 0 && (
          <div className="px-2 pb-0.5 pt-1 text-[11px] font-bold uppercase text-slate-400">Chats</div>
        )}
        {loose.length === 0 && folders.length > 0 ? (
          <p className="px-2 py-1.5 text-[12px] text-slate-400">Todos los chats están en carpetas.</p>
        ) : (
          loose.slice(0, visibleSessionCount).map(renderSession)
        )}
        {loose.length > visibleSessionCount && (
          <button
            type="button"
            onClick={onShowMoreSessions}
            className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            Mostrar 50 sesiones más
          </button>
        )}
      </div>
    </>
  );
}
