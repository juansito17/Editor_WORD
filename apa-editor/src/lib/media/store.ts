import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { currentOwnerId, currentOwnerIsGuest, LOCAL_OWNER_ID } from '@/lib/auth/owner';
import { getDb, isPostgresEnabled } from '@/lib/db/client';
import { mediaAttachments, mediaJobs } from '@/lib/db/schema';
import type { DocumentAttachmentImage, MediaAttachment, MediaKind, MediaJob } from './types';
import type { DocxImage } from './docxMarkdown';
import { MAX_PROJECT_ZIP_BYTES } from './projectFilter';
import { blobStore, isS3MediaStorage, mediaRoot } from './blobStore';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_GENERATED_BYTES = 100 * 1024 * 1024;
// Folders of documents (PDF, slides) are large; the store holds a few of them (per owner).
const MAX_STORE_BYTES = 5 * 1024 * 1024 * 1024;
export const MEDIA_MIME_TYPES: Record<string, MediaKind> = {
    'image/png': 'image', 'image/jpeg': 'image', 'image/webp': 'image', 'image/gif': 'image',
    'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
    'text/plain': 'text', 'text/markdown': 'text', 'text/csv': 'text',
    'audio/wav': 'audio', 'audio/x-wav': 'audio', 'audio/mpeg': 'audio', 'audio/mp4': 'audio', 'audio/ogg': 'audio', 'audio/webm': 'audio', 'audio/flac': 'audio',
    'video/mp4': 'video', 'video/webm': 'video',
    // A ZIP is a code project (a folder upload is zipped in the browser).
    'application/zip': 'project',
};
/** Other names browsers give the same format. */
const MIME_ALIASES: Record<string, string> = { 'application/x-zip-compressed': 'application/zip', 'application/x-zip': 'application/zip' };
export class MediaError extends Error {
    /** `requiresAccount`: a guest reached a feature for accounts; the client offers signing in. */
    constructor(message: string, public status = 400, public requiresAccount = false) { super(message); }
}
function root() { return mediaRoot(); }
// The bytes go through `blobStore()` (disk or S3); with Postgres the attachment metadata and
// the jobs live in the database instead of the sibling .json files. Upload parts stay on disk.
/**
 * Attachment ids are content hashes. Outside the personal edition the owner is part of the
 * hash: two accounts uploading the same file get separate copies, so one deleting it never
 * removes the other's, and an id does not reveal that someone else holds the same file.
 * The local owner keeps the plain hash, so existing ids stay valid.
 */
export function mediaId(ownerId: string, mimeType: string, bytes: Buffer): string {
    const hash = createHash('sha256');
    if (ownerId !== LOCAL_OWNER_ID) hash.update(`owner:${ownerId}\0`);
    return hash.update(mimeType).update(bytes).digest('hex');
}
/** S3 keeps no sidecar JSON files: attachment metadata must be in Postgres. */
function assertStorageConfig() {
    if (isS3MediaStorage() && !isPostgresEnabled()) throw new MediaError('MEDIA_STORAGE=s3 requiere PostgreSQL (DATABASE_URL).', 500);
}
/** Parts of an upload sent in several requests (folders larger than one request). */
export function uploadDirectory(uploadId: string) {
    if (!/^[a-f0-9-]{36}$/.test(uploadId)) throw new MediaError('Referencia de subida inválida.');
    return path.join(root(), 'uploads', uploadId);
}
export function uploadsRoot() { return path.join(root(), 'uploads'); }
/** What the browser keeps of an attachment: no extracted text and no folder index, which the server reads itself. */
export function attachmentReference({ extractedText: _text, project, ...rest }: MediaAttachment) {
    return project ? { ...rest, projectFiles: project.files.length } : rest;
}
/** Blob key of the extracted text of the documents of a folder upload, next to its ZIP. */
function projectTextKey(id: string) { validateId(id); return `${id}.text.zip`; }
/** The extracted texts of a folder upload; null when it has none. Call `readMedia` first: it checks the owner. */
export async function readProjectTextBlob(id: string): Promise<Buffer | null> { return blobStore().get(projectTextKey(id)); }
function validateId(id: string) { if (!/^[a-f0-9]{64}$/.test(id)) throw new MediaError('Referencia de archivo inválida.'); }
function jobPath(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new MediaError('Referencia de tarea inválida.');
    return path.join(root(), 'jobs', `${id}.json`);
}
async function atomicJson(filename: string, value: unknown) {
    await fs.mkdir(path.dirname(filename), { recursive: true });
    const temp = `${filename}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 });
    await fs.rename(temp, filename);
}
let writeQueue: Promise<unknown> = Promise.resolve();
function serialized<T>(action: () => Promise<T>): Promise<T> {
    const operation = writeQueue.then(action, action);
    writeQueue = operation.catch(() => {});
    return operation;
}
function assertSignature(bytes: Buffer, mime: string) {
    const prefix = bytes.subarray(0, 16);
    const valid = mime === 'image/png' ? prefix.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
        : mime === 'image/jpeg' ? prefix[0] === 255 && prefix[1] === 216
        : mime === 'image/gif' ? /^GIF8[79]a/.test(prefix.toString('ascii'))
        : mime === 'image/webp' ? prefix.toString('ascii', 0, 4) === 'RIFF' && prefix.toString('ascii', 8, 12) === 'WEBP'
        : mime === 'application/pdf' ? prefix.toString('ascii', 0, 5) === '%PDF-'
        : mime.includes('wordprocessingml') || mime === 'application/zip' ? prefix.toString('ascii', 0, 2) === 'PK'
        : mime.includes('wav') ? prefix.toString('ascii', 0, 4) === 'RIFF' && prefix.toString('ascii', 8, 12) === 'WAVE'
        : mime.endsWith('/mp4') ? prefix.toString('ascii', 4, 8) === 'ftyp'
        : mime.endsWith('/webm') ? prefix.subarray(0, 4).equals(Buffer.from([26,69,223,163]))
        : mime === 'audio/ogg' ? prefix.toString('ascii', 0, 4) === 'OggS'
        : mime === 'audio/flac' ? prefix.toString('ascii', 0, 4) === 'fLaC'
        : mime === 'audio/mpeg' ? prefix.toString('ascii', 0, 3) === 'ID3' || prefix[0] === 255 && (prefix[1] & 224) === 224
        : true;
    if (!valid) throw new MediaError('El contenido no coincide con el formato del archivo.', 415);
}
/** Duration from the actual WAV container, not client supplied metadata. */
function audioDuration(bytes: Buffer, mime: string): number | undefined {
    if (mime.endsWith('/mp4')) {
        function box(start: number, end: number): number | undefined {
            for (let offset = start; offset + 8 <= end;) {
                const size = bytes.readUInt32BE(offset);
                if (size < 8 || offset + size > end) return undefined;
                const tag = bytes.toString('ascii', offset + 4, offset + 8);
                if (tag === 'mvhd' && size >= 32) {
                    const v1 = bytes[offset + 8] === 1;
                    const base = offset + (v1 ? 28 : 20);
                    if (base + (v1 ? 12 : 8) > offset + size) return undefined;
                    const scale = bytes.readUInt32BE(base);
                    const duration = v1 ? Number(bytes.readBigUInt64BE(base + 4)) : bytes.readUInt32BE(base + 4);
                    if (scale && duration > 0) return duration / scale;
                }
                if (tag === 'moov') { const duration = box(offset + 8, offset + size); if (duration !== undefined) return duration; }
                offset += size;
            }
            return undefined;
        }
        return box(0, bytes.length);
    }
    if (mime === 'audio/mpeg') {
        let seconds = 0;
        let frames = 0;
        let offset = 0;
        if (bytes.toString('ascii', 0, 3) === 'ID3' && bytes.length >= 10) {
            offset = 10 + ((bytes[6] & 127) << 21 | (bytes[7] & 127) << 14 | (bytes[8] & 127) << 7 | bytes[9] & 127);
            if (bytes[5] & 16) offset += 10;
        }
        while (offset + 4 <= bytes.length) {
            const header = bytes.readUInt32BE(offset);
            if ((header >>> 21) !== 2047) { offset++; continue; }
            const version = header >>> 19 & 3;
            const layer = header >>> 17 & 3;
            const bitrateIndex = header >>> 12 & 15;
            const rateIndex = header >>> 10 & 3;
            if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) { offset++; continue; }
            const rates = [44100, 48000, 32000];
            const rate = rates[rateIndex] / (version === 3 ? 1 : version === 2 ? 2 : 4);
            const bitrates = version === 3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] : [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
            const size = Math.floor((version === 3 ? 144 : 72) * bitrates[bitrateIndex] * 1000 / rate) + (header >>> 9 & 1);
            if (offset + size > bytes.length) break;
            seconds += (version === 3 ? 1152 : 576) / rate;
            frames++; offset += size;
        }
        return frames ? seconds : undefined;
    }
    if (!mime.includes('wav')) return undefined;
    let byteRate = 0;
    for (let offset = 12; offset + 8 <= bytes.length;) {
        const size = bytes.readUInt32LE(offset + 4);
        const tag = bytes.toString('ascii', offset, offset + 4);
        if (offset + 8 + size > bytes.length) break;
        if (tag === 'fmt ' && size >= 16) byteRate = bytes.readUInt32LE(offset + 16);
        if (tag === 'data' && byteRate) return size / byteRate;
        offset += 8 + size + size % 2;
    }
    return undefined;
}
async function storedBytes(ownerId: string): Promise<number> {
    if (isPostgresEnabled()) {
        const db = await getDb();
        const [{ total }] = await db.select({ total: sql<number>`coalesce(sum(${mediaAttachments.size}), 0)::bigint` }).from(mediaAttachments).where(eq(mediaAttachments.ownerId, ownerId));
        return Number(total);
    }
    const files = (await fs.readdir(root()).catch(() => [] as string[])).filter(file => file.endsWith('.bin'));
    return (await Promise.all(files.map(file => fs.stat(path.join(root(), file))))).reduce((sum, item) => sum + item.size, 0);
}
async function readAttachment(ownerId: string, id: string): Promise<MediaAttachment> {
    if (!isPostgresEnabled()) return JSON.parse(await fs.readFile(path.join(root(), `${id}.json`), 'utf8'));
    const db = await getDb();
    const [row] = await db.select({ attachment: mediaAttachments.attachment }).from(mediaAttachments).where(and(eq(mediaAttachments.id, id), eq(mediaAttachments.ownerId, ownerId)));
    if (!row) throw new MediaError('Archivo no encontrado.', 404);
    return row.attachment as MediaAttachment;
}
/** Stores one image embedded in a DOCX and returns the label that marks its place in the Markdown. */
async function saveDocumentImage(image: DocxImage, documentName: string, images: DocumentAttachmentImage[]): Promise<string> {
    const alt = image.alt.replace(/[\[\]]/g, '').slice(0, 300);
    const mimeType = image.contentType.toLowerCase() === 'image/jpg' ? 'image/jpeg' : image.contentType.toLowerCase();
    if (MEDIA_MIME_TYPES[mimeType] !== 'image') return `[Imagen en formato ${mimeType || 'desconocido'}, no disponible${alt ? `: ${alt}` : ''}]`;
    // The same picture used twice keeps one number (ids are content hashes, as in saveMedia).
    const id = mediaId(currentOwnerId(), mimeType, image.bytes);
    const existing = images.find(item => item.id === id);
    if (existing) return `[Imagen ${existing.number}${alt ? `: ${alt}` : ''}]`;
    try {
        const extension = mimeType.split('/')[1].replace('jpeg', 'jpg');
        const number = images.length + 1;
        const stored = await saveMedia(image.bytes, `${path.parse(documentName).name}-imagen-${number}.${extension}`, mimeType);
        images.push({ number, id: stored.id, mimeType, ...(alt ? { alt } : {}) });
        return `[Imagen ${number}${alt ? `: ${alt}` : ''}]`;
    } catch {
        return `[Imagen no disponible${alt ? `: ${alt}` : ''}]`;
    }
}
export async function saveMedia(bytes: Buffer, name: string, mimeType: string, generated = false): Promise<MediaAttachment> {
    // Read now: the write below is queued behind others and may run outside the request scope.
    const ownerId = currentOwnerId();
    assertStorageConfig();
    mimeType = mimeType.split(';')[0].toLowerCase();
    mimeType = MIME_ALIASES[mimeType] ?? mimeType;
    const kind = MEDIA_MIME_TYPES[mimeType];
    if (!kind) throw new MediaError('Formato de archivo no compatible.', 415);
    // Folders are indexed and searched by the agent: an account feature, not part of the trial.
    if (kind === 'project' && currentOwnerIsGuest()) throw new MediaError('Inicia sesión para subir carpetas o proyectos.', 403, true);
    if (!bytes.length || bytes.length > (generated ? MAX_GENERATED_BYTES : kind === 'project' ? MAX_PROJECT_ZIP_BYTES : MAX_UPLOAD_BYTES)) throw new MediaError('El archivo excede el límite permitido o está vacío.', 413);
    assertSignature(bytes, mimeType);
    const id = mediaId(ownerId, mimeType, bytes);
    const attachment: MediaAttachment = { id, name: path.basename(name).slice(0, 200), mimeType, kind, size: bytes.length, durationSeconds: audioDuration(bytes, mimeType) };
    if (kind === 'text') {
        try { attachment.extractedText = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { throw new MediaError('El archivo de texto debe estar codificado en UTF-8.'); }
    }
    let projectText: Buffer | null = null;
    if (kind === 'project') {
        // Loaded here like the DOCX reader: most importers of this module never see a ZIP.
        const { indexProjectArchive, packProjectText } = await import('./projectArchive');
        const { manifest, extracted } = await indexProjectArchive(bytes, attachment.name);
        attachment.project = manifest;
        projectText = await packProjectText(extracted);
    }
    if (kind === 'document') {
        // Markdown keeps headings, lists, tables and equations (as LaTeX); raw text is the fallback.
        // Embedded images are stored as their own attachments so the model can view and place them.
        // Loaded here: jsdom and mammoth take seconds to load, and most importers of this module never read a DOCX.
        const images: DocumentAttachmentImage[] = [];
        try {
            const { docxToMarkdown } = await import('./docxMarkdown');
            attachment.extractedText = await docxToMarkdown(bytes, { onImage: image => saveDocumentImage(image, attachment.name, images) });
            if (images.length) attachment.images = images;
        }
        catch {
            try {
                const { default: mammoth } = await import('mammoth');
                attachment.extractedText = (await mammoth.extractRawText({ buffer: bytes })).value;
            }
            catch { throw new MediaError('El archivo DOCX no contiene un documento válido.', 415); }
        }
    }
    return serialized(async () => {
        const blobs = blobStore();
        if (!await blobs.exists(`${id}.bin`)) {
            if (await storedBytes(ownerId) + bytes.length > MAX_STORE_BYTES) throw new MediaError('El almacén de archivos está lleno. Elimina archivos que ya no necesites.', 507);
            await blobs.put(`${id}.bin`, bytes);
        }
        if (projectText) await blobs.put(projectTextKey(id), projectText);
        if (isPostgresEnabled()) {
            const db = await getDb();
            await db.insert(mediaAttachments).values({ id, ownerId, size: attachment.size, attachment })
                .onConflictDoUpdate({ target: mediaAttachments.id, set: { size: attachment.size, attachment }, where: eq(mediaAttachments.ownerId, ownerId) });
        } else {
            await atomicJson(path.join(root(), `${id}.json`), attachment);
        }
        return attachment;
    });
}
export async function readMedia(id: string): Promise<{ attachment: MediaAttachment; bytes: Buffer }> {
    validateId(id);
    const ownerId = currentOwnerId();
    let attachment: MediaAttachment;
    try { attachment = await readAttachment(ownerId, id); }
    catch { throw new MediaError('Archivo no encontrado.', 404); }
    // The metadata, where the owner is checked, comes first: bytes are only read for an attachment the owner holds.
    const bytes = await blobStore().get(`${id}.bin`);
    if (!bytes) throw new MediaError('Archivo no encontrado.', 404);
    return { attachment, bytes };
}
export async function deleteMedia(id: string): Promise<void> {
    validateId(id);
    const ownerId = currentOwnerId();
    await serialized(async () => {
        if (isPostgresEnabled()) {
            const deleted = await (await getDb()).delete(mediaAttachments).where(and(eq(mediaAttachments.id, id), eq(mediaAttachments.ownerId, ownerId))).returning({ id: mediaAttachments.id });
            // Another owner's id, or one already gone: none of their files are touched.
            if (deleted.length === 0) return;
        }
        const blobs = blobStore();
        await Promise.all([fs.rm(path.join(root(), `${id}.json`), { force: true }), blobs.delete(`${id}.bin`), blobs.delete(projectTextKey(id))]);
        // A folder read moments ago stays in memory; drop it so its files are no longer served.
        (await import('./projectArchive')).forgetLoadedProject(id);
    });
}
export async function saveJob(job: MediaJob): Promise<void> {
    const filename = jobPath(job.id);
    if (!isPostgresEnabled()) return atomicJson(filename, job);
    const ownerId = currentOwnerId();
    const db = await getDb();
    const row = { status: job.status, updatedAt: job.updatedAt, job };
    // Job ids come from the client: never overwrite another owner's job.
    await db.insert(mediaJobs).values({ id: job.id, ownerId, ...row }).onConflictDoUpdate({ target: mediaJobs.id, set: row, where: eq(mediaJobs.ownerId, ownerId) });
}
export async function readJob(id: string): Promise<MediaJob> {
    const filename = jobPath(id);
    if (isPostgresEnabled()) {
        const ownerId = currentOwnerId();
        const db = await getDb();
        const [row] = await db.select({ job: mediaJobs.job }).from(mediaJobs).where(and(eq(mediaJobs.id, id), eq(mediaJobs.ownerId, ownerId)));
        if (!row) throw new MediaError('Tarea no encontrada.', 404);
        return row.job as MediaJob;
    }
    try { return JSON.parse(await fs.readFile(filename, 'utf8')); }
    catch (e) { if (e instanceof MediaError) throw e; throw new MediaError('Tarea no encontrada.', 404); }
}
export function mediaHttpError(error: unknown): Response {
    const requiresAccount = error instanceof MediaError && error.requiresAccount;
    return Response.json(
        { error: error instanceof Error ? error.message : 'Error de medios.', ...(requiresAccount ? { requiresAccount: true, login: '/login' } : {}) },
        { status: error instanceof MediaError ? error.status : 500, headers: requiresAccount ? { 'X-Requires-Account': '1' } : undefined },
    );
}
