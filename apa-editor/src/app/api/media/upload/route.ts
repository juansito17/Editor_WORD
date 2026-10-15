import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { attachmentReference, MAX_UPLOAD_BYTES, MediaError, mediaHttpError, saveMedia, uploadDirectory, uploadsRoot } from '@/lib/media/store';
import { MAX_PROJECT_ZIP_BYTES } from '@/lib/media/projectFilter';
import { apiRoute } from '@/lib/auth/apiRoute';
import { currentOwnerId } from '@/lib/auth/owner';

export const runtime = 'nodejs';

/**
 * Upload in parts, for files larger than one request (the API proxy buffers bodies up to
 * 30 MB): start → PUT each part → complete. Only folders (ZIP) may exceed the 20 MB of a
 * normal attachment.
 */

const PART_BYTES = 8 * 1024 * 1024;
const STALE_MS = 24 * 60 * 60 * 1000;

interface UploadMeta { name: string; mimeType: string; size: number; created: number; ownerId?: string }

/** The upload's metadata; another owner's upload is reported as missing. */
async function readMeta(uploadId: string): Promise<UploadMeta> {
    let meta: UploadMeta;
    try { meta = JSON.parse(await fs.readFile(path.join(uploadDirectory(uploadId), 'meta.json'), 'utf8')); }
    catch { throw new MediaError('La subida no existe o caducó. Vuelve a adjuntar el archivo.', 404); }
    if ((meta.ownerId ?? currentOwnerId()) !== currentOwnerId()) throw new MediaError('La subida no existe o caducó. Vuelve a adjuntar el archivo.', 404);
    return meta;
}

/** Parts of uploads abandoned more than a day ago. */
async function removeStale(): Promise<void> {
    const dirs = await fs.readdir(uploadsRoot()).catch(() => [] as string[]);
    await Promise.all(dirs.map(async dir => {
        const stat = await fs.stat(path.join(uploadsRoot(), dir)).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > STALE_MS) await fs.rm(path.join(uploadsRoot(), dir), { recursive: true, force: true });
    }));
}

async function handlePOST(req: Request) {
    try {
        const body = await req.json().catch(() => ({})) as Record<string, unknown>;
        if (body.action === 'start') {
            const name = typeof body.name === 'string' ? body.name.slice(0, 200) : '';
            const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
            const size = Number(body.size);
            const zip = /zip/.test(mimeType) || /\.zip$/i.test(name);
            const limit = zip ? MAX_PROJECT_ZIP_BYTES : MAX_UPLOAD_BYTES;
            if (!name || !Number.isInteger(size) || size <= 0) throw new MediaError('Faltan el nombre o el tamaño del archivo.');
            if (size > limit) throw new MediaError(`El archivo ocupa ${(size / 1024 / 1024).toFixed(1)} MB; el máximo es ${limit / 1024 / 1024} MB.`, 413);
            await removeStale();
            const uploadId = randomUUID();
            await fs.mkdir(uploadDirectory(uploadId), { recursive: true });
            await fs.writeFile(path.join(uploadDirectory(uploadId), 'meta.json'), JSON.stringify({ name, mimeType, size, created: Date.now(), ownerId: currentOwnerId() } satisfies UploadMeta));
            return Response.json({ uploadId, partBytes: PART_BYTES, parts: Math.ceil(size / PART_BYTES) }, { status: 201 });
        }
        const uploadId = typeof body.uploadId === 'string' ? body.uploadId : '';
        if (body.action === 'abort') {
            if (await readMeta(uploadId).catch(() => null)) await fs.rm(uploadDirectory(uploadId), { recursive: true, force: true });
            return Response.json({ aborted: true });
        }
        if (body.action === 'complete') {
            const meta = await readMeta(uploadId);
            const count = Math.ceil(meta.size / PART_BYTES);
            const parts: Buffer[] = [];
            for (let index = 0; index < count; index++) {
                const part = await fs.readFile(path.join(uploadDirectory(uploadId), `${index}.part`)).catch(() => null);
                if (!part) throw new MediaError(`Falta la parte ${index + 1} de ${count}. Vuelve a adjuntar el archivo.`, 409);
                parts.push(part);
            }
            const bytes = Buffer.concat(parts);
            if (bytes.length !== meta.size) throw new MediaError('El archivo llegó incompleto. Vuelve a adjuntarlo.', 409);
            try {
                const attachment = await saveMedia(bytes, meta.name, meta.mimeType);
                return Response.json({ attachment: attachmentReference(attachment) }, { status: 201 });
            } finally {
                await fs.rm(uploadDirectory(uploadId), { recursive: true, force: true });
            }
        }
        throw new MediaError('Acción de subida desconocida.');
    } catch (error) { return mediaHttpError(error); }
}

async function handlePUT(req: Request) {
    try {
        const url = new URL(req.url);
        const uploadId = url.searchParams.get('uploadId') ?? '';
        const index = Number(url.searchParams.get('index'));
        const meta = await readMeta(uploadId);
        const count = Math.ceil(meta.size / PART_BYTES);
        if (!Number.isInteger(index) || index < 0 || index >= count) throw new MediaError('Número de parte inválido.');
        const expected = index === count - 1 ? meta.size - PART_BYTES * (count - 1) : PART_BYTES;
        const reader = req.body?.getReader();
        if (!reader) throw new MediaError('Parte vacía.');
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.length;
                if (size > expected) { await reader.cancel(); throw new MediaError('La parte es más grande de lo esperado.', 413); }
                chunks.push(value);
            }
        } finally { reader.releaseLock(); }
        if (size !== expected) throw new MediaError('La parte llegó incompleta.', 409);
        await fs.writeFile(path.join(uploadDirectory(uploadId), `${index}.part`), Buffer.concat(chunks));
        return Response.json({ received: index });
    } catch (error) { return mediaHttpError(error); }
}

export const POST = apiRoute(handlePOST, { requiresAccount: true });
export const PUT = apiRoute(handlePUT, { requiresAccount: true });
