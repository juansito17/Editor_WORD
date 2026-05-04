import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/referenceTools', () => ({
    extractDoi: vi.fn(),
    resolveDoi: vi.fn(),
    buildApaFromCrossRef: vi.fn(),
    extractPdfText: vi.fn(),
    fetchUrlText: vi.fn(),
    isSsrfBlocked: vi.fn(),
}));

describe('extract-reference route', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('should resolve DOI payloads successfully', async () => {
        const tools = await import('@/lib/referenceTools');
        vi.mocked(tools.extractDoi).mockReturnValue('10.1234/example');
        vi.mocked(tools.resolveDoi).mockResolvedValue({
            type: 'doi',
            title: 'Testing APA output',
            authors: 'Smith, J.',
            year: '2024',
            source: 'Journal of Formatting',
            doi: '10.1234/example',
            raw: { title: ['Testing APA output'] },
        } as any);
        vi.mocked(tools.buildApaFromCrossRef).mockReturnValue('Smith, J. (2024). Testing APA output. *Journal of Formatting, 12*(3), 45-67. https://doi.org/10.1234/example');

        const { POST } = await import('../src/app/api/extract-reference/route');
        const req = new Request('http://localhost/api/extract-reference', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ doi: 'https://doi.org/10.1234/example' }),
        });

        const response = await POST(req as any);
        const payload = await response.json();

        expect(response.status).toBe(200);
        expect(payload.type).toBe('doi');
        expect(payload.doi).toBe('10.1234/example');
        expect(payload.reference).toContain('Testing APA output');
    });

    it('should return blocked error for disallowed urls', async () => {
        const tools = await import('@/lib/referenceTools');
        vi.mocked(tools.isSsrfBlocked).mockReturnValue(true);

        const { POST } = await import('../src/app/api/extract-reference/route');
        const req = new Request('http://localhost/api/extract-reference', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'http://localhost/private' }),
        });

        const response = await POST(req as any);
        const payload = await response.json();

        expect(response.status).toBe(400);
        expect(payload.error).toContain('URL no permitida');
    });

    it('should fallback to fetchUrlText when DOI resolution from url fails', async () => {
        const tools = await import('@/lib/referenceTools');
        vi.mocked(tools.isSsrfBlocked).mockReturnValue(false);
        vi.mocked(tools.extractDoi).mockReturnValue('10.1234/example');
        vi.mocked(tools.resolveDoi).mockRejectedValue(new Error('doi lookup failed'));
        vi.mocked(tools.fetchUrlText).mockResolvedValue({ title: 'Example Page', text: 'Readable content', resolvedUrl: 'https://example.com/page' });

        const { POST } = await import('../src/app/api/extract-reference/route');
        const req = new Request('http://localhost/api/extract-reference', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: 'https://example.org/page' }),
        });

        const response = await POST(req as any);
        const payload = await response.json();

        expect(response.status).toBe(200);
        expect(payload.type).toBe('url');
        expect(payload.title).toBe('Example Page');
        expect(payload.text).toBe('Readable content');
    });

    it('should handle pdf uploads successfully', async () => {
        const tools = await import('@/lib/referenceTools');
        vi.mocked(tools.extractPdfText).mockResolvedValue('Extracted PDF text');

        const { POST } = await import('../src/app/api/extract-reference/route');
        const form = new FormData();
        form.append('file', new File([new Uint8Array([1, 2, 3])], 'paper.pdf', { type: 'application/pdf' }));

        const req = new Request('http://localhost/api/extract-reference', {
            method: 'POST',
            body: form,
        });

        const response = await POST(req as any);
        const payload = await response.json();

        expect(response.status).toBe(200);
        expect(payload.type).toBe('pdf');
        expect(payload.filename).toBe('paper.pdf');
        expect(payload.text).toBe('Extracted PDF text');
    });

    it('should reject non-pdf uploads', async () => {
        const { POST } = await import('../src/app/api/extract-reference/route');
        const form = new FormData();
        form.append('file', new File(['hello'], 'notes.txt', { type: 'text/plain' }));

        const req = new Request('http://localhost/api/extract-reference', {
            method: 'POST',
            body: form,
        });

        const response = await POST(req as any);
        const payload = await response.json();

        expect(response.status).toBe(400);
        expect(payload.error).toContain('Solo se aceptan archivos PDF');
    });
});