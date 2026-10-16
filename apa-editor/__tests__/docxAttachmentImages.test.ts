import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { saveMedia } from '@/lib/media/store';
import { prepareMediaMessages } from '@/lib/media/messages';
import { resolveDocImageTokens, runViewAttachmentImagesTool } from '@/lib/chat-edit/attachmentImagesTool';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
// 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function drawing(rid: string, alt: string): string {
    return `<w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="Imagen" descr="${alt}"/>`
        + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        + `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="${rid}"/></pic:blipFill></pic:pic>`
        + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
}

async function docxWithImages(): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="emf" ContentType="image/x-emf"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/><Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.emf"/></Relationships>');
    zip.file('word/media/image1.png', PNG);
    zip.file('word/media/image2.emf', Buffer.from([1, 0, 0, 0]));
    const body = `<w:p><w:r><w:t>Mapa del sitio:</w:t></w:r></w:p><w:p>${drawing('rId5', 'Mapa de la zona')}</w:p><w:p>${drawing('rId6', 'Diagrama viejo')}</w:p><w:p>${drawing('rId5', 'Mapa repetido')}</w:p>`;
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body}</w:body></w:document>`);
    return zip.generateAsync({ type: 'nodebuffer' });
}

let dir = '';
// saveMedia loads the DOCX readers on first use; loading them here keeps that cold start
// (slow while the whole suite runs in parallel) out of the 15 s test timeout.
beforeAll(() => Promise.all([import('@/lib/media/docxMarkdown'), import('mammoth')]));
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-docx-images-')); vi.stubEnv('APA_EDITOR_STATE_DIR', dir); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(dir, { recursive: true, force: true }); });

describe('images inside a DOCX chat attachment', () => {
    it('stores each image once and marks its place in the Markdown', async () => {
        const doc = await saveMedia(await docxWithImages(), 'informe.docx', DOCX);
        expect(doc.images).toHaveLength(1);
        expect(doc.images![0]).toMatchObject({ number: 1, mimeType: 'image/png', alt: 'Mapa de la zona' });
        expect(doc.extractedText).toContain('[Imagen 1: Mapa de la zona]');
        expect(doc.extractedText).toContain('[Imagen en formato image/x-emf, no disponible: Diagrama viejo]');
        expect(doc.extractedText).toContain('[Imagen 1: Mapa repetido]');
        expect(doc.extractedText).not.toContain('base64');

        const [message] = await prepareMediaMessages([{ role: 'user', content: 'Coloca el mapa', attachments: [{ ...doc, extractedText: undefined }] }], 'gemini-api', 'gemini-2.5-flash');
        expect(message.content).toContain(`Imagen 1 → __DOC_IMAGE_${doc.id.slice(0, 8)}_1__`);
        expect(message.content).toContain('view_attachment_images');
    });

    it('shows the requested images to the model and places them in the document', async () => {
        const doc = await saveMedia(await docxWithImages(), 'informe.docx', DOCX);
        const viewed = await runViewAttachmentImagesTool({ name: 'view_attachment_images', args: { id: doc.id, images: [1, 7] } } as any, [doc.id], 20 * 1024 * 1024);
        expect(viewed.images).toEqual([{ data: PNG.toString('base64'), mimeType: 'image/png' }]);
        expect(viewed.result).toContain('Imagen 7 no existe');

        const token = `__DOC_IMAGE_${doc.id.slice(0, 8)}_1__`;
        const blocks = [{ type: 'Paragraph', text: 'Mapa' }, { type: 'Figure', metadata: { src: token } }];
        const resolved = await resolveDocImageTokens(blocks, [doc.id]);
        expect(resolved[1].metadata.src).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
        // A document that is not part of the conversation never resolves.
        expect((await resolveDocImageTokens(blocks, []))[1].metadata.src).toBe(token);
    });
});

describe('images attached directly to the chat', () => {
    it('gives the model a token and places the original image in the document', async () => {
        const image = await saveMedia(PNG, 'boceto.png', 'image/png');
        const [message] = await prepareMediaMessages([{ role: 'user', content: 'Agrega el boceto', attachments: [{ ...image, data: undefined }] }], 'gemini-api', 'gemini-2.5-flash');
        const token = `__CHAT_IMAGE_${image.id.slice(0, 8)}__`;
        expect(message.content).toContain(token);
        expect(message.attachments).toHaveLength(1);

        const blocks = [{ type: 'Figure', metadata: { src: token, presentation: { caption: 'Boceto' } } }];
        const [figure] = await resolveDocImageTokens(blocks, [image.id]);
        expect(figure.metadata.src).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
        expect(figure.metadata.presentation).toEqual({ caption: 'Boceto' });
        expect((await resolveDocImageTokens(blocks, []))[0].metadata.src).toBe(token);
    });
});
