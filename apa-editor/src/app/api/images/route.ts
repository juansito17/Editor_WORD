import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { readJsonBodyWithLimit, RequestBodyTooLargeError } from '@/lib/requestLimits';
import { getDb, isPostgresEnabled } from '@/lib/db/client';
import { images } from '@/lib/db/schema';
import { apiRoute } from '@/lib/auth/apiRoute';

const IMAGES_DIR = path.join(process.cwd(), 'data', 'images');
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_JSON_BYTES = 14 * 1024 * 1024;
const MAX_IMAGE_STORE_BYTES = 500 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function imagePath(hash: string) {
  return path.join(IMAGES_DIR, `${hash}.json`);
}

// GET /api/images?hash=abc123  → {data, mimeType}
async function handleGET(req: Request) {
  const { searchParams } = new URL(req.url);
  const hash = searchParams.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/.test(hash))
    return Response.json({ error: 'Invalid hash' }, { status: 400 });
  try {
    let content: string;
    if (isPostgresEnabled()) {
      const db = await getDb();
      const [row] = await db.select({ data: images.data, mimeType: images.mimeType }).from(images).where(eq(images.hash, hash));
      if (!row) throw new Error('Not found');
      content = JSON.stringify(row);
    } else {
      content = fs.readFileSync(imagePath(hash), 'utf8');
    }
    return new Response(content, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch {
    return Response.json({ error: 'Not found' }, { status: 404 });
  }
}

// POST /api/images  body: {data: string, mimeType: string}  → {hash}
async function handlePOST(req: Request) {
  try {
    const { data, mimeType } = await readJsonBodyWithLimit<{ data?: unknown; mimeType?: unknown }>(req, MAX_IMAGE_JSON_BYTES);
    if (typeof data !== 'string' || typeof mimeType !== 'string')
      return Response.json({ error: 'Missing fields' }, { status: 400 });
    if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
      return Response.json({ error: 'Unsupported image type' }, { status: 415 });
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 === 1) {
      return Response.json({ error: 'Invalid base64 image' }, { status: 400 });
    }
    const decodedBytes = Math.floor(data.length * 3 / 4);
    if (decodedBytes > MAX_IMAGE_BYTES) {
      return Response.json({ error: 'Image too large' }, { status: 413 });
    }
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    if (isPostgresEnabled()) {
      const db = await getDb();
      const [existing] = await db.select({ hash: images.hash }).from(images).where(eq(images.hash, hash));
      if (!existing) {
        const [{ total }] = await db.select({ total: sql<number>`coalesce(sum(${images.size}), 0)::bigint` }).from(images);
        if (Number(total) + data.length > MAX_IMAGE_STORE_BYTES) {
          return Response.json({ error: 'Image storage quota exceeded' }, { status: 507 });
        }
        await db.insert(images).values({ hash, mimeType, size: data.length, data }).onConflictDoNothing();
      }
      return Response.json({ hash });
    }
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
    const file = imagePath(hash);
    if (!fs.existsSync(file)) {
      const storedBytes = fs.readdirSync(IMAGES_DIR, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
        .reduce((total, entry) => total + fs.statSync(path.join(IMAGES_DIR, entry.name)).size, 0);
      if (storedBytes + data.length > MAX_IMAGE_STORE_BYTES) {
        return Response.json({ error: 'Image storage quota exceeded' }, { status: 507 });
      }
      fs.writeFileSync(file, JSON.stringify({ data, mimeType }));
    }
    return Response.json({ hash });
  } catch (err) {
    if (err instanceof RequestBodyTooLargeError) {
      return Response.json({ error: 'Image too large' }, { status: 413 });
    }
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
