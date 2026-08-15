import fs from 'fs';
import { Readable } from 'stream';
import path from 'path';
import crypto from 'crypto';
import { info, warn } from '@/lib/logger';



const DATA_DIR = path.join(process.cwd(), 'data', 'sessions');
const INDEX_FILE = path.join(DATA_DIR, '_index.json');
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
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

type SessionSummary = {
  id: string;
  title?: string;
  docTitle?: string;
  createdAt?: number;
  updatedAt?: number;
  lastMessageAt?: number;
  favorite?: boolean;
  isRenamed?: boolean;
  messageCount: number;
  totalCost?: number;
  [key: string]: unknown;
};

type StoredSession = SessionSummary & {
  chatThread?: unknown[];
};


function sessionSummary(session: StoredSession): SessionSummary {
  return {
    id: session.id,
    title: session.title,
    docTitle: session.docTitle,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastMessageAt: session.lastMessageAt,
    favorite: session.favorite,
    isRenamed: session.isRenamed,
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
      messageCount: 0,
      totalCost: extractFloat('totalCost'),
    };
  } catch {
    return null;
  }
}

function sessionSortTime(session: SessionSummary): number {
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

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');
  const rebuild = searchParams.get('rebuild') === 'true';

  if (id) {
    try {
      const filePath = sessionPath(id);
      const stat = fs.statSync(filePath);
      const stream = fs.createReadStream(filePath);
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': stat.size.toString(),
        },
      });
    } catch (err) {
      if (err instanceof Error && err.message.includes('Invalid session')) {
        return Response.json({ error: 'Invalid id' }, { status: 400 });
      }
      return Response.json({ error: 'Not found' }, { status: 404 });
    }
  }
  return Response.json(await runSerializedMutation(() => readAllSessions(rebuild)));
}



export async function PUT(req: Request) {
  try {
    const sessions = await req.json() as unknown;
    if (!Array.isArray(sessions)) return Response.json({ error: 'Expected array' }, { status: 400 });
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const validSessions = sessions.filter((s): s is StoredSession => {
      const id = (s as StoredSession | null)?.id;
      return typeof id === 'string' && SESSION_ID_RE.test(id);
    });
    if (validSessions.length !== sessions.length) {
      return Response.json({ error: 'Invalid session id' }, { status: 400 });
    }
    await runSerializedMutation(async () => {
      await Promise.all(validSessions.map(writeSession));
      const indexed = new Map(readIndex().map(summary => [summary.id, summary]));
      for (const session of validSessions) indexed.set(session.id, sessionSummary(session));
      await writeIndex(Array.from(indexed.values()).sort((a, b) => sessionSortTime(b) - sessionSortTime(a)));
    });
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await req.json() as StoredSession;
    if (!session?.id) return Response.json({ error: 'Missing id' }, { status: 400 });
    if (!SESSION_ID_RE.test(session.id)) return Response.json({ error: 'Invalid id' }, { status: 400 });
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
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    if (!id) return Response.json({ error: 'Missing id' }, { status: 400 });
    if (!SESSION_ID_RE.test(id)) return Response.json({ error: 'Invalid id' }, { status: 400 });
    await runSerializedMutation(async () => {
      try { await fs.promises.unlink(sessionPath(id)); } catch { /* already gone */ }
      await removeFromIndex(id);
    });
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
