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
});
