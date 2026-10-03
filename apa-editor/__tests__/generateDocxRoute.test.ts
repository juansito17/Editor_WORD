import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/docxGenerator', () => ({
    generateApaDocxBuffer: vi.fn(),
    generateDocxBuffer: vi.fn(),
}));

describe('generate-docx route', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('should return 400 when blocks are missing', async () => {
        const { POST } = await import('../src/app/api/generate-docx/route');
        const req = new Request('http://localhost/api/generate-docx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ blocks: [] }),
        });

        const response = await POST(req);
        const payload = await response.json();

        expect(response.status).toBe(400);
        expect(payload.error).toContain('Blocks array is required');
    });

    it('should return a docx response when buffer generation succeeds', async () => {
        const docxGenerator = await import('@/lib/docxGenerator');
        vi.mocked(docxGenerator.generateDocxBuffer).mockResolvedValue(Buffer.from('PK\x03\x04'));

        const { POST } = await import('../src/app/api/generate-docx/route');
        const req = new Request('http://localhost/api/generate-docx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ blocks: [{ type: 'Paragraph', text: 'Hello' }] }),
        });

        const response = await POST(req);
        const body = Buffer.from(await response.arrayBuffer());

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toContain('wordprocessingml.document');
        expect(response.headers.get('Content-Disposition')).toContain('Documento_APA7.docx');
        expect(body.equals(Buffer.from('PK\x03\x04'))).toBe(true);
        expect(docxGenerator.generateDocxBuffer).toHaveBeenCalledWith([{ type: 'Paragraph', text: 'Hello' }], undefined, { citationStyle: 'apa7', documentFormat: 'apa7', apaPaperType: 'student' });
    });

    it('should return 500 when docx generation fails', async () => {
        const docxGenerator = await import('@/lib/docxGenerator');
        vi.mocked(docxGenerator.generateDocxBuffer).mockRejectedValue(new Error('generation failed'));

        const { POST } = await import('../src/app/api/generate-docx/route');
        const req = new Request('http://localhost/api/generate-docx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ blocks: [{ type: 'Paragraph', text: 'Hello' }] }),
        });

        const response = await POST(req);
        const payload = await response.json();

        expect(response.status).toBe(500);
        expect(payload.error).toContain('Error generating DOCX');
    });

    it('should pass IEEE style and filename when requested', async () => {
        const docxGenerator = await import('@/lib/docxGenerator');
        vi.mocked(docxGenerator.generateDocxBuffer).mockResolvedValue(Buffer.from('PK\x03\x04'));

        const { POST } = await import('../src/app/api/generate-docx/route');
        const req = new Request('http://localhost/api/generate-docx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ blocks: [{ type: 'Paragraph', text: 'Hello [1].' }], citationStyle: 'ieee' }),
        });

        const response = await POST(req);

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Disposition')).toContain('Documento_IEEE.docx');
        expect(docxGenerator.generateDocxBuffer).toHaveBeenCalledWith([{ type: 'Paragraph', text: 'Hello [1].' }], undefined, { citationStyle: 'ieee', documentFormat: 'ieee', apaPaperType: 'student' });
    });

    it('exports the IEEE 830 format with APA 7 citations and its own file suffix', async () => {
        const docxGenerator = await import('@/lib/docxGenerator');
        vi.mocked(docxGenerator.generateDocxBuffer).mockResolvedValue(Buffer.from('PK'));

        const { POST } = await import('../src/app/api/generate-docx/route');
        const blocks = [{ type: 'Heading1', text: 'Introducción' }];
        const req = new Request('http://localhost/api/generate-docx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // A stale citationStyle must not override the format's own.
            body: JSON.stringify({ blocks, documentFormat: 'ieee830', citationStyle: 'ieee' }),
        });

        const response = await POST(req);

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Disposition')).toContain('Documento_IEEE830.docx');
        expect(docxGenerator.generateDocxBuffer).toHaveBeenCalledWith(blocks, undefined, { citationStyle: 'apa7', documentFormat: 'ieee830', apaPaperType: 'student' });
    });

    it('derives the format from a legacy citationStyle-only request', async () => {
        const docxGenerator = await import('@/lib/docxGenerator');
        vi.mocked(docxGenerator.generateDocxBuffer).mockResolvedValue(Buffer.from('PK'));

        const { POST } = await import('../src/app/api/generate-docx/route');
        const req = new Request('http://localhost/api/generate-docx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ blocks: [{ type: 'Paragraph', text: 'x' }], citationStyle: 'ieee' }),
        });

        await POST(req);
        expect(docxGenerator.generateDocxBuffer).toHaveBeenCalledWith(
            [{ type: 'Paragraph', text: 'x' }],
            undefined,
            { citationStyle: 'ieee', documentFormat: 'ieee', apaPaperType: 'student' },
        );
    });

    it('rejects documents above the block limit before generation', async () => {
        const docxGenerator = await import('@/lib/docxGenerator');
        const { POST } = await import('../src/app/api/generate-docx/route');
        const req = new Request('http://localhost/api/generate-docx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ blocks: Array.from({ length: 5001 }, () => ({ type: 'Paragraph', text: 'x' })) }),
        });

        const response = await POST(req);
        expect(response.status).toBe(413);
        expect(docxGenerator.generateDocxBuffer).not.toHaveBeenCalled();
    });
});
