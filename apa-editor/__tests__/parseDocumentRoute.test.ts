import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('mammoth', () => {
    const extractRawText = vi.fn();
    const convertToHtml = vi.fn();
    return {
        default: { extractRawText, convertToHtml },
        extractRawText,
        convertToHtml,
    };
});

vi.mock('jszip', () => ({
    default: {
        loadAsync: vi.fn().mockResolvedValue({
            file: vi.fn().mockReturnValue(null),
        }),
    },
}));

describe('parse-document route', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('should return 400 when no file is provided', async () => {
        const { POST } = await import('../src/app/api/parse-document/route');
        const req = new Request('http://localhost/api/parse-document', {
            method: 'POST',
            body: new FormData(),
        });

        const response = await POST(req);
        const payload = await response.json();

        expect(response.status).toBe(400);
        expect(payload.error).toContain('No file provided');
    });

    it('should normalize mammoth output successfully', async () => {
        const mammoth = await import('mammoth');
        vi.mocked(mammoth.extractRawText).mockResolvedValue({ value: 'Line 1\r\nLine 2\r\n\r\n' } as any);
        vi.mocked(mammoth.convertToHtml).mockResolvedValue({ value: '<p>Line 1</p><p>Line 2</p>' } as any);

        const { POST } = await import('../src/app/api/parse-document/route');
        const form = new FormData();
        form.append('file', new File([new Uint8Array([1, 2, 3])], 'paper.docx', {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }));

        const req = new Request('http://localhost/api/parse-document', {
            method: 'POST',
            body: form,
        });

        const response = await POST(req);
        const payload = await response.json();

        expect(response.status).toBe(200);
        expect(payload.text).toBe('Line 1\nLine 2');
    });

    it('should restore embedded editor blocks and comments when present', async () => {
        const mammoth = await import('mammoth');
        const JSZip = await import('jszip');
        const embeddedData = Buffer.from(JSON.stringify({
            blocks: [
                { type: 'Paragraph', text: 'Estado exacto guardado.' },
                { type: 'Equation', text: 'E = mc^2', metadata: { number: '1' } },
            ],
            comments: [
                { text: 'Comentario', blockIndices: [0], selection: 'Estado exacto guardado.' },
            ],
        })).toString('base64');
        const zip = {
            file: vi.fn((path: string) => path === 'customXml/item2.xml'
                ? { async: vi.fn().mockResolvedValue(`<apa:blocks><apa:data>${embeddedData}</apa:data></apa:blocks>`) }
                : null),
        };

        vi.mocked(JSZip.default.loadAsync).mockResolvedValue(zip as any);
        vi.mocked(mammoth.extractRawText).mockResolvedValue({ value: 'Texto visible del docx' } as any);

        const { POST } = await import('../src/app/api/parse-document/route');
        const form = new FormData();
        form.append('file', new File([new Uint8Array([1, 2, 3])], 'paper.docx', {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }));

        const response = await POST(new Request('http://localhost/api/parse-document', {
            method: 'POST',
            body: form,
        }));
        const payload = await response.json();

        expect(response.status).toBe(200);
        expect(payload.text).toBe('Texto visible del docx');
        expect(payload.blocks).toEqual([
            { type: 'Paragraph', text: 'Estado exacto guardado.' },
            { type: 'Equation', text: 'E = mc^2', metadata: { number: '1' } },
        ]);
        expect(payload.comments).toEqual([
            { text: 'Comentario', blockIndices: [0], selection: 'Estado exacto guardado.' },
        ]);
        expect(mammoth.convertToHtml).not.toHaveBeenCalled();
    });

    it('should return 500 when mammoth fails', async () => {
        const mammoth = await import('mammoth');
        vi.mocked(mammoth.extractRawText).mockRejectedValue(new Error('parse failed'));

        const { POST } = await import('../src/app/api/parse-document/route');
        const form = new FormData();
        form.append('file', new File([new Uint8Array([1, 2, 3])], 'paper.docx', {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }));

        const req = new Request('http://localhost/api/parse-document', {
            method: 'POST',
            body: form,
        });

        const response = await POST(req);
        const payload = await response.json();

        expect(response.status).toBe(500);
        expect(payload.error).toContain('parse failed');
    });

    it('should repair common UTF-8 mojibake sequences', async () => {
        const { repairMojibake } = await import('../src/app/api/parse-document/route');
        expect(repairMojibake('UrabÃ¡ y reseÃ±a histÃ³rica')).toBe('Urabá y reseña histórica');
        expect(repairMojibake('Texto normal')).toBe('Texto normal');
    });
});
