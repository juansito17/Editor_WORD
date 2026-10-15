import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/cacheManager', () => ({
    clearCache: vi.fn(),
}));

describe('clear-cache route', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('should clear the cache successfully', async () => {
        const { POST } = await import('../src/app/api/clear-cache/route');
        const response = await POST(new Request('http://localhost/api/clear-cache', { method: 'POST' }));
        const payload = await response.json();

        expect(response.status).toBe(200);
        expect(payload.ok).toBe(true);
        expect(payload.message).toContain('Cache limpiado');
    });

    it('should return 500 when clearing the cache fails', async () => {
        const cacheManager = await import('@/lib/cacheManager');
        vi.mocked(cacheManager.clearCache).mockImplementation(() => {
            throw new Error('disk error');
        });

        const { POST } = await import('../src/app/api/clear-cache/route');
        const response = await POST(new Request('http://localhost/api/clear-cache', { method: 'POST' }));
        const payload = await response.json();

        expect(response.status).toBe(500);
        expect(payload.ok).toBe(false);
        expect(payload.error).toContain('No se pudo limpiar');
    });
});
