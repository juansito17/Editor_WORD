import fs from 'fs';
import path from 'path';

const DATA_DIR = path.join(process.cwd(), 'data');
const SESSIONS_PATH = path.join(DATA_DIR, 'sessions.json');

function readSessions(): unknown[] {
  try {
    return JSON.parse(fs.readFileSync(SESSIONS_PATH, 'utf8'));
  } catch {
    return [];
  }
}

function writeSessions(sessions: unknown[]) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(SESSIONS_PATH, JSON.stringify(sessions));
}

export async function GET() {
  return Response.json(readSessions());
}

export async function PUT(req: Request) {
  try {
    const sessions = await req.json();
    if (!Array.isArray(sessions)) return Response.json({ error: 'Expected array' }, { status: 400 });
    writeSessions(sessions);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await req.json();
    if (!session?.id) return Response.json({ error: 'Missing id' }, { status: 400 });
    const sessions = readSessions() as any[];
    const idx = sessions.findIndex((s: any) => s.id === session.id);
    if (idx >= 0) sessions[idx] = session;
    else sessions.unshift(session);
    writeSessions(sessions.slice(0, 50));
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
    const sessions = readSessions().filter((s: any) => s.id !== id);
    writeSessions(sessions);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
