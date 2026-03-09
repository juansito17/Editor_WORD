import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/docxGenerator', () => ({
    generateApaDocxBuffer: vi.fn(),
}));

vi.mock('@/lib/citationCorrection', () => ({
    correctInTextCitations: vi.fn(),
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
        const citationCorrection = await import('@/lib/citationCorrection');
        vi.mocked(docxGenerator.generateApaDocxBuffer).mockResolvedValue(Buffer.from('PK\x03\x04'));
        vi.mocked(citationCorrection.correctInTextCitations).mockReturnValue({
            blocks: [{ type: 'Paragraph', text: 'Hello corrected' }],
            modifiedBlocks: 1,
            modifiedCitations: 1,
        });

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
        expect(citationCorrection.correctInTextCitations).toHaveBeenCalledWith([{ type: 'Paragraph', text: 'Hello' }]);
        expect(docxGenerator.generateApaDocxBuffer).toHaveBeenCalledWith([{ type: 'Paragraph', text: 'Hello corrected' }]);
    });

    it('should return 500 when docx generation fails', async () => {
        const docxGenerator = await import('@/lib/docxGenerator');
        vi.mocked(docxGenerator.generateApaDocxBuffer).mockRejectedValue(new Error('generation failed'));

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
});