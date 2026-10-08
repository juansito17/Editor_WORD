import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { POST } from '../src/app/api/parse-document/route';
import { generateDocxBuffer } from '@/lib/docxGenerator';
import { buildEquationXml } from '@/lib/ommlGenerator';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function wordFile(body: string): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`);
    return zip.generateAsync({ type: 'nodebuffer' });
}

async function importWord(buffer: Buffer): Promise<any[]> {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(buffer)], 'ecuaciones.docx', { type: MIME }));
    const response = await POST(new Request('http://localhost/api/parse-document', { method: 'POST', body: form }));
    expect(response.status).toBe(200);
    return (await response.json()).blocks;
}

const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
// Built by hand (not by this app's generator) so the export test can recognize it verbatim.
const WORD_EQUATION = `<m:oMathPara><m:oMath><m:nary><m:naryPr><m:chr m:val="∑"/><m:limLoc m:val="undOvr"/></m:naryPr><m:sub>${r('k=0')}</m:sub><m:sup>${r('∞')}</m:sup><m:e><m:f><m:num>${r('1')}</m:num><m:den><m:sSup><m:e>${r('2')}</m:e><m:sup>${r('k')}</m:sup></m:sSup></m:den></m:f></m:e></m:nary>${r('=2')}</m:oMath></m:oMathPara>`;

describe('Word import of equations', () => {
    it('imports display equations as Equation blocks and inline ones as text', async () => {
        const body = [
            `<w:p><w:r><w:t xml:space="preserve">Sea </w:t></w:r><m:oMath><m:sSup><m:e>${r('x')}</m:e><m:sup>${r('2')}</m:sup></m:sSup></m:oMath><w:r><w:t xml:space="preserve"> el área.</w:t></w:r></w:p>`,
            `<w:p>${WORD_EQUATION}</w:p>`,
            // Numbered the way this app (and many APA templates) lay it out: equation | (n).
            buildEquationXml('\\frac{a}{b}', 3),
        ].join('');
        const blocks = await importWord(await wordFile(body));
        expect(blocks).toEqual([
            { type: 'Paragraph', text: 'Sea *x*<sup>2</sup> el área.' },
            expect.objectContaining({ type: 'Equation', text: '\\sum_{k=0}^{\\infty} \\frac{1}{2^{k}}=2' }),
            expect.objectContaining({ type: 'Equation', text: '\\frac{a}{b}', metadata: expect.objectContaining({ number: 3 }) }),
        ]);
    });

    it('exports an unedited imported equation with its original OMML', async () => {
        const [imported] = await importWord(await wordFile(`<w:p>${WORD_EQUATION}</w:p>`));
        const exportedXml = async (blocks: any[]) => (await JSZip.loadAsync(await generateDocxBuffer(blocks, []))).file('word/document.xml')!.async('string');

        expect(await exportedXml([imported])).toContain(WORD_EQUATION);
        // Once edited, the equation is rebuilt from its LaTeX.
        const edited = await exportedXml([{ ...imported, text: '\\frac{1}{2}' }]);
        expect(edited).not.toContain(WORD_EQUATION);
        expect(edited).toContain('<m:f>');
    });
});
