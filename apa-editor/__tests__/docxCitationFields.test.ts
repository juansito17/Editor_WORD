import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { generateDocxBuffer } from '../src/lib/docxGenerator';

const references = [
    { type: 'Reference', text: 'García, A. (2023). Título uno. Editorial.', metadata: { sourceId: 'src-garcia', authors: [{ last: 'García', first: 'A.' }], year: '2023', title: 'Título uno', publisher: 'Editorial' } },
    { type: 'Reference', text: 'Smith, J., Doe, K., & Roe, L. (2019). Title. Publisher.', metadata: { sourceId: 'src-smith', authors: [{ last: 'Smith', first: 'J.' }, { last: 'Doe', first: 'K.' }, { last: 'Roe', first: 'L.' }], year: '2019', title: 'Title', publisher: 'Publisher' } },
];

async function exportDocumentXml(blocks: any[], options: Parameters<typeof generateDocxBuffer>[2]) {
    const zip = await JSZip.loadAsync(await generateDocxBuffer([...blocks, ...references], [], options));
    return zip.file('word/document.xml')!.async('string');
}

function paragraphContaining(xml: string, marker: string): string {
    const paragraph = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).find(p => p.includes(marker));
    expect(paragraph, `paragraph ${marker}`).toBeDefined();
    return paragraph!;
}

const citationControls = (paragraph: string) => (paragraph.match(/<w:sdt>[\s\S]*?<\/w:sdt>/g) ?? []).filter(sdt => sdt.includes('<w:citation/>'));
const visibleText = (xml: string) => (xml.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/g) ?? []).map(t => t.replace(/<[^>]+>/g, '')).join('');

describe('Word citation controls', () => {
    it('frames a citation wrapped in or containing inline marks without leaving the marks visible', async () => {
        const xml = await exportDocumentXml([
            { type: 'Paragraph', text: 'MK1 Énfasis **(García, 2023)** aquí.', metadata: { presentation: { citations: [{ text: '(García, 2023)', sourceIds: ['src-garcia'] }] } } },
            { type: 'Paragraph', text: 'MK2 Según Smith *et al.* (2019) funciona.', metadata: { presentation: { citations: [{ text: 'Smith *et al.* (2019)', sourceIds: ['src-smith'] }] } } },
        ], { citationStyle: 'apa7' });

        const bold = paragraphContaining(xml, 'MK1');
        expect(visibleText(bold)).toBe('MK1 Énfasis (García, 2023) aquí.');
        expect(citationControls(bold)).toHaveLength(1);
        expect(citationControls(bold)[0]).toContain('<w:b/>');

        const etAl = paragraphContaining(xml, 'MK2');
        expect(visibleText(etAl)).toBe('MK2 Según Smith et al. (2019) funciona.');
        const [control] = citationControls(etAl);
        expect(visibleText(control)).toBe('Smith et al. (2019)');
        expect(control).toMatch(/<w:i\/>[\s\S]*et al\./);
    });

    it('gives the citation the font size of the surrounding text in an IEEE table and note', async () => {
        const citations = [{ text: '[1]', sourceIds: ['src-garcia'] }];
        const xml = await exportDocumentXml([
            { type: 'Paragraph', text: 'Intro [1].', metadata: { presentation: { citations } } },
            { type: 'Table', text: '| A | B |\n| --- | --- |\n| MK3 [1] | x |', metadata: { presentation: { citations, note: { label: 'Note:', text: 'MK4 adapted from [1].' } } } },
        ], { citationStyle: 'ieee', documentFormat: 'ieee' });

        for (const marker of ['MK3', 'MK4']) {
            const paragraph = paragraphContaining(xml, marker);
            const [control] = citationControls(paragraph);
            const textSize = paragraph.match(/<w:sz w:val="(\d+)"\/>/)![1];
            expect(control).toContain(`<w:sz w:val="${textSize}"/>`);
        }
    });

    it('frames citations in IEEE 830 run-in headings', async () => {
        const xml = await exportDocumentXml([
            { type: 'Heading4', text: 'MK5 Requisito según (García, 2023)', metadata: { presentation: { citations: [{ text: '(García, 2023)', sourceIds: ['src-garcia'] }] } } },
        ], { citationStyle: 'apa7', documentFormat: 'ieee830' });

        expect(citationControls(paragraphContaining(xml, 'MK5'))).toHaveLength(1);
    });
});
