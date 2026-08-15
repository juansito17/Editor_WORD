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
