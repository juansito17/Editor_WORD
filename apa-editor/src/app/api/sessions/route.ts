import fs from 'fs';
import path from 'path';

const DATA_DIR = path.join(process.cwd(), 'data', 'sessions');

function sessionPath(id: string) {
  return path.join(DATA_DIR, `${id}.json`);
}

function readSession(id: string): unknown | null {
  try { return JSON.parse(fs.readFileSync(sessionPath(id), 'utf8')); }
  catch { return null; }
}

function sessionSummary(session: any) {
  const { chatThread, blocks, canvasHistory, checkpoints, rawContent, comments, ...meta } = session;
  return {
    ...meta,
    messageCount: Array.isArray(chatThread) ? chatThread.length : 0,
  };
}

function readAllSessions(): unknown[] {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const files = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json'));
    const sessions = files.map(f => {
      try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8')); }
      catch { return null; }
    }).filter(Boolean);
    return sessions
      .sort((a: any, b: any) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .map(sessionSummary);
  } catch {
    return [];
  }
}

function writeSession(session: any) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(sessionPath(session.id), JSON.stringify(session));
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');
  if (id) {
    const session = readSession(id);
    if (!session) return Response.json({ error: 'Not found' }, { status: 404 });
    return Response.json(session);
  }
  return Response.json(readAllSessions());
}

export async function PUT(req: Request) {
  try {
    const sessions = await req.json();
    if (!Array.isArray(sessions)) return Response.json({ error: 'Expected array' }, { status: 400 });
    fs.mkdirSync(DATA_DIR, { recursive: true });
    for (const session of sessions) {
      if (session?.id) writeSession(session);
    }
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await req.json();
    if (!session?.id) return Response.json({ error: 'Missing id' }, { status: 400 });
    writeSession(session);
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
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
