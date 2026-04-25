import fs from 'fs';
import { Readable } from 'stream';
import path from 'path';
import { info, warn } from '@/lib/logger';



const DATA_DIR = path.join(process.cwd(), 'data', 'sessions');
const INDEX_FILE = path.join(DATA_DIR, '_index.json');

function sessionPath(id: string) {
  return path.join(DATA_DIR, `${id}.json`);
}

type SessionSummary = {
  id: string;
  title?: string;
  docTitle?: string;
  createdAt?: number;
  updatedAt?: number;
  lastMessageAt?: number;
  favorite?: boolean;
  messageCount: number;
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
    messageCount: Array.isArray(session.chatThread) ? session.chatThread.length : 0,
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
  await fs.promises.writeFile(INDEX_FILE, JSON.stringify(sessions));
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

function removeFromIndex(id: string) {
  const sessions = readIndex();
  writeIndex(sessions.filter((s) => s.id !== id));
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
      messageCount: 0,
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
    const filePath = sessionPath(id);
    try {
      const stat = fs.statSync(filePath);
      const stream = fs.createReadStream(filePath);
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': stat.size.toString(),
        },
      });
    } catch {
      return Response.json({ error: 'Not found' }, { status: 404 });
    }
  }
  return Response.json(await readAllSessions(rebuild));
}



export async function PUT(req: Request) {
  try {
    const sessions = await req.json() as unknown;
    if (!Array.isArray(sessions)) return Response.json({ error: 'Expected array' }, { status: 400 });
    fs.mkdirSync(DATA_DIR, { recursive: true });
    await Promise.all(sessions.filter((s): s is StoredSession => Boolean((s as StoredSession | null)?.id)).map(async session => {
      await writeSession(session);
      await updateIndex(sessionSummary(session));
    }));
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await req.json() as StoredSession;
    if (!session?.id) return Response.json({ error: 'Missing id' }, { status: 400 });
    await Promise.all([
      writeSession(session),
      updateIndex(sessionSummary(session)),
    ]);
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
    try { fs.unlinkSync(sessionPath(id)); } catch { /* already gone */ }
    removeFromIndex(id);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
