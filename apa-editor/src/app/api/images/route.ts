import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const IMAGES_DIR = path.join(process.cwd(), 'data', 'images');

function imagePath(hash: string) {
  return path.join(IMAGES_DIR, `${hash}.json`);
}

// GET /api/images?hash=abc123  → {data, mimeType}
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const hash = searchParams.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/.test(hash))
    return Response.json({ error: 'Invalid hash' }, { status: 400 });
  try {
    const content = fs.readFileSync(imagePath(hash), 'utf8');
    return new Response(content, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  } catch {
    return Response.json({ error: 'Not found' }, { status: 404 });
  }
}

// POST /api/images  body: {data: string, mimeType: string}  → {hash}
export async function POST(req: Request) {
  try {
    const { data, mimeType } = await req.json();
    if (typeof data !== 'string' || !mimeType)
      return Response.json({ error: 'Missing fields' }, { status: 400 });
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
    const file = imagePath(hash);
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify({ data, mimeType }));
    }
    return Response.json({ hash });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
