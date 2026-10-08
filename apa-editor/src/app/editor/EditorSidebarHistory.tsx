import React from 'react';
import {
  Check, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Folder, FolderInput, FolderMinus, FolderPlus,
  Loader2, MoreVertical, Pencil, Pin, Trash2,
} from 'lucide-react';

import { repairVisibleText, type ChatMessage } from './chatSidebarShared';

export interface SidebarSession {
  id: string;
  title: string;
  docTitle: string;
  createdAt: number;
  lastMessageAt?: number;
  favorite?: boolean;
  totalCost?: number;
  chatThread?: ChatMessage[];
}

export function getSessionTotalCost(session: SidebarSession): number {
  return session.totalCost ?? session.chatThread?.reduce((sum, msg) => sum + (msg.costInfo?.totalCost ?? 0), 0) ?? 0;
}

export function formatSidebarSessionDate(timestamp: number, locale = 'es-CO'): string {
  const value = new Date(timestamp);
  const date = value.toLocaleDateString(locale, { day: '2-digit', month: 'short' }).replace('.', '');
  const time = value.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return `${date} - ${time}`;
}

export function sortSidebarSessions<T extends SidebarSession>(sessions: T[]): T[] {
  return sessions.slice().sort((a, b) => {
    if (a.favorite && !b.favorite) return -1;
    if (!a.favorite && b.favorite) return 1;
    return (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt);
  });
}

export function resolveSessionLastMessageAt({
  previousLastMessageAt,
  previousMessageCount,
  nextMessageCount,
  preservedLastMessageAt,
  preservedMessageCount,
  now,
}: {
  previousLastMessageAt?: number;
  previousMessageCount: number;
  nextMessageCount: number;
  preservedLastMessageAt?: number;
  preservedMessageCount?: number;
  now: number;
}): number {
  if (preservedLastMessageAt !== undefined && preservedMessageCount !== undefined && nextMessageCount <= preservedMessageCount) {
    return preservedLastMessageAt;
  }
  if (nextMessageCount > previousMessageCount) return now;
  return previousLastMessageAt ?? now;
}

/** State of the chat's background work: running, or finished and not opened since. */
export type SidebarSessionJobStatus = 'running' | 'done' | 'error';

const JOB_STATUS_BADGES: Record<SidebarSessionJobStatus, { label: string; title: string; className: string }> = {
  running: {
    label: 'Trabajando…',
    title: 'El asistente sigue trabajando en este chat',
    className: 'bg-indigo-50 text-indigo-700 ring-indigo-100',
  },
  done: {
    label: 'Terminado',
    title: 'El asistente terminó mientras estabas en otro chat',
    className: 'bg-emerald-50 text-emerald-700 ring-emerald-100',
  },
  error: {
    label: 'Con error',
    title: 'El trabajo de este chat terminó con un error',
    className: 'bg-red-50 text-red-700 ring-red-100',
  },
};

export function SessionJobBadge({ status }: { status: SidebarSessionJobStatus }) {
  const badge = JOB_STATUS_BADGES[status];
  const Icon = status === 'running' ? Loader2 : status === 'done' ? CircleCheck : CircleAlert;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 font-semibold ring-1 ${badge.className}`}
      title={badge.title}
      role="status"
    >
      <Icon className={`h-3 w-3 ${status === 'running' ? 'animate-spin' : ''}`} aria-hidden="true" />
      {badge.label}
    </span>
  );
}

/** A sidebar folder that groups chats. Which chat is in it is the session's `folderId`. */
export interface SidebarFolder {
  id: string;
  name: string;
  createdAt: number;
  /** Pinned folders are listed above the others. */
  pinned?: boolean;
}

/** Pinned folders first; otherwise the folders keep their saved order. */
export function sortSidebarFolders<T extends SidebarFolder>(folders: T[]): T[] {
  return [...folders.filter(folder => folder.pinned), ...folders.filter(folder => !folder.pinned)];
}

/**
 * Whether a document click started inside a sidebar menu (or its toggle). Uses the event path:
 * by the time a document listener runs, React may already have removed the clicked node.
 */
export function isSidebarMenuClick(event: MouseEvent): boolean {
  return event.composedPath().some(node => node instanceof Element && node.hasAttribute('data-sidebar-menu'));
}

/** dataTransfer type that carries a session id while it is dragged onto a folder. */
export const SESSION_DRAG_TYPE = 'application/x-apa-session';

interface SessionCardProps {
  session: SidebarSession & { folderId?: string | null };
  active: boolean;
  jobStatus?: SidebarSessionJobStatus;
  menuOpen: boolean;
  folders?: SidebarFolder[];
  onRestore: () => void;
  onToggleMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onToggleFavorite: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onRename: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDelete: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onMoveToFolder?: (folderId: string | null) => void;
  onMoveToNewFolder?: () => void;
}

const MENU_ITEM_CLASS = 'flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-slate-700 transition hover:bg-slate-100';

export function SidebarSessionCard({
  session,
  active,
  jobStatus,
  menuOpen,
  folders = [],
  onRestore,
  onToggleMenu,
  onToggleFavorite,
  onRename,
  onDelete,
  onMoveToFolder,
  onMoveToNewFolder,
}: SessionCardProps) {
  const [showFolderPicker, setShowFolderPicker] = React.useState(false);
  const cost = getSessionTotalCost(session);
  const currentFolderId = folders.some(folder => folder.id === session.folderId) ? session.folderId : null;

  React.useEffect(() => {
    if (!menuOpen) setShowFolderPicker(false);
  }, [menuOpen]);

  const statusDot = jobStatus && jobStatus !== 'running' && (
    <span
      className={`h-2 w-2 shrink-0 rounded-full ${jobStatus === 'done' ? 'bg-emerald-500' : 'bg-red-500'}`}
      aria-hidden="true"
    />
  );

  return (
    <div
      draggable={Boolean(onMoveToFolder)}
      onDragStart={(event) => {
        event.dataTransfer.setData(SESSION_DRAG_TYPE, session.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
      className={`group relative rounded-lg border transition-colors ${
        active
          ? 'border-indigo-200 bg-indigo-50/90 shadow-sm'
          : 'border-transparent hover:border-slate-200 hover:bg-white hover:shadow-sm'
      }`}
    >
      <div className="flex items-start gap-1">
        <button
          onClick={onRestore}
          className="min-w-0 flex-1 rounded-lg px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {session.favorite && <Pin className="h-3.5 w-3.5 shrink-0 text-amber-500" />}
            {statusDot}
            <div className={`truncate text-[13px] font-semibold ${active ? 'text-indigo-800' : 'text-slate-800'}`}>
              {repairVisibleText(session.title)}
            </div>
          </div>
          <div className="mt-1 truncate text-[11px] font-medium text-slate-500">
            {repairVisibleText(session.docTitle) || 'Sin documento'}
          </div>
          <div className="mt-1.5 flex min-w-0 items-center gap-2 text-[11px] text-slate-400">
            <span className="truncate">{formatSidebarSessionDate(session.lastMessageAt ?? session.createdAt)}</span>
            {jobStatus && <SessionJobBadge status={jobStatus} />}
            {cost > 0 && (
              <span className="shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-700 ring-1 ring-amber-100">
                ${cost.toFixed(6)}
              </span>
            )}
          </div>
        </button>

        <button
          data-sidebar-menu
          onClick={onToggleMenu}
          className={`mr-1 rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus:opacity-100 group-hover:opacity-100 mt-2 p-1.5 ${menuOpen ? 'opacity-100' : 'opacity-0'}`}
          title="Opciones"
          aria-label="Opciones"
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      </div>

      {menuOpen && (
        <div
          data-sidebar-menu
          className={`absolute right-2 z-30 min-w-48 rounded-lg border border-slate-200 bg-white p-1 shadow-xl top-10`}
          onClick={(event) => event.stopPropagation()}
        >
          {showFolderPicker ? (
            <React.Fragment key="folders">
              <button onClick={() => setShowFolderPicker(false)} className={`${MENU_ITEM_CLASS} text-slate-500`}>
                <ChevronLeft className="h-4 w-4" />
                <span>Mover a carpeta</span>
              </button>
              <div className="my-1 border-t border-slate-100" />
              <div className="max-h-56 overflow-y-auto">
                {folders.map(folder => (
                  <button
                    key={folder.id}
                    onClick={() => onMoveToFolder?.(folder.id)}
                    disabled={folder.id === currentFolderId}
                    className={`${MENU_ITEM_CLASS} disabled:cursor-default disabled:bg-indigo-50 disabled:text-indigo-700`}
                  >
                    <Folder className="h-4 w-4 shrink-0" />
                    <span className="truncate">{folder.name}</span>
                    {folder.id === currentFolderId && <Check className="ml-auto h-4 w-4 shrink-0" />}
                  </button>
                ))}
              </div>
              <button onClick={onMoveToNewFolder} className={MENU_ITEM_CLASS}>
                <FolderPlus className="h-4 w-4" />
                <span>Nueva carpeta…</span>
              </button>
              {currentFolderId && (
                <button onClick={() => onMoveToFolder?.(null)} className={MENU_ITEM_CLASS}>
                  <FolderMinus className="h-4 w-4" />
                  <span>Sacar de la carpeta</span>
                </button>
              )}
            </React.Fragment>
          ) : (
            <React.Fragment key="actions">
              <button onClick={onToggleFavorite} className={MENU_ITEM_CLASS}>
                <Pin className="h-4 w-4" />
                <span>{session.favorite ? 'Quitar fijado' : 'Fijar'}</span>
              </button>
              <button onClick={onRename} className={MENU_ITEM_CLASS}>
                <Pencil className="h-4 w-4" />
                <span>Cambiar nombre</span>
              </button>
              {onMoveToFolder && (
                <button onClick={() => setShowFolderPicker(true)} className={MENU_ITEM_CLASS}>
                  <FolderInput className="h-4 w-4" />
                  <span>Mover a carpeta</span>
                  <ChevronRight className="ml-auto h-4 w-4 text-slate-400" />
                </button>
              )}
              <button
                onClick={onDelete}
                className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-red-600 transition hover:bg-red-50"
              >
                <Trash2 className="h-4 w-4" />
                <span>Borrar</span>
              </button>
            </React.Fragment>
          )}
        </div>
      )}
    </div>
  );
}
