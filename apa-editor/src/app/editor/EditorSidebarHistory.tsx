import React from 'react';
import { MoreVertical, Pencil, Pin, Trash2 } from 'lucide-react';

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

interface SessionCardProps {
  session: SidebarSession;
  active: boolean;
  menuOpen: boolean;
  onRestore: () => void;
  onToggleMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onToggleFavorite: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onRename: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDelete: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

export function SidebarSessionCard({
  session,
  active,
  menuOpen,
  onRestore,
  onToggleMenu,
  onToggleFavorite,
  onRename,
  onDelete,
}: SessionCardProps) {
  const cost = getSessionTotalCost(session);

  return (
    <div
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
            <div className={`truncate text-[13px] font-semibold ${active ? 'text-indigo-800' : 'text-slate-800'}`}>
              {repairVisibleText(session.title)}
            </div>
          </div>
          <div className="mt-1 truncate text-[11px] font-medium text-slate-500">
            {repairVisibleText(session.docTitle) || 'Sin documento'}
          </div>
          <div className="mt-1.5 flex min-w-0 items-center gap-2 text-[11px] text-slate-400">
            <span className="truncate">{formatSidebarSessionDate(session.lastMessageAt ?? session.createdAt)}</span>
            {cost > 0 && (
              <span className="shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-700 ring-1 ring-amber-100">
                ${cost.toFixed(6)}
              </span>
            )}
          </div>
        </button>

        <button
          onClick={onToggleMenu}
          className="mr-1 mt-2 rounded-md p-1.5 text-slate-400 opacity-0 transition hover:bg-slate-100 hover:text-slate-700 focus:opacity-100 group-hover:opacity-100"
          title="Opciones"
          aria-label="Opciones"
        >
          <MoreVertical className="h-4 w-4" />
        </button>
      </div>

      {menuOpen && (
        <div
          className="absolute right-2 top-10 z-30 min-w-44 rounded-lg border border-slate-200 bg-white p-1 shadow-xl"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            onClick={onToggleFavorite}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-slate-700 transition hover:bg-slate-100"
          >
            <Pin className="h-4 w-4" />
            <span>{session.favorite ? 'Quitar fijado' : 'Fijar'}</span>
          </button>
          <button
            onClick={onRename}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-slate-700 transition hover:bg-slate-100"
          >
            <Pencil className="h-4 w-4" />
            <span>Cambiar nombre</span>
          </button>
          <button
            onClick={onDelete}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-red-600 transition hover:bg-red-50"
          >
            <Trash2 className="h-4 w-4" />
            <span>Borrar</span>
          </button>
        </div>
      )}
    </div>
  );
}
