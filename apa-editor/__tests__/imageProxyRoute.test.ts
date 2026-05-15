import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lookupMock = vi.fn();

vi.mock('node:dns/promises', () => ({
    default: { lookup: lookupMock },
}));

function nextRequest(url: string) {
    return { nextUrl: new URL(url) } as any;
}

describe('image-proxy route', () => {
    beforeEach(() => {
        vi.resetModules();
        lookupMock.mockReset();
        vi.stubGlobal('fetch', vi.fn());
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('blocks localhost URLs before fetch', async () => {
        const { GET } = await import('../src/app/api/image-proxy/route');
        const response = await GET(nextRequest('http://localhost/api/image-proxy?url=http://localhost/image.png'));

        expect(response.status).toBe(500);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('blocks hosts that resolve to private addresses', async () => {
        lookupMock.mockResolvedValue([{ address: '192.168.1.20', family: 4 }]);
        const { GET } = await import('../src/app/api/image-proxy/route');
        const response = await GET(nextRequest('http://localhost/api/image-proxy?url=https://example.test/image.png'));

        expect(response.status).toBe(500);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('returns proxied image content for public image URLs', async () => {
        lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
        vi.mocked(global.fetch as any).mockResolvedValue({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'image/png', 'content-length': '4' }),
            arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
        });

        const { GET } = await import('../src/app/api/image-proxy/route');
        const response = await GET(nextRequest('http://localhost/api/image-proxy?url=https://example.test/image.png'));

        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('image/png');
        expect(vi.mocked(global.fetch as any).mock.calls[0][1]).toMatchObject({
            redirect: 'manual',
            dispatcher: expect.any(Object),
        });
    });
});
