import { isServerKey, serverApiKey } from '@/lib/billing/meter';
import { isCommercialEdition } from '@/lib/edition';
import { createHash, randomUUID } from 'node:crypto';
import { assertMediaOperation, type MediaJob, type MediaOperation, type MediaProvider } from './types';
import { MAX_GENERATED_BYTES, MediaError, readJob, readMedia, saveJob, saveMedia } from './store';

export interface MediaJobRequest {
    id?: string;
    provider: MediaProvider;
    model: string;
    operation: MediaOperation;
    prompt: string;
    inputIds?: string[];
    /** Credentials belong exclusively to the selected generation service. Never persisted. */
    generationKey?: string;
    accessProvider?: string;
}
const active = new Map<string, AbortController>();
let reservation: Promise<unknown> = Promise.resolve();
const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta';
const ZAI = 'https://api.z.ai/api/paas/v4';
function credential(provider: MediaProvider, explicit?: string, accessProvider?: string): string {
    if (explicit !== undefined && typeof explicit !== 'string') throw new MediaError('Clave de generación inválida.');
    if (accessProvider !== undefined && accessProvider !== provider) throw new MediaError('El acceso seleccionado no admite generación mediante este proveedor.', 422);
    // Images, audio and video are priced per item, not per token: credits do not cover them, so the
    // commercial edition generates them only with the user's own key.
    if (isCommercialEdition() && (!explicit?.trim() || isServerKey(explicit))) throw new MediaError('Para generar imágenes, audio o video agrega tu propia clave de API del proveedor en Configuración.', 402);
    const key = explicit?.trim() || serverApiKey(accessProvider === provider ? provider === 'openai-api' ? 'OPENAI_API_KEY' : provider === 'gemini-api' ? 'GEMINI_API_KEY' : 'ZAI_API_KEY' : provider === 'openai-api' ? 'OPENAI_MEDIA_API_KEY' : provider === 'gemini-api' ? 'GEMINI_MEDIA_API_KEY' : 'ZAI_MEDIA_API_KEY');
    if (!key) throw new MediaError('Configura una clave de generación para este proveedor.', 401);
    return key;
}
export function validateMediaCredential(provider: MediaProvider, key?: string, accessProvider?: string) { credential(provider, key, accessProvider); }
export async function validateMediaRequest(input: MediaJobRequest) {
    try { assertMediaOperation(input.provider, input.operation, input.model); }
    catch (error) { throw new MediaError((error as Error).message, 422); }
    const key = credential(input.provider, input.generationKey, input.accessProvider);
    if (typeof input.prompt !== 'string' || input.prompt.length > 32000) throw new MediaError('Texto de generación inválido o demasiado largo.', 413);
    if (input.operation !== 'transcribe' && !input.prompt.trim()) throw new MediaError('Escribe las instrucciones de generación.');
    const ids = input.inputIds ?? [];
    if (!Array.isArray(ids) || ids.length > 1 || ids.some(id => typeof id !== 'string')) throw new MediaError('Selecciona como máximo un archivo para esta operación.');
    const files = await Promise.all(ids.map(readMedia));
    const edit = input.operation.startsWith('edit-');
    if ((edit || input.operation === 'transcribe') && files.length !== 1) throw new MediaError('Esta operación requiere un archivo adjunto.');
    if (['speech', 'generate-image', 'generate-video'].includes(input.operation) && files.length) throw new MediaError('Esta operación usa texto. Selecciona edición para trabajar con un archivo.', 422);
    if (files.some(file => file.attachment.kind !== (input.operation === 'edit-image' ? 'image' : input.operation === 'transcribe' ? 'audio' : 'video'))) throw new MediaError('El formato del archivo no es compatible con la operación.', 415);
    if (input.provider === 'openai-api' && input.operation === 'edit-image' && !['image/png', 'image/jpeg', 'image/webp'].includes(files[0].attachment.mimeType)) throw new MediaError('La edición de OpenAI admite PNG, JPEG y WebP. Cambia el archivo manualmente.', 415);
    if (input.provider === 'zai' && input.operation === 'generate-video' && input.prompt.length > 512) throw new MediaError('CogVideoX admite hasta 512 caracteres en las instrucciones.', 413);
    if (input.operation === 'edit-video') {
        const duration = files[0].attachment.durationSeconds;
        if (duration === undefined) throw new MediaError('No se pudo comprobar la duración. Usa un vídeo MP4 con duración identificable.', 422);
        if (duration > 10) throw new MediaError('Gemini Omni admite vídeos de entrada de hasta 10 segundos.', 413);
    }
    if (input.provider === 'zai' && input.operation === 'transcribe') {
        const audio = files[0].attachment;
        if (!['audio/wav', 'audio/x-wav', 'audio/mpeg'].includes(audio.mimeType)) throw new MediaError('Z.ai admite WAV y MP3 para transcripción.', 415);
        if (audio.durationSeconds === undefined) throw new MediaError('No se pudo comprobar la duración del audio. Usa un archivo WAV o MP3 válido.', 422);
        if (audio.durationSeconds > 30) throw new MediaError('Z.ai admite audio de hasta 30 segundos.', 413);
    }
    return { key, files };
}
/** Reserve before scheduling; retries with the same ID never generate twice. */
export async function reserveMediaJob(input: MediaJobRequest): Promise<{ job: MediaJob; created: boolean }> {
    await validateMediaRequest(input);
    const id = input.id ?? randomUUID();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)) throw new MediaError('Identificador de tarea inválido.');
    const requestHash = createHash('sha256').update(JSON.stringify([input.provider, input.model, input.operation, input.prompt, input.inputIds ?? []])).digest('hex');
    const operation = reservation.then(async () => {
        const previous = await readJob(id).catch(error => { if (error instanceof MediaError && error.status === 404) return null; throw error; });
        if (previous) {
            if (previous.requestHash !== requestHash) throw new MediaError('Este identificador ya corresponde a otra solicitud.', 409);
            return { job: previous, created: false };
        }
        const now = new Date().toISOString();
        const job: MediaJob = { id, provider: input.provider, accessProvider: input.accessProvider as MediaProvider | undefined, model: input.model, operation: input.operation, inputIds: input.inputIds ?? [], requestHash, status: 'pending', createdAt: now, updatedAt: now };
        await saveJob(job);
        return { job, created: true };
    });
    reservation = operation.catch(() => {});
    return operation;
}
async function checked(response: Response) {
    if (!response.ok) {
        // Avoid returning upstream bodies that can contain prompts, tokens or signed URLs.
        throw new MediaError(`El servicio respondió HTTP ${response.status}${response.status === 429 ? ' (cuota o límite de solicitudes)' : ''}.`, response.status === 429 ? 429 : 502);
    }
    return response;
}
async function json(url: string, key: string, signal: AbortSignal, body?: unknown) {
    const google = url.startsWith(GOOGLE);
    return (await checked(await fetch(url, {
        method: body === undefined ? 'GET' : 'POST', signal,
        headers: { 'Content-Type': 'application/json', ...(google ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }))).json();
}
async function boundedBytes(response: Response): Promise<Buffer> {
    await checked(response);
    if (!response.body || Number(response.headers.get('content-length') ?? 0) > MAX_GENERATED_BYTES) throw new MediaError('La salida excede el límite de tamaño.', 413);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > MAX_GENERATED_BYTES) throw new MediaError('La salida excede el límite de tamaño.', 413);
            chunks.push(value);
        }
    } finally { await reader.cancel(); }
    return Buffer.concat(chunks);
}
async function saveOutput(job: MediaJob, data: string, mime: string) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length > MAX_GENERATED_BYTES * 4 / 3 + 4) throw new MediaError('Salida de medios inválida o demasiado grande.', 502);
    const ext = mime.includes('png') ? 'png' : mime.includes('jpeg') ? 'jpg' : mime.includes('wav') ? 'wav' : mime.includes('webm') ? 'webm' : 'mp4';
    job.output = await saveMedia(Buffer.from(data, 'base64'), `${job.model}-${job.id}.${ext}`, mime, true);
    job.status = 'completed';
}
async function saveUrl(job: MediaJob, raw: string, signal: AbortSignal, key?: string, mime = 'video/mp4') {
    const url = new URL(raw);
    const allowed = job.provider === 'gemini-api' ? url.hostname === 'generativelanguage.googleapis.com'
        : ['z.ai', 'bigmodel.cn', 'bigmodelchina.cn', 'chatglm.cn', 'volces.com', 'aliyuncs.com'].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`));
    if (url.protocol !== 'https:' || url.username || url.password || !allowed) throw new MediaError('El servicio devolvió una URL de medios no permitida.', 502);
    const response = await fetch(url, { signal, redirect: 'error', ...(key && job.provider === 'gemini-api' ? { headers: { 'x-goog-api-key': key } } : {}) });
    const contentType = response.headers.get('content-type')?.split(';')[0];
    if (mime.startsWith('image/') && ['image/png', 'image/jpeg', 'image/webp'].includes(contentType || '')) mime = contentType!;
    const bytes = await boundedBytes(response);
    job.output = await saveMedia(bytes, `${job.model}-${job.id}.${mime.startsWith('image/') ? 'png' : 'mp4'}`, mime, true);
    job.status = 'completed';
}
async function uploadGeminiVideo(job: MediaJob, file: Awaited<ReturnType<typeof readMedia>>, key: string, signal: AbortSignal) {
    const start = await checked(await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
        method: 'POST', signal,
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json', 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': String(file.bytes.length), 'X-Goog-Upload-Header-Content-Type': file.attachment.mimeType },
        body: JSON.stringify({ file: { display_name: file.attachment.name } }),
    }));
    const upload = new URL(start.headers.get('x-goog-upload-url') || '');
    if (upload.protocol !== 'https:' || upload.hostname !== 'generativelanguage.googleapis.com') throw new MediaError('URL de carga de Gemini no permitida.', 502);
    const result = await (await checked(await fetch(upload, { method: 'POST', signal, redirect: 'error', headers: { 'Content-Type': file.attachment.mimeType, 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' }, body: new Uint8Array(file.bytes) }))).json();
    let remote = result.file;
    if (!/^files\/[A-Za-z0-9_-]+$/.test(remote?.name || '') || !remote.uri) throw new MediaError('Gemini no devolvió el archivo subido.', 502);
    job.remoteInputFile = { name: remote.name, uri: remote.uri }; await saveProgress(job);
    for (let attempts = 0; remote.state === 'PROCESSING' && attempts < 60; attempts++) {
        await new Promise<void>((resolve, reject) => {
            const abort = () => { clearTimeout(timer); reject(signal.reason); };
            const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 2000);
            if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
        });
        remote = await json(`${GOOGLE}/${remote.name}`, key, signal);
    }
    if (remote.state !== 'ACTIVE') throw new MediaError('Gemini no terminó de procesar el vídeo de entrada.', 502);
    return remote.uri as string;
}
async function consumeGemini(job: MediaJob, result: any, key: string, signal: AbortSignal) {
    if (result.id) { job.remoteId = result.id; job.remoteKind = 'gemini-interaction'; await saveProgress(job); }
    if (['failed', 'cancelled', 'incomplete'].includes(result.status)) throw new MediaError('Gemini rechazó o no completó la generación.', 422);
    if (result.status !== 'completed') return;
    const parts = (result.steps ?? []).filter((step: any) => step.type === 'model_output').flatMap((step: any) => step.content ?? []);
    const output = parts.find((part: any) => ['image', 'audio', 'video'].includes(part.type));
    if (output?.data) await saveOutput(job, output.data, output.mime_type || (output.type === 'audio' ? 'audio/wav' : output.type === 'video' ? 'video/mp4' : 'image/png'));
    else if (output?.uri) await saveUrl(job, output.uri, signal, key, output.mime_type);
    else throw new MediaError('Gemini completó la tarea sin el medio solicitado; revisa los filtros de contenido.', 422);
}
async function saveProgress(job: MediaJob) {
    if ((await readJob(job.id)).status === 'cancelled') throw new MediaError('Tarea cancelada.', 422);
    await saveJob(job);
}
export async function executeMediaJob(id: string, input?: MediaJobRequest, resumeKey?: string): Promise<MediaJob> {
    if (active.has(id)) return readJob(id);
    const controller = new AbortController();
    active.set(id, controller);
    let job: MediaJob | undefined;
    try {
        job = await readJob(id);
        if (['completed', 'failed', 'cancelled'].includes(job.status)) return job;
        const key = credential(job.provider, input?.generationKey ?? resumeKey, job.accessProvider);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600000)]);
        if (job.remoteId) {
            if (job.remoteKind === 'zai-video') {
                const result = await json(`${ZAI}/async-result/${encodeURIComponent(job.remoteId)}`, key, signal);
                if (result.task_status === 'FAIL') throw new MediaError('Z.ai rechazó la generación de vídeo.', 422);
                if (result.task_status === 'SUCCESS') {
                    if (!result.video_result?.[0]?.url) throw new MediaError('Z.ai no devolvió el vídeo.', 502);
                    await saveUrl(job, result.video_result[0].url, signal);
                }
            } else await consumeGemini(job, await json(`${GOOGLE}/interactions/${encodeURIComponent(job.remoteId)}`, key, signal), key, signal);
        } else {
            if (!input || job.status !== 'pending') throw new MediaError('La ejecución se interrumpió antes de recibir un identificador remoto. No se repetirá la generación; inicia otra tarea manualmente.', 409);
            const { files } = await validateMediaRequest(input);
            job.status = 'running'; job.updatedAt = new Date().toISOString();
            await saveJob(job); // A crash after this point must never repeat a POST.
            if (job.provider === 'openai-api') {
                if (job.operation === 'speech') {
                    const response = await fetch('https://api.openai.com/v1/audio/speech', { method: 'POST', signal, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: job.model, input: input.prompt, voice: 'coral', response_format: 'wav' }) });
                    await saveOutput(job, (await boundedBytes(response)).toString('base64'), 'audio/wav');
                } else if (job.operation === 'transcribe' || job.operation === 'edit-image') {
                    const form = new FormData();
                    form.append('model', job.model);
                    form.append(job.operation === 'transcribe' ? 'file' : 'image[]', new Blob([new Uint8Array(files[0].bytes)], { type: files[0].attachment.mimeType }), files[0].attachment.name);
                    if (job.operation === 'edit-image') form.append('prompt', input.prompt);
                    const result = await (await checked(await fetch(`https://api.openai.com/v1/${job.operation === 'transcribe' ? 'audio/transcriptions' : 'images/edits'}`, { method: 'POST', signal, headers: { Authorization: `Bearer ${key}` }, body: form }))).json();
                    if (job.operation === 'transcribe') { if (typeof result.text !== 'string') throw new MediaError('La transcripción no devolvió texto.', 502); job.text = result.text; job.status = 'completed'; }
                    else await saveOutput(job, result.data?.[0]?.b64_json ?? '', 'image/png');
                } else {
                    const result = await json('https://api.openai.com/v1/images/generations', key, signal, { model: job.model, prompt: input.prompt, size: '1024x1024', n: 1 });
                    await saveOutput(job, result.data?.[0]?.b64_json ?? '', 'image/png');
                }
            } else if (job.provider === 'zai') {
                if (job.operation === 'transcribe') {
                    const form = new FormData(); form.append('model', job.model); form.append('stream', 'false');
                    form.append('file', new Blob([new Uint8Array(files[0].bytes)], { type: files[0].attachment.mimeType }), files[0].attachment.name);
                    const result = await (await checked(await fetch(`${ZAI}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, signal, body: form }))).json();
                    if (typeof result.text !== 'string') throw new MediaError('La transcripción no devolvió texto.', 502);
                    job.text = result.text; job.status = 'completed';
                } else if (job.operation === 'generate-video') {
                    const result = await json(`${ZAI}/videos/generations`, key, signal, { model: job.model, prompt: input.prompt, quality: 'speed', with_audio: false });
                    if (!result.id || result.task_status === 'FAIL') throw new MediaError('Z.ai no aceptó la generación de vídeo.', 502);
                    job.remoteId = result.id; job.remoteKind = 'zai-video';
                } else {
                    const result = await json(`${ZAI}/images/generations`, key, signal, { model: job.model, prompt: input.prompt, size: job.model === 'glm-image' ? '1280x1280' : '1024x1024' });
                    if (!result.data?.[0]?.url) throw new MediaError('Z.ai no devolvió la imagen.', 502);
                    await saveUrl(job, result.data[0].url, signal, undefined, 'image/png');
                }
            } else if (job.operation === 'transcribe') {
                const result = await json(`${GOOGLE}/models/${job.model}:generateContent`, key, signal, { contents: [{ role: 'user', parts: [{ text: 'Transcribe fielmente este audio en su idioma original. Devuelve solo la transcripción.' }, { inlineData: { mimeType: files[0].attachment.mimeType, data: files[0].bytes.toString('base64') } }] }] });
                if (result.candidates?.[0]?.finishReason !== 'STOP') throw new MediaError('La transcripción fue rechazada o truncada.', 502);
                job.text = result.candidates[0].content?.parts?.map((part: any) => part.text ?? '').join(''); job.status = 'completed';
            } else {
                const content: unknown[] = [{ type: 'text', text: input.prompt }];
                for (const file of files) {
                    if (file.attachment.kind === 'video') content.push({ type: 'video', mime_type: file.attachment.mimeType, uri: await uploadGeminiVideo(job, file, key, signal) });
                    else content.push({ type: file.attachment.kind, mime_type: file.attachment.mimeType, data: file.bytes.toString('base64') });
                }
                const responseType = job.operation === 'speech' ? 'audio' : job.operation.includes('video') ? 'video' : 'image';
                const result = await json(`${GOOGLE}/interactions`, key, signal, {
                    model: job.model, input: [{ type: 'user_input', content }], store: true, background: responseType === 'video',
                    response_format: { type: responseType, ...(responseType === 'audio' ? { mime_type: 'audio/wav' } : {}) },
                    ...(responseType === 'audio' ? { generation_config: { speech_config: [{ voice: 'Kore' }] } } : {}),
                });
                await consumeGemini(job, result, key, signal);
            }
        }
    } catch (error) {
        if (!job) throw error;
        job.status = controller.signal.aborted ? 'cancelled' : job.remoteId && !(error instanceof MediaError && error.status === 422) ? 'running' : 'failed';
        job.error = error instanceof Error ? error.message : 'Error de generación.';
    } finally { active.delete(id); }
    // Cancellation wins over a response that arrived at the same time.
    if ((await readJob(id)).status === 'cancelled') return readJob(id);
    job!.updatedAt = new Date().toISOString();
    await saveJob(job!);
    return job!;
}
export async function cancelMediaJob(id: string, generationKey?: string): Promise<MediaJob> {
    const job = await readJob(id);
    if (!['completed', 'failed', 'cancelled'].includes(job.status)) {
        active.get(id)?.abort();
        job.status = 'cancelled'; job.updatedAt = new Date().toISOString();
        job.error = 'Consulta local cancelada. Una operación ya aceptada por el proveedor puede continuar en su servicio.';
        await saveJob(job);
        if (job.remoteKind === 'gemini-interaction' && job.remoteId && job.operation.includes('video')) {
            try {
                const key = credential(job.provider, generationKey, job.accessProvider);
                await json(`${GOOGLE}/interactions/${encodeURIComponent(job.remoteId)}/cancel`, key, AbortSignal.timeout(10000), {});
                job.error = 'Cancelación enviada a Gemini; consulta detenida.';
            } catch { job.error = 'Consulta detenida. No se confirmó la cancelación remota; la generación puede continuar en Gemini.'; }
            await saveJob(job);
        }
    }
    return job;
}
