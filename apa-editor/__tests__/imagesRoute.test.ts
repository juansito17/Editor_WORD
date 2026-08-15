import { describe, expect, it } from 'vitest';
import { POST } from '../src/app/api/images/route';

describe('images route limits', () => {
    it('rejects unsupported MIME types', async () => {
        const response = await POST(new Request('http://localhost/api/images', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: 'YWJj', mimeType: 'text/html' }),
        }));
        expect(response.status).toBe(415);
    });

    it('rejects a declared body above the route limit before parsing', async () => {
        const response = await POST(new Request('http://localhost/api/images', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': String(15 * 1024 * 1024),
            },
            body: '{}',
        }));
        expect(response.status).toBe(413);
    });
});
