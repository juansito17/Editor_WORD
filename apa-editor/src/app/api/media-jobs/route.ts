import { after } from 'next/server';
import { cancelMediaJob, executeMediaJob, reserveMediaJob, validateMediaCredential, type MediaJobRequest } from '@/lib/media/jobs';
import { mediaHttpError, MediaError, readJob } from '@/lib/media/store';
import { apiRoute } from '@/lib/auth/apiRoute';
import { bindToCurrentOwner } from '@/lib/auth/owner';
export const runtime = 'nodejs';
export const maxDuration = 600;
async function boundedJson(req: Request) {
    const reader = req.body?.getReader();
    if (!reader) return {};
    const chunks: Uint8Array[] = []; let size = 0;
    try {
        for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 100000) { await reader.cancel(); throw new MediaError('Solicitud demasiado grande.', 413); } chunks.push(value); }
    } finally { reader.releaseLock(); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new MediaError('JSON inválido.'); }
}
async function handlePOST(req: Request) {
    try {
        if (Number(req.headers.get('content-length') ?? 0) > 100000) throw new MediaError('Solicitud demasiado grande.', 413);
        const body = await boundedJson(req);
        if (!body || typeof body !== 'object') throw new MediaError('Solicitud inválida.');
        if (body.action === 'resume') {
            const job = await readJob(body.id);
            if (!['pending', 'running'].includes(job.status)) return Response.json({ job });
            validateMediaCredential(job.provider, body.generationKey, job.accessProvider);
            // Only poll existing remote operations. A missing remote ID never retries generation.
            after(bindToCurrentOwner(async () => { await executeMediaJob(job.id, undefined, body.generationKey); }));
            return Response.json({ job }, { status: 202 });
        }
        const input = body as MediaJobRequest;
        const { job, created } = await reserveMediaJob(input);
        if (created) after(bindToCurrentOwner(async () => { await executeMediaJob(job.id, input); }));
        return Response.json({ job }, { status: created ? 202 : 200 });
    } catch (error) { return mediaHttpError(error); }
}
async function handleGET(req: Request) {
    try { return Response.json({ job: await readJob(new URL(req.url).searchParams.get('id') ?? '') }, { headers: { 'Cache-Control': 'no-store' } }); }
    catch (error) { return mediaHttpError(error); }
}
async function handleDELETE(req: Request) {
    try { const body = await boundedJson(req); return Response.json({ job: await cancelMediaJob(new URL(req.url).searchParams.get('id') ?? '', body.generationKey) }); }
    catch (error) { return mediaHttpError(error); }
}

export const POST = apiRoute(handlePOST, { requiresAccount: true });
export const GET = apiRoute(handleGET, { requiresAccount: true });
export const DELETE = apiRoute(handleDELETE, { requiresAccount: true });
