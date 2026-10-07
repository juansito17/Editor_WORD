import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { generateDocxBuffer } from '../src/lib/docxGenerator';
import { getPaginationOptions, paginateBlocksWithHeights } from '../src/app/editor/pageHelpers';
import { getPageGeometry } from '../src/lib/documentFormat';
import { estimateDocumentPageMetrics } from '../src/lib/documentPageMetrics';
import { resolveCaptionPresentation, resolveDocumentPresentation } from '../src/lib/modelPresentation';
import { getMainSystemPrompt } from '../src/lib/prompts';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';

const paper = [
    { type: 'TitlePage', metadata: { title: 'A Study on Testing', author: 'A. Gomez', affiliation: 'University X' } },
    { type: 'Abstract', text: 'This paper studies testing.', metadata: { label: 'Abstract—', keywords: ['testing'], keywordsLabel: 'Index Terms—' } },
    { type: 'Heading1', text: 'I. Introduction' },
    { type: 'Paragraph', text: 'Testing matters [1].' },
    { type: 'Heading2', text: 'A. Background' },
    { type: 'Figure', text: '', metadata: { src: PNG, presentation: { caption: { text: 'Fig. 1.', title: 'A dot.', position: 'below' } } } },
    { type: 'ReferenceHeading', text: 'References' },
    { type: 'Reference', text: '[1] A. Author, "Paper," 2024.' },
];

async function documentXml(blocks: any[], options: any = { documentFormat: 'ieee', citationStyle: 'ieee' }) {
    const zip = await JSZip.loadAsync(await generateDocxBuffer(blocks, undefined, options));
    return {
        document: await zip.file('word/document.xml')!.async('string'),
        styles: await zip.file('word/styles.xml')!.async('string'),
    };
}

function paragraphWith(xml: string, text: string): string {
    const match = xml.match(new RegExp(`<w:p[ >](?:(?!</w:p>)[\\s\\S])*?${text}(?:(?!</w:p>)[\\s\\S])*?</w:p>`));
    if (!match) throw new Error(`paragraph not found: ${text}`);
    return match[0];
}

describe('IEEE paper format', () => {
    it('keeps the title block, abstract and references in the flow of the page', async () => {
        const { document } = await documentXml(paper);
        expect(document).not.toContain('<w:br w:type="page"/>');
        expect(paragraphWith(document, 'A Study on Testing')).toContain('<w:sz w:val="48"/>');
    });

    it('uses the conference template margins on Letter paper', async () => {
        const { document } = await documentXml(paper);
        expect(document).toContain('<w:pgSz w:w="12240" w:h="15840"');
        expect(document).toMatch(/<w:pgMar w:top="1080" w:right="900" w:bottom="1440" w:left="900"/);
    });

    it('styles section headings in centered small caps and subsections in italics, without bold', async () => {
        const { document } = await documentXml(paper);
        const heading1 = paragraphWith(document, 'I. Introduction');
        expect(heading1).toContain('<w:smallCaps/>');
        expect(heading1).toContain('<w:jc w:val="center"/>');
        expect(heading1).not.toContain('<w:b/>');
        const heading2 = paragraphWith(document, 'A. Background');
        expect(heading2).toContain('<w:i/>');
        expect(heading2).not.toContain('<w:b/>');
    });

    it('indents body text 0.2 in and sets references in 8 pt with a hanging label', async () => {
        const { document } = await documentXml(paper);
        expect(paragraphWith(document, 'Testing matters')).toContain('w:firstLine="288"');
        const reference = paragraphWith(document, 'A. Author');
        expect(reference).toContain('<w:sz w:val="16"/>');
        expect(reference).toMatch(/<w:ind w:left="360" w:hanging="360"\/>/);
    });

    it('writes a figure caption on a single line', async () => {
        const { document } = await documentXml(paper);
        expect(paragraphWith(document, 'Fig. 1.')).toContain('A dot.');
    });

    it('gives the one-column title section the same page as the two-column body', async () => {
        const blocks = paper.map(block => block.type === 'TitlePage'
            ? { ...block, metadata: { ...block.metadata, documentPresentation: { layout: { columns: 2 } } } }
            : block);
        const { document } = await documentXml(blocks);
        expect(document).toContain('<w:cols w:num="2"');
        expect(document).not.toContain('w:w="11906"');
        expect(document).not.toContain('w:top="1in"');
    });

    it('keeps the APA page breaks before references and after the title page', async () => {
        const { document } = await documentXml(paper, { documentFormat: 'apa7', citationStyle: 'apa7' });
        expect(document.match(/<w:br w:type="page"\/>/g)?.length).toBeGreaterThanOrEqual(2);
    });

    it('paginates the title block and references in the Canvas flow', () => {
        const options = getPaginationOptions('ieee');
        expect(options).toMatchObject({ titlePageFillsPage: false, pageBreakBeforeReferences: false, pageBreakBeforeAppendix: false });
        const pages = paginateBlocksWithHeights(paper, paper.map(() => 40), options);
        expect(pages).toHaveLength(1);
        expect(getPaginationOptions('apa7')).toMatchObject({ titlePageFillsPage: true, pageBreakBeforeReferences: true });
    });

    it('estimates pages with the 10 pt line model', () => {
        const blocks = Array.from({ length: 30 }, () => ({ type: 'Paragraph', text: Array(100).fill('palabra').join(' ') }));
        const ieee = estimateDocumentPageMetrics(blocks, getPageGeometry('ieee'));
        const apa = estimateDocumentPageMetrics(blocks, getPageGeometry('apa7'));
        expect(ieee.estimatedWordPages).toBeLessThanOrEqual(4);
        expect(ieee.estimatedBodyPages).toBeLessThan(apa.estimatedBodyPages / 2);
    });

    it('numbers captions in Roman numerals only when the model declares it', () => {
        const table = { type: 'Table', text: '| A |\n| --- |\n| 1 |', metadata: { presentation: { caption: { label: 'TABLE', number: 'auto', numberFormat: 'upper-roman' } } } };
        const context = resolveDocumentPresentation([table]);
        expect(resolveCaptionPresentation(table, context, 'table', 4).text).toBe('TABLE IV');
        const plain = { ...table, metadata: { presentation: { caption: { label: 'TABLE', number: 'auto' } } } };
        expect(resolveCaptionPresentation(plain, resolveDocumentPresentation([plain]), 'table', 4).text).toBe('TABLE 4');
        const global = { ...plain, metadata: { ...plain.metadata, documentPresentation: { numbering: { tableFormat: 'upper-roman' } } } };
        expect(resolveCaptionPresentation(global, resolveDocumentPresentation([global]), 'table', 2).text).toBe('TABLE II');
    });

    it('gives the IEEE editor the paper structure and the shared working rules, without APA citation defaults', () => {
        const prompt = getMainSystemPrompt('ieee', 'ieee');
        expect(prompt).toContain('Sesgo hacia la acción');
        expect(prompt).toContain('edit_document');
        expect(prompt).not.toContain('(Autor, Año)');
        expect(prompt).not.toContain('Formato del documento IEEE 830');
    });
});
