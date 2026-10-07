import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const files = new Map<string, string>();

vi.mock('fs', () => ({
    default: {
        mkdirSync: vi.fn(),
        readFileSync: vi.fn((filePath: string) => {
            const value = files.get(filePath);
            if (value === undefined) throw new Error('ENOENT');
            return value;
        }),
        readdirSync: vi.fn(() => []),
        statSync: vi.fn(() => ({ size: 2, mtimeMs: 1 })),
        createReadStream: vi.fn(() => {
            throw new Error('stream not needed');
        }),
        unlinkSync: vi.fn(),
        promises: {
            writeFile: vi.fn(async (filePath: string, content: string) => {
                files.set(filePath, content);
            }),
            rename: vi.fn(async (from: string, to: string) => {
                const content = files.get(from);
                if (content === undefined) throw new Error('ENOENT');
                files.set(to, content);
                files.delete(from);
            }),
            unlink: vi.fn(async (filePath: string) => {
                files.delete(filePath);
            }),
        },
    },
}));

describe('sessions route', () => {
    beforeEach(() => {
        vi.resetModules();
        files.clear();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('rejects path traversal ids on GET', async () => {
        const { GET } = await import('../src/app/api/sessions/route');
        const response = await GET(new Request('http://localhost/api/sessions?id=..%2Fsecret'));

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'Invalid id' });
    });

    it('rejects path traversal ids on PATCH', async () => {
        const { PATCH } = await import('../src/app/api/sessions/route');
        const response = await PATCH(new Request('http://localhost/api/sessions', {
            method: 'PATCH',
            body: JSON.stringify({ id: '../secret', chatThread: [] }),
        }));

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'Invalid id' });
    });

    it('accepts safe session ids', async () => {
        const { PATCH } = await import('../src/app/api/sessions/route');
        const response = await PATCH(new Request('http://localhost/api/sessions', {
            method: 'PATCH',
            body: JSON.stringify({ id: 'session_123-abc', chatThread: [{ role: 'user', content: 'hola' }] }),
        }));

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ok: true });
    });

    it('applies the API access rules itself, since the proxy skips this route', async () => {
        const { GET, PATCH, PUT } = await import('../src/app/api/sessions/route');
        const MB = 1024 * 1024;

        const remote = await GET(new Request('http://192.168.1.10:3000/api/sessions', { headers: { host: '192.168.1.10:3000' } }));
        expect(remote.status).toBe(401);

        const crossSite = await PATCH(new Request('http://127.0.0.1:3000/api/sessions', {
            method: 'PATCH',
            headers: { host: '127.0.0.1:3000', origin: 'https://evil.example' },
            body: JSON.stringify({ id: 'session-x' }),
        }));
        expect(crossSite.status).toBe(403);

        const declared = (method: string, bytes: number) => new Request('http://127.0.0.1:3000/api/sessions', {
            method,
            headers: { host: '127.0.0.1:3000', 'content-length': String(bytes) },
            body: '{}',
        });
        expect((await PATCH(declared('PATCH', 401 * MB))).status).toBe(413);
        expect((await PUT(declared('PUT', 31 * MB))).status).toBe(413);
        expect(files.size).toBe(0);
    });

    it('rejects a body larger than its limit even without a declared length', async () => {
        const { PUT } = await import('../src/app/api/sessions/route');
        const chunk = new TextEncoder().encode(' '.repeat(1024 * 1024));
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                if (sent++ < 31) controller.enqueue(chunk);
                else controller.close();
            },
        });
        const response = await PUT(new Request('http://127.0.0.1:3000/api/sessions', {
            method: 'PUT',
            headers: { host: '127.0.0.1:3000' },
            body,
            duplex: 'half',
        } as RequestInit));
        expect(response.status).toBe(413);
    });

    it('answers 400 to malformed JSON', async () => {
        const { PATCH } = await import('../src/app/api/sessions/route');
        const response = await PATCH(new Request('http://127.0.0.1:3000/api/sessions', { method: 'PATCH', body: '{"id":' }));
        expect(response.status).toBe(400);
        expect(response.headers.get('cache-control')).toBe('no-store');
    });

    it('asks for the full session when the file store gets a delta', async () => {
        const { PATCH } = await import('../src/app/api/sessions/route');
        const response = await PATCH(new Request('http://localhost/api/sessions', {
            method: 'PATCH',
            body: JSON.stringify({ id: 'session-delta', title: 'x', __delta: { baseRevision: 1, collections: {} } }),
        }));

        expect(response.status).toBe(409);
        expect(files.size).toBe(0);
    });

    it('validates deltas before applying them', async () => {
        const { parseSessionDelta } = await import('../src/lib/storage/sessionStore');
        expect(parseSessionDelta({ baseRevision: 2, collections: { chatThread: { length: 2, items: [[1, { a: 1 }]] } } }))
            .toEqual({ baseRevision: 2, collections: { chatThread: { length: 2, items: [[1, { a: 1 }]] } } });
        expect(parseSessionDelta({ baseRevision: 2 })).toEqual({ baseRevision: 2, collections: {} });
        expect(parseSessionDelta({ baseRevision: -1 })).toBeNull();
        expect(parseSessionDelta({ baseRevision: 1, collections: { blocks: { length: 0, items: [] } } })).toBeNull();
        expect(parseSessionDelta({ baseRevision: 1, collections: { chatThread: { length: 1, items: [[1, {}]] } } })).toBeNull();
        expect(parseSessionDelta({ baseRevision: 1, collections: { chatThread: { length: 1, items: [{}] } } })).toBeNull();
    });

    it('serializes concurrent index updates without losing sessions', async () => {
        const { PATCH } = await import('../src/app/api/sessions/route');
        const responses = await Promise.all(['session-a', 'session-b'].map(id => PATCH(new Request('http://localhost/api/sessions', {
            method: 'PATCH',
            body: JSON.stringify({ id, chatThread: [{ role: 'user', content: id }] }),
        }))));

        expect(responses.every(response => response.status === 200)).toBe(true);
        const indexContent = Array.from(files.entries()).find(([filePath]) => filePath.endsWith('_index.json'))?.[1];
        expect(JSON.parse(indexContent ?? '[]').map((item: any) => item.id).sort()).toEqual(['session-a', 'session-b']);
    });
});
