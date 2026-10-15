import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { asc, eq } from 'drizzle-orm';
import { currentOwnerId } from '@/lib/auth/owner';
import { getDb, isPostgresEnabled } from '@/lib/db/client';
import { sessionFolders } from '@/lib/db/schema';
import { SESSION_ID_RE } from './fileSessionStore';

/** A sidebar folder. The list order is the order the sidebar shows them in. */
export interface SessionFolder {
  id: string;
  name: string;
  createdAt: number;
  /** Pinned folders are listed above the others. */
  pinned?: boolean;
}

export const MAX_SESSION_FOLDERS = 200;
export const MAX_SESSION_FOLDER_NAME = 80;

const FOLDERS_FILE = path.join(process.cwd(), 'data', 'session-folders.json');

/** Keeps the valid folders of an untrusted list (unique ids, trimmed non-empty names); null when it is not a list. */
export function parseSessionFolders(value: unknown): SessionFolder[] | null {
  if (!Array.isArray(value) || value.length > MAX_SESSION_FOLDERS) return null;
  const seen = new Set<string>();
  const folders: SessionFolder[] = [];
  for (const item of value) {
    const { id, name, createdAt, pinned } = (item ?? {}) as Partial<SessionFolder>;
    if (typeof id !== 'string' || !SESSION_ID_RE.test(id) || seen.has(id)) return null;
    if (typeof name !== 'string' || !name.trim()) return null;
    seen.add(id);
    folders.push({
      id,
      name: name.trim().slice(0, MAX_SESSION_FOLDER_NAME),
      createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? Math.trunc(createdAt) : Date.now(),
      ...(pinned === true ? { pinned: true } : {}),
    });
  }
  return folders;
}

const fileFolderStore = {
  async list(): Promise<SessionFolder[]> {
    try {
      return parseSessionFolders(JSON.parse(await fs.promises.readFile(FOLDERS_FILE, 'utf8'))) ?? [];
    } catch {
      return [];
    }
  },

  async replace(folders: SessionFolder[]): Promise<void> {
    await fs.promises.mkdir(path.dirname(FOLDERS_FILE), { recursive: true });
    const tempFile = `${FOLDERS_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.promises.writeFile(tempFile, JSON.stringify(folders));
    await fs.promises.rename(tempFile, FOLDERS_FILE);
  },
};

const pgFolderStore = {
  async list(): Promise<SessionFolder[]> {
    const ownerId = currentOwnerId();
    const db = await getDb();
    const rows = await db.select().from(sessionFolders).where(eq(sessionFolders.ownerId, ownerId)).orderBy(asc(sessionFolders.position));
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      createdAt: row.createdAt,
      ...(row.pinned ? { pinned: true } : {}),
    }));
  },

  async replace(folders: SessionFolder[]): Promise<void> {
    const ownerId = currentOwnerId();
    const db = await getDb();
    await db.transaction(async tx => {
      await tx.delete(sessionFolders).where(eq(sessionFolders.ownerId, ownerId));
      if (folders.length > 0) {
        await tx.insert(sessionFolders).values(folders.map((folder, position) => ({ ...folder, ownerId, pinned: folder.pinned === true, position })));
      }
    });
  },
};

/** Folder persistence, on the same backend as the sessions (see `sessionStore`). */
export function sessionFolderStore() {
  return isPostgresEnabled() ? pgFolderStore : fileFolderStore;
}
