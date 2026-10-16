import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('mammoth', () => {
    const extractRawText = vi.fn();
    const convertToHtml = vi.fn();
    const images = {
        imgElement: vi.fn().mockImplementation((fn) => fn),
    };
    return {
        default: { extractRawText, convertToHtml, images },
        extractRawText,
        convertToHtml,
        images,
    };
});

vi.mock('jszip', () => ({
    default: {
        loadAsync: vi.fn().mockResolvedValue({
            file: vi.fn().mockReturnValue(null),
        }),
    },
}));

// Tests import these after vi.resetModules(); loading them once here keeps the first cold
// transform (slow while the suite runs in parallel) out of the test timeout.
beforeAll(() => Promise.all([import('../src/app/api/parse-document/route'), import('jszip'), import('mammoth')]));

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

    it('rejects oversized multipart requests before parsing form data', async () => {
        const { POST } = await import('../src/app/api/parse-document/route');
        const req = new Request('http://localhost/api/parse-document', {
            method: 'POST',
            headers: { 'Content-Length': String(27 * 1024 * 1024) },
            body: new Uint8Array([1]),
        });

        const response = await POST(req);
        expect(response.status).toBe(413);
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

    it('returns the document format of an exported SRS so the editor can restore it', async () => {
        const mammoth = await import('mammoth');
        const JSZip = await import('jszip');
        const embeddedData = Buffer.from(JSON.stringify({
            blocks: [{ type: 'Heading1', text: 'Introducción' }],
            comments: [],
            documentFormat: 'ieee830',
        })).toString('base64');
        const zip = {
            file: vi.fn((path: string) => path === 'customXml/item2.xml'
                ? { async: vi.fn().mockResolvedValue(`<apa:blocks><apa:data>${embeddedData}</apa:data></apa:blocks>`) }
                : null),
        };
        vi.mocked(JSZip.default.loadAsync).mockResolvedValue(zip as any);
        vi.mocked(mammoth.extractRawText).mockResolvedValue({ value: 'texto' } as any);

        const { POST } = await import('../src/app/api/parse-document/route');
        const form = new FormData();
        form.append('file', new File([new Uint8Array([1, 2, 3])], 'srs.docx', {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }));
        const payload = await (await POST(new Request('http://localhost/api/parse-document', { method: 'POST', body: form }))).json();

        expect(payload.documentFormat).toBe('ieee830');
        expect(payload.blocks).toEqual([{ type: 'Heading1', text: 'Introducción' }]);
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

    it('preserves note prefixes literally instead of inferring their language', async () => {
        const { normalizeMetadataStrings } = await import('../src/app/api/parse-document/route');
        expect(normalizeMetadataStrings({
            note: '注. モデルが選択した注記',
            french: 'Note. Texte choisi',
            arabic: 'ملاحظة. نص اختاره المستخدم',
        })).toEqual({
            note: '注. モデルが選択した注記',
            french: 'Note. Texte choisi',
            arabic: 'ملاحظة. نص اختاره المستخدم',
        });
    });

    it('should preserve formatting (bold, italic) and convert bullet paragraphs to ListItems', async () => {
        const JSZip = await import('jszip');
        const zip = {
            file: vi.fn((path: string) => path === 'word/document.xml'
                ? { async: vi.fn().mockResolvedValue('<w:document>...</w:document>') }
                : null),
        };
        vi.mocked(JSZip.default.loadAsync).mockResolvedValue(zip as any);

        const mammoth = await import('mammoth');
        vi.mocked(mammoth.extractRawText).mockResolvedValue({ value: 'Text' } as any);
        vi.mocked(mammoth.convertToHtml).mockResolvedValue({
            value: '<p>Some <strong style="color: blue">bold</strong> and <i class="it">italic</i> text</p>' +
                   '<p>• Bullet item 1</p>' +
                   '<li>Bullet item 2</li>' +
                   '<p>- Hyphen bullet</p>'
        } as any);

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
        expect(payload.blocks).toEqual([
            { type: 'Paragraph', text: 'Some **bold** and *italic* text' },
            { type: 'ListItem', text: 'Bullet item 1' },
            { type: 'ListItem', text: 'Bullet item 2' },
            { type: 'ListItem', text: 'Hyphen bullet' }
        ]);
    });

    it('preserves image alt text without guessing whether it is an equation in a particular language', async () => {
        const JSZip = await import('jszip');
        const zip = {
            file: vi.fn((path: string) => path === 'word/document.xml'
                ? { async: vi.fn().mockResolvedValue('<w:document>...</w:document>') }
                : null),
        };
        vi.mocked(JSZip.default.loadAsync).mockResolvedValue(zip as any);

        const mammoth = await import('mammoth');
        vi.mocked(mammoth.extractRawText).mockResolvedValue({ value: 'Text' } as any);
        vi.mocked(mammoth.convertToHtml).mockResolvedValue({
            value: '<p>Some text</p>' +
                   '<p><img src="data:image/png;base64,abc" alt="CPTP = 250 * 3.000 USD = 750.000 USD" /></p>' +
                   '<p><img src="data:image/png;base64,def" alt="E = mc^2 (1)" /></p>' +
                   '<p><img src="data:image/png;base64,ghi" alt="standard figure description" /></p>'
        } as any);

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
        expect(payload.blocks).toEqual([
            { type: 'Paragraph', text: 'Some text' },
            { type: 'Figure', text: '', metadata: { src: 'data:image/png;base64,abc', altText: 'CPTP = 250 * 3.000 USD = 750.000 USD' } },
            { type: 'Figure', text: '', metadata: { src: 'data:image/png;base64,def', altText: 'E = mc^2 (1)' } },
            { type: 'Figure', text: '', metadata: { src: 'data:image/png;base64,ghi', altText: 'standard figure description' } }
        ]);
    });

    it('preserves document structure and leaves semantic interpretation to the model', async () => {
        const JSZip = await import('jszip');
        const zip = {
            file: vi.fn((path: string) => path === 'word/document.xml'
                ? { async: vi.fn().mockResolvedValue('<w:document>...</w:document>') }
                : null),
        };
        vi.mocked(JSZip.default.loadAsync).mockResolvedValue(zip as any);

        const mammoth = await import('mammoth');
        vi.mocked(mammoth.extractRawText).mockResolvedValue({ value: 'Texto importado' } as any);
        vi.mocked(mammoth.convertToHtml).mockResolvedValue({
            value: '<p>Portada elegida por el usuario</p>' +
                '<hr />' +
                '<h1>Referencias</h1>' +
                '<p>Este párrafo sigue siendo un párrafo aunque tenga un DOI https://doi.org/10.1234/example</p>' +
                '<h2>Resumen</h2>' +
                '<p>Este texto sigue siendo un párrafo, no un bloque Abstract.</p>' +
                '<p>Tabla 1. Título proporcionado</p>' +
                '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>',
        } as any);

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
        expect(payload.blocks).toEqual([
            { type: 'Paragraph', text: 'Portada elegida por el usuario' },
            { type: 'PageBreak' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Paragraph', text: 'Este párrafo sigue siendo un párrafo aunque tenga un DOI https://doi.org/10.1234/example' },
            { type: 'Heading2', text: 'Resumen' },
            { type: 'Paragraph', text: 'Este texto sigue siendo un párrafo, no un bloque Abstract.' },
            { type: 'Paragraph', text: 'Tabla 1. Título proporcionado' },
            { type: 'Table', text: '| A | B |\n| --- | --- |\n| 1 | 2 |' },
        ]);
        expect(payload.blocks.some((block: { type: string }) => block.type === 'TitlePage')).toBe(false);
        expect(payload.blocks.some((block: { type: string }) => block.type === 'Reference')).toBe(false);
        expect(payload.blocks.some((block: { type: string }) => block.type === 'Abstract')).toBe(false);
        expect(payload.blocks.every((block: { metadata?: { type?: unknown } }) => block.metadata?.type === undefined)).toBe(true);
    });
});
