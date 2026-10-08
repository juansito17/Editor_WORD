import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { docxToMarkdown } from '@/lib/media/docxMarkdown';
import { buildEquationXml } from '@/lib/ommlGenerator';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

async function buildDocx(body: string, styles = ''): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${styles ? '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' : ''}</Types>`);
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${styles ? '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' : ''}</Relationships>`);
    if (styles) zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}">${styles}</w:styles>`);
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`);
    return zip.generateAsync({ type: 'nodebuffer' });
}

const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const wr = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

describe('docxToMarkdown', () => {
    it('keeps headings, emphasis, lists and tables', async () => {
        const styles = `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>`;
        const body = `
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${wr('Resultados')}</w:p>
            <w:p>${wr('Texto ')}<w:r><w:rPr><w:b/></w:rPr><w:t>importante</w:t></w:r></w:p>
            <w:tbl>
              <w:tr><w:tc><w:p>${wr('Variable')}</w:p></w:tc><w:tc><w:p>${wr('Valor')}</w:p></w:tc></w:tr>
              <w:tr><w:tc><w:p>${wr('a|b')}</w:p></w:tc><w:tc><w:p>${wr('3')}</w:p></w:tc></w:tr>
            </w:tbl>`;
        const md = await docxToMarkdown(await buildDocx(body, styles));
        expect(md).toContain('# Resultados');
        expect(md).toContain('Texto **importante**');
        expect(md).toContain('| Variable | Valor |\n| --- | --- |\n| a\\|b | 3 |');
    });

    it('converts inline and display equations to LaTeX', async () => {
        const fraction = `<m:f><m:num>${r('a')}</m:num><m:den>${r('b')}</m:den></m:f>`;
        const square = `<m:sSup><m:e>${r('x')}</m:e><m:sup>${r('2')}</m:sup></m:sSup>`;
        const sum = `<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${r('i=1')}</m:sub><m:sup>${r('n')}</m:sup><m:e><m:sSub><m:e>${r('x')}</m:e><m:sub>${r('i')}</m:sub></m:sSub></m:e></m:nary>`;
        const root = `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${r('σ')}</m:e></m:rad>`;
        const body = `
            <w:p>${wr('Sea ')}<m:oMath>${fraction}</m:oMath>${wr(' la razón.')}</w:p>
            <w:p><m:oMathPara><m:oMath>${r('y=')}${square}${r('+')}${sum}${r('−')}${root}</m:oMath></m:oMathPara></w:p>`;
        const md = await docxToMarkdown(await buildDocx(body));
        expect(md).toContain('Sea $\\frac{a}{b}$ la razón.');
        expect(md).toContain('$$y=x^{2}+\\sum_{i=1}^{n} x_{i}-\\sqrt{\\sigma}$$');
    });

    it('converts delimiters, functions and matrices without raw pipes', async () => {
        const abs = `<m:d><m:dPr><m:begChr m:val="|"/><m:endChr m:val="|"/></m:dPr><m:e>${r('x')}</m:e></m:d>`;
        const sin = `<m:func><m:fName><m:r><m:rPr><m:sty m:val="p"/></m:rPr><m:t>sin</m:t></m:r></m:fName><m:e>${r('θ')}</m:e></m:func>`;
        const matrix = `<m:d><m:e><m:m><m:mr><m:e>${r('1')}</m:e><m:e>${r('0')}</m:e></m:mr><m:mr><m:e>${r('0')}</m:e><m:e>${r('1')}</m:e></m:mr></m:m></m:e></m:d>`;
        const body = `<w:p><m:oMath>${abs}${r('+')}${sin}</m:oMath></w:p><w:p><m:oMath>${matrix}</m:oMath></w:p>`;
        const md = await docxToMarkdown(await buildDocx(body));
        expect(md).toContain('$\\left\\vert x \\right\\vert+\\sin \\theta$');
        expect(md).toContain('$\\left(\\begin{matrix} 1 & 0 \\\\ 0 & 1 \\end{matrix} \\right)$');
        expect(md.replace(/\\\|/g, '')).not.toMatch(/\$[^$]*\|[^$]*\$/);
    });

    it('reads back the equations this app exports to Word', async () => {
        const body = buildEquationXml('\\frac{\\sum_{i=1}^{n} x_{i}}{n}', 1) + buildEquationXml('\\sqrt{a^{2}+b^{2}}');
        const md = await docxToMarkdown(await buildDocx(body));
        expect(md).toContain('$$\\frac{\\sum_{i=1}^{n} x_{i}}{n}$$');
        expect(md).toContain('(1)');
        expect(md).toContain('$$\\sqrt{a^{2}+b^{2}}$$');
    });
});
