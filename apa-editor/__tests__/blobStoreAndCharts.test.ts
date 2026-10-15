import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFsBlobStore, createS3BlobStore } from '../src/lib/media/blobStore';
import { ChartBusyError, pythonEnvironment, resetChartQueueForTest, withChartSlot } from '../src/lib/chartProcess';
import { runAsOwner } from '../src/lib/auth/owner';

const KEY = `${'a'.repeat(64)}.bin`;

describe('blob stores', () => {
    let dir: string;
    beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-blobs-')); });
    afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

    it('fs: writes, reads, checks and deletes', async () => {
        const store = createFsBlobStore(dir);
        expect(await store.get(KEY)).toBeNull();
        await store.put(KEY, Buffer.from('hola'));
        expect(await store.exists(KEY)).toBe(true);
        expect((await store.get(KEY))!.toString()).toBe('hola');
        await store.delete(KEY);
        await store.delete(KEY);
        expect(await store.exists(KEY)).toBe(false);
    });

    it('rejects keys that are not content hashes', async () => {
        const store = createFsBlobStore(dir);
        await expect(store.get('../../.env.local')).rejects.toThrow('Invalid blob key');
    });

    it('s3: signs each request for the object URL and maps 404 to missing', async () => {
        const objects = new Map<string, Buffer>();
        const calls: Array<{ method: string; url: string; auth: string | null }> = [];
        const fetchMock = vi.fn(async (request: Request) => {
            calls.push({ method: request.method, url: request.url, auth: request.headers.get('authorization') });
            const key = new URL(request.url).pathname;
            if (request.method === 'PUT') { objects.set(key, Buffer.from(await request.arrayBuffer())); return new Response(null, { status: 200 }); }
            if (request.method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
            const body = objects.get(key);
            if (!body) return new Response('NoSuchKey', { status: 404 });
            return new Response(request.method === 'HEAD' ? null : new Uint8Array(body), { status: 200 });
        });
        const store = createS3BlobStore({
            endpoint: 'https://cuenta.r2.cloudflarestorage.com/', bucket: 'editor', prefix: '/media/',
            accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret', fetch: fetchMock as unknown as typeof fetch,
        });

        expect(await store.get(KEY)).toBeNull();
        await store.put(KEY, Buffer.from('bytes'));
        expect(await store.exists(KEY)).toBe(true);
        expect((await store.get(KEY))!.toString()).toBe('bytes');
        await store.delete(KEY);
        expect(await store.exists(KEY)).toBe(false);

        expect(calls[1]).toMatchObject({ method: 'PUT', url: `https://cuenta.r2.cloudflarestorage.com/editor/media/${KEY}` });
        for (const call of calls) expect(call.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/auto\/s3\/aws4_request/);
    });

    it('s3: reports other failures with their status', async () => {
        const store = createS3BlobStore({
            endpoint: 'https://s3.example.com', bucket: 'b', accessKeyId: 'k', secretAccessKey: 's',
            fetch: (async () => new Response('AccessDenied', { status: 403 })) as unknown as typeof fetch,
        });
        await expect(store.get(KEY)).rejects.toThrow('HTTP 403: AccessDenied');
    });
});

describe('chart process limits', () => {
    beforeEach(() => resetChartQueueForTest());
    afterEach(() => vi.unstubAllEnvs());

    it('gives Python an allowlisted environment without secrets', () => {
        const env = pythonEnvironment({ Path: 'C:\\Python', SYSTEMROOT: 'C:\\Windows', GEMINI_API_KEY: 'k', DATABASE_URL: 'postgres://x', ANTHROPIC_API_KEY: 'k' } as unknown as NodeJS.ProcessEnv);
        expect(env).toEqual({ Path: 'C:\\Python', SYSTEMROOT: 'C:\\Windows', PYTHONIOENCODING: 'utf-8' });
    });

    it('runs at most CHART_MAX_CONCURRENCY renders at once', async () => {
        vi.stubEnv('CHART_MAX_CONCURRENCY', '2');
        let running = 0;
        let peak = 0;
        const render = async () => {
            running++; peak = Math.max(peak, running);
            await new Promise(resolve => setTimeout(resolve, 10));
            running--;
            return 'ok';
        };
        expect(await Promise.all(Array.from({ length: 5 }, () => withChartSlot(render)))).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
        expect(peak).toBe(2);
    });

    it('frees the slot when a render fails', async () => {
        vi.stubEnv('CHART_MAX_CONCURRENCY', '1');
        await expect(withChartSlot(async () => { throw new Error('falló'); })).rejects.toThrow('falló');
        expect(await withChartSlot(async () => 'siguiente')).toBe('siguiente');
    });

    it('commercial: one render at a time per account', async () => {
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        let release!: () => void;
        const first = runAsOwner('ana', () => withChartSlot(() => new Promise<string>(resolve => { release = () => resolve('ana'); })));
        await expect(runAsOwner('ana', () => withChartSlot(async () => 'otra'))).rejects.toThrow(ChartBusyError);
        expect(await runAsOwner('beto', () => withChartSlot(async () => 'beto'))).toBe('beto');
        release();
        expect(await first).toBe('ana');
        expect(await runAsOwner('ana', () => withChartSlot(async () => 'después'))).toBe('después');
    });
});
