import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import { generateApaDocxBuffer } from '../src/lib/docxGenerator';
import { cancelMediaJob, executeMediaJob, reserveMediaJob, validateMediaRequest, type MediaJobRequest } from '../src/lib/media/jobs';
import { readJob, saveJob, saveMedia, readMedia } from '../src/lib/media/store';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-media-jobs-')); vi.stubEnv('APA_EDITOR_STATE_DIR', dir); });
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await fs.rm(dir, { recursive: true, force: true }); });
function request(extra: Partial<MediaJobRequest> = {}): MediaJobRequest { return { id: randomUUID(), provider: 'openai-api', model: 'gpt-image-2.5-flare', operation: 'generate-image', prompt: 'A simple figure', generationKey: 'media-only', ...extra }; }
function wav(seconds: number) { const bytes = Buffer.alloc(44 + seconds*16000); bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length-8,4); bytes.write('WAVEfmt ',8); bytes.writeUInt32LE(16,16); bytes.writeUInt16LE(1,20); bytes.writeUInt16LE(1,22); bytes.writeUInt32LE(8000,24); bytes.writeUInt32LE(16000,28); bytes.writeUInt16LE(2,32); bytes.writeUInt16LE(16,34); bytes.write('data',36); bytes.writeUInt32LE(seconds*16000,40); return bytes; }

describe('media jobs: persistence, credentials, retries, cancellation and limits', () => {
    it('generates once, retrieves the output and exports the image to Word', async () => {
        const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ data: [{ b64_json: PNG }] }))); vi.stubGlobal('fetch', fetch);
        const input = request(); const { job } = await reserveMediaJob(input);
        const completed = await executeMediaJob(job.id, input);
        expect(completed.status).toBe('completed'); expect(completed.output?.kind).toBe('image');
        expect((await reserveMediaJob(input)).created).toBe(false);
        await executeMediaJob(job.id, input); expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer media-only');
        const json = await fs.readFile(path.join(dir, 'media', 'jobs', `${job.id}.json`), 'utf8'); expect(json).not.toContain('media-only'); expect(json).not.toContain(input.prompt);
        const media = await readMedia(completed.output!.id);
        const buffer = await generateApaDocxBuffer([{ type: 'Figure', text: '', metadata: { src: `data:image/png;base64,${media.bytes.toString('base64')}`, mediaId: media.attachment.id, title: 'Generated figure' } }]);
        const zip = await JSZip.loadAsync(buffer);
        expect(Object.keys(zip.files).some(name => name.startsWith('word/media/') && name.endsWith('.png'))).toBe(true);
        expect(await zip.file('word/document.xml')!.async('string')).toContain('a:blip');
    });
    it('reserves concurrent retries once and rejects reusing an ID for different content', async () => {
        const input = request(); const results = await Promise.all([reserveMediaJob(input), reserveMediaJob(input)]);
        expect(results.filter(result => result.created)).toHaveLength(1);
        await expect(reserveMediaJob({ ...input, prompt: 'Different request' })).rejects.toMatchObject({ status: 409 });
    });
    it('recovers Z.ai video by its remote ID using only GET', async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'remote-video', task_status: 'PROCESSING' })); vi.stubGlobal('fetch', fetch);
        const input = request({ provider: 'zai', model: 'cogvideox-3', operation: 'generate-video' }); const { job } = await reserveMediaJob(input);
        const running = await executeMediaJob(job.id, input); expect(running).toMatchObject({ status: 'running', remoteId: 'remote-video' });
        fetch.mockResolvedValue(Response.json({ task_status: 'PROCESSING' }));
        await executeMediaJob(job.id, undefined, 'zai-media');
        expect(fetch.mock.calls[1][0]).toContain('/async-result/remote-video'); expect(fetch.mock.calls[1][1].method).toBe('GET');
        expect(fetch.mock.calls.filter(call => call[1].method === 'POST')).toHaveLength(1);
    });
    it('never repeats a generation interrupted before its remote ID was saved', async () => {
        const input = request(); const { job } = await reserveMediaJob(input); await saveJob({ ...job, status: 'running' });
        const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
        expect((await executeMediaJob(job.id, undefined, 'media-only')).status).toBe('failed');
        expect(fetch).not.toHaveBeenCalled(); expect((await readJob(job.id)).error).toContain('No se repetirá');
    });
    it('keeps a remote task recoverable after quota failure without another POST', async () => {
        const input = request({ provider: 'zai', model: 'cogvideox-3', operation: 'generate-video' }); const { job } = await reserveMediaJob(input);
        await saveJob({ ...job, status: 'running', remoteId: 'quota-task', remoteKind: 'zai-video' });
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 429 })));
        const result = await executeMediaJob(job.id, undefined, 'media-only'); expect(result.status).toBe('running'); expect(result.error).toContain('cuota');
    });
    it('propagates background cancellation to Gemini and persists its terminal status', async () => {
        const input = request({ provider: 'gemini-api', model: 'gemini-omni-1.1-flash', operation: 'generate-video' }); const { job } = await reserveMediaJob(input);
        await saveJob({ ...job, status: 'running', remoteId: 'interaction-cancel', remoteKind: 'gemini-interaction' });
        const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'cancelled' })); vi.stubGlobal('fetch', fetch);
        const cancelled = await cancelMediaJob(job.id, 'gemini-generation'); expect(cancelled.status).toBe('cancelled');
        expect(fetch.mock.calls[0][0]).toContain('/interactions/interaction-cancel/cancel'); expect(fetch.mock.calls[0][1].headers['x-goog-api-key']).toBe('gemini-generation');
        await executeMediaJob(job.id, undefined, 'gemini-generation'); expect(fetch).toHaveBeenCalledTimes(1);
    });
    it('aborts an active generation and cancellation wins over execution cleanup', async () => {
        const fetch = vi.fn().mockImplementation((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true }))); vi.stubGlobal('fetch', fetch);
        const input = request(); const { job } = await reserveMediaJob(input); const execution = executeMediaJob(job.id, input);
        // The job reads and writes its state before calling the provider; under load that exceeds waitFor's 1 s default.
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1), { timeout: 10_000 });
        await cancelMediaJob(job.id); expect((await execution).status).toBe('cancelled'); expect((await readJob(job.id)).status).toBe('cancelled');
    });
    it('completes a Gemini background video by polling its existing interaction', async () => {
        const bytes = Buffer.alloc(24); bytes.writeUInt32BE(24); bytes.write('ftyp', 4);
        const fetch = vi.fn().mockResolvedValueOnce(Response.json({ id: 'video-1', status: 'in_progress' })).mockResolvedValueOnce(Response.json({ id: 'video-1', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'video', mime_type: 'video/mp4', data: bytes.toString('base64') }] }] })); vi.stubGlobal('fetch', fetch);
        const input = request({ provider: 'gemini-api', model: 'gemini-omni-1.1-flash', operation: 'generate-video' }); const { job } = await reserveMediaJob(input);
        expect((await executeMediaJob(job.id, input))).toMatchObject({ status: 'running', remoteId: 'video-1' });
        expect((await executeMediaJob(job.id, undefined, 'media-only')).output?.kind).toBe('video');
        expect(fetch.mock.calls[1][1].method).toBe('GET'); expect(fetch.mock.calls.filter(call => call[1].method === 'POST')).toHaveLength(1);
    });
    it('uses Gemini REST Interactions media steps for image editing and speech', async () => {
        const image = await saveMedia(Buffer.from(PNG, 'base64'), 'source.png', 'image/png');
        const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ id: 'image-edit', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'image', mime_type: 'image/png', data: PNG }] }] }))); vi.stubGlobal('fetch', fetch);
        const input = request({ provider: 'gemini-api', model: 'gemini-3.1-flash-image', operation: 'edit-image', inputIds: [image.id] }); const { job } = await reserveMediaJob(input);
        expect((await executeMediaJob(job.id, input)).status).toBe('completed');
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ input: [{ type: 'user_input', content: [{ type: 'text' }, { type: 'image', data: PNG }] }], response_format: { type: 'image' } });
        fetch.mockImplementation(() => Promise.resolve(Response.json({ id: 'speech', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'audio', mime_type: 'audio/wav', data: wav(1).toString('base64') }] }] })));
        const voice = request({ provider: 'gemini-api', model: 'gemini-3.8-flash-tts', operation: 'speech' }); const voiceJob = await reserveMediaJob(voice);
        expect((await executeMediaJob(voiceJob.job.id, voice)).output?.kind).toBe('audio');
        expect(JSON.parse(fetch.mock.calls[1][1].body).generation_config.speech_config).toEqual([{ voice: 'Kore' }]);
    });
    it('transcribes OpenAI and Z.ai audio using the correct multipart credentials', async () => {
        const audio = await saveMedia(wav(1), 'source.wav', 'audio/wav');
        const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ text: 'Transcribed text' }))); vi.stubGlobal('fetch', fetch);
        for (const provider of ['openai-api', 'zai'] as const) {
            const input = request({ provider, model: provider === 'zai' ? 'glm-asr-2512' : 'gpt-transcribe', operation: 'transcribe', prompt: '', inputIds: [audio.id], generationKey: `${provider}-media` }); const { job } = await reserveMediaJob(input);
            expect((await executeMediaJob(job.id, input))).toMatchObject({ status: 'completed', text: 'Transcribed text' });
        }
        expect(fetch.mock.calls[0][1].body).toBeInstanceOf(FormData); expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer zai-media');
    });
    it('blocks unsupported operations, missing independent keys and overlong input audio', async () => {
        const fetch = vi.fn(); vi.stubGlobal('fetch', fetch); vi.stubEnv('OPENAI_MEDIA_API_KEY', ''); vi.stubEnv('OPENAI_API_KEY', 'chat-secret');
        await expect(reserveMediaJob(request({ generationKey: undefined }))).rejects.toMatchObject({ status: 401 });
        await expect(reserveMediaJob(request({ operation: 'generate-video', model: 'sora-2' }))).rejects.toMatchObject({ status: 422 });
        const file = await saveMedia(wav(31), 'too-long.wav', 'audio/wav');
        await expect(validateMediaRequest(request({ provider: 'zai', operation: 'transcribe', model: 'glm-asr-2512', inputIds: [file.id] }))).rejects.toMatchObject({ status: 413 });
        expect(fetch).not.toHaveBeenCalled();
    });
});
