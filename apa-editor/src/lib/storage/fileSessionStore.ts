import fs from 'fs';
import { Readable } from 'stream';
import path from 'path';
import crypto from 'crypto';
import { info, warn } from '@/lib/logger';

/** Legacy store: one JSON file per session under data/sessions plus an `_index.json`. */

const DATA_DIR = path.join(process.cwd(), 'data', 'sessions');
const INDEX_FILE = path.join(DATA_DIR, '_index.json');
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
let mutationQueue: Promise<void> = Promise.resolve();

function runSerializedMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(operation, operation);
  mutationQueue = result.then(() => undefined, () => undefined);
  return result;
}

function sessionPath(id: string) {
  if (!SESSION_ID_RE.test(id)) {
    throw new Error('Invalid session id');
  }

  const baseDir = path.resolve(DATA_DIR);
  const resolved = path.resolve(baseDir, `${id}.json`);
  const relative = path.relative(baseDir, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Invalid session path');
  }

  return resolved;
}

export type SessionSummary = {
  id: string;
  title?: string;
  docTitle?: string;
  createdAt?: number;
  updatedAt?: number;
  lastMessageAt?: number;
  favorite?: boolean;
  isRenamed?: boolean;
  folderId?: string | null;
  messageCount: number;
  totalCost?: number;
  [key: string]: unknown;
};

export type StoredSession = SessionSummary & {
  chatThread?: unknown[];
};


export function sessionSummary(session: StoredSession): SessionSummary {
  return {
    id: session.id,
    title: session.title,
    docTitle: session.docTitle,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastMessageAt: session.lastMessageAt,
    favorite: session.favorite,
    isRenamed: session.isRenamed,
    folderId: typeof session.folderId === 'string' ? session.folderId : undefined,
    messageCount: Array.isArray(session.chatThread) ? session.chatThread.length : 0,
    totalCost: (session as any).totalCost,
  };
}

function readIndex(): SessionSummary[] {
  try {
    const data = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    return Array.isArray(data) ? data as SessionSummary[] : [];
  } catch {
    return [];
  }
}

async function writeIndex(sessions: SessionSummary[]) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tempFile = `${INDEX_FILE}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.promises.writeFile(tempFile, JSON.stringify(sessions));
  await fs.promises.rename(tempFile, INDEX_FILE);
}

async function updateIndex(summary: SessionSummary) {
  const sessions = readIndex();
  const idx = sessions.findIndex((s) => s.id === summary.id);
  if (idx >= 0) {
    sessions[idx] = summary;
  } else {
    sessions.push(summary);
  }
  await writeIndex(sessions);
}

async function removeFromIndex(id: string) {
  const sessions = readIndex();
  await writeIndex(sessions.filter((s) => s.id !== id));
}

function readSessionMeta(filePath: string): SessionSummary | null {
  try {
    const stat = fs.statSync(filePath);
    const fd = fs.openSync(filePath, 'r');
    const readSize = 16384;
    const buf = Buffer.alloc(readSize);
    const bytesRead = fs.readSync(fd, buf, 0, readSize, 0);
    fs.closeSync(fd);
    
    const chunk = buf.subarray(0, bytesRead).toString('utf8');
    
    const extractStr = (key: string): string | undefined => {
      const m = chunk.match(new RegExp(`"${key}"\\s*:\\s*"([^"]*?)"`));
      return m ? m[1] : undefined;
    };
    const extractNum = (key: string): number | undefined => {
      const m = chunk.match(new RegExp(`"${key}"\\s*:\\s*(\\d+)`));
      return m ? Number(m[1]) : undefined;
    };
    const extractBool = (key: string): boolean | undefined => {
      const m = chunk.match(new RegExp(`"${key}"\\s*:\\s*(true|false)`));
      return m ? m[1] === 'true' : undefined;
    };
    const extractFloat = (key: string): number | undefined => {
      const m = chunk.match(new RegExp(`"${key}"\\s*:\\s*([0-9]+\\.[0-9]+)`));
      return m ? Number(m[1]) : undefined;
    };

    const id = extractStr('id');
    if (!id) return null;

    return {
      id,
      title: extractStr('title'),
      docTitle: extractStr('docTitle'),
      createdAt: extractNum('createdAt'),
      updatedAt: extractNum('updatedAt') ?? extractNum('lastMessageAt') ?? stat.mtimeMs,
      lastMessageAt: extractNum('lastMessageAt') ?? stat.mtimeMs,
      favorite: extractBool('favorite'),
      isRenamed: extractBool('isRenamed'),
      folderId: extractStr('folderId'),
      messageCount: 0,
      totalCost: extractFloat('totalCost'),
    };
  } catch {
    return null;
  }
}

export function sessionSortTime(session: SessionSummary): number {
  return session.updatedAt ?? session.lastMessageAt ?? session.createdAt ?? 0;
}

function sessionIdFromFile(fileName: string): string {
  return fileName.replace(/\.json$/i, '');
}

async function buildIndex(): Promise<SessionSummary[]> {
  try {
    info(`[sessions] rebuilding index for ${DATA_DIR}`);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json') && f !== '_index.json');
    info(`[sessions] found ${files.length} session files`);
    
    const summaries: SessionSummary[] = [];
    for (const f of files) {
      try {
        const summary = readSessionMeta(path.join(DATA_DIR, f));
        if (summary) summaries.push(summary);
      } catch (e) {
        warn(`[sessions] failed to read meta for ${f}: ${String(e)}`);
      }
    }

    summaries.sort((a, b) => sessionSortTime(b) - sessionSortTime(a));
    await writeIndex(summaries);
    info(`[sessions] buildIndex complete: ${summaries.length} entries`);
    return summaries;
  } catch (err) {
    warn(`[sessions] buildIndex failed: ${String(err)}`);
    return [];
  }
}

async function readAllSessions(forceRebuild = false): Promise<SessionSummary[]> {
  if (forceRebuild || !fs.existsSync(INDEX_FILE)) {
    return await buildIndex();
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json') && f !== '_index.json');
  const fileIds = new Set(files.map(sessionIdFromFile));
  const indexedById = new Map(readIndex().filter(s => s?.id && fileIds.has(s.id)).map(s => [s.id, s]));
  let changed = indexedById.size !== readIndex().length;

  for (const fileName of files) {
    const id = sessionIdFromFile(fileName);
    if (indexedById.has(id)) continue;
    const summary = readSessionMeta(path.join(DATA_DIR, fileName));
    if (summary) {
      indexedById.set(summary.id, summary);
      changed = true;
    }
  }

  const sessions = Array.from(indexedById.values()).sort((a, b) => sessionSortTime(b) - sessionSortTime(a));
  if (changed || sessions.length !== files.length) {
    await writeIndex(sessions);
  }
  return sessions;
}



async function writeSession(session: StoredSession) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  await fs.promises.writeFile(sessionPath(session.id), JSON.stringify(session));
}

export class InvalidSessionIdError extends Error {}

export const fileSessionStore = {
  list(rebuild = false): Promise<SessionSummary[]> {
    return runSerializedMutation(() => readAllSessions(rebuild));
  },

  async read(id: string): Promise<{ body: ReadableStream; size?: number } | null> {
    let filePath: string;
    try {
      filePath = sessionPath(id);
    } catch {
      throw new InvalidSessionIdError('Invalid session id');
    }
    try {
      const stat = fs.statSync(filePath);
      const stream = fs.createReadStream(filePath);
      return { body: Readable.toWeb(stream) as ReadableStream, size: stat.size };
    } catch {
      return null;
    }
  },

  async putMany(sessions: StoredSession[]): Promise<void> {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    await runSerializedMutation(async () => {
      await Promise.all(sessions.map(writeSession));
      const indexed = new Map(readIndex().map(summary => [summary.id, summary]));
      for (const session of sessions) indexed.set(session.id, sessionSummary(session));
      await writeIndex(Array.from(indexed.values()).sort((a, b) => sessionSortTime(b) - sessionSortTime(a)));
    });
  },

  async patch(session: StoredSession): Promise<void> {
    await runSerializedMutation(async () => {
      const filePath = sessionPath(session.id);
      let existingSession = {};
      try {
        if (fs.existsSync(filePath)) {
          existingSession = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        }
      } catch { /* ignore */ }
      const mergedSession = { ...existingSession, ...session };
      await writeSession(mergedSession);
      await updateIndex(sessionSummary(mergedSession));
    });
  },

  async remove(id: string): Promise<void> {
    await runSerializedMutation(async () => {
      try { await fs.promises.unlink(sessionPath(id)); } catch { /* already gone */ }
      await removeFromIndex(id);
    });
  },
};
