import { saveMedia, readMedia, deleteMedia, MAX_UPLOAD_BYTES, mediaHttpError, MediaError } from '@/lib/media/store';
import { MAX_PROJECT_ZIP_BYTES } from '@/lib/media/projectFilter';
import type { MediaAttachment } from '@/lib/media/types';

/** What the browser keeps: no extracted text and no project index, which the server reads itself. */
function reference({ extractedText: _text, project, ...rest }: MediaAttachment) {
    return project ? { ...rest, projectFiles: project.files.length } : rest;
}
export const runtime = 'nodejs';

export async function POST(req: Request) {
    try {
        // Read with an actual streaming bound, including requests without Content-Length.
        const reader = req.body?.getReader();
        if (!reader) throw new MediaError('Archivo requerido.');
        const chunks: Uint8Array[] = []; let size = 0;
        try {
            for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > Math.max(MAX_UPLOAD_BYTES, MAX_PROJECT_ZIP_BYTES) + 65536) { await reader.cancel(); throw new MediaError('Máximo 20 MB por archivo (28 MB para un proyecto comprimido).', 413); } chunks.push(value); }
        } finally { reader.releaseLock(); }
        const form = await new Request(req.url, { method: 'POST', headers: { 'content-type': req.headers.get('content-type') ?? '' }, body: Buffer.concat(chunks) }).formData();
        const file = form.get('file');
        if (!(file instanceof File)) throw new MediaError('Archivo requerido.');
        const inferred: Record<string, string> = { md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm', ogg: 'audio/ogg', flac: 'audio/flac', pdf: 'application/pdf', zip: 'application/zip', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
        const attachment = await saveMedia(Buffer.from(await file.arrayBuffer()), file.name, file.type && file.type !== 'application/octet-stream' ? file.type : inferred[file.name.split('.').pop()?.toLowerCase() || ''] || '');
        // Do not send extracted document bodies back in upload responses.
        return Response.json({ attachment: reference(attachment) }, { status: 201 });
    } catch (error) { return mediaHttpError(error); }
}
export async function GET(req: Request) {
    try {
        const url = new URL(req.url);
        const { attachment, bytes } = await readMedia(url.searchParams.get('id') ?? '');
        if (url.searchParams.get('metadata') === '1') return Response.json({ attachment: reference(attachment) });
        const range = req.headers.get('range');
        if (range && ['audio', 'video'].includes(attachment.kind)) {
            const match = /^bytes=(\d*)-(\d*)$/.exec(range);
            const start = match?.[1] ? Number(match[1]) : match?.[2] ? Math.max(0, bytes.length - Number(match[2])) : -1;
            const end = match?.[1] && match?.[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
            if (start < 0 || start >= bytes.length || end < start) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${bytes.length}` } });
            return new Response(new Uint8Array(bytes.subarray(start, end + 1)), { status: 206, headers: { 'Content-Type': attachment.mimeType, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
        }
        return new Response(new Uint8Array(bytes), { headers: {
            'Content-Type': attachment.mimeType, 'Content-Length': String(bytes.length), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
            'Accept-Ranges': ['audio', 'video'].includes(attachment.kind) ? 'bytes' : 'none',
            'Content-Disposition': `${url.searchParams.get('download') === '1' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
        } });
    } catch (error) { return mediaHttpError(error); }
}
export async function DELETE(req: Request) {
    try { await deleteMedia(new URL(req.url).searchParams.get('id') ?? ''); return Response.json({ deleted: true }); }
    catch (error) { return mediaHttpError(error); }
}
