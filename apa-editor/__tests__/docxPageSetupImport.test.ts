import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { generateDocxBuffer } from '@/lib/docxGenerator';
import { applyPageSetupToBlocks, applySectionOrientationsToBlocks, readDocxPageSetup } from '@/lib/docxPageSetupImport';
import { POST } from '../src/app/api/parse-document/route';

const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const withLayout = (layout: Record<string, unknown>, extra: Record<string, unknown> = {}) => [
    { type: 'Heading1', text: 'Introducción', metadata: { documentPresentation: { layout, ...extra } } },
    { type: 'Paragraph', text: 'Cuerpo del documento.' },
];

/** The file as another tool would hand it over: Word content only, no embedded editor state. */
async function plainWordFile(blocks: any[]) {
    const zip = await JSZip.loadAsync(await generateDocxBuffer(blocks as any, undefined, { citationStyle: 'apa7' }));
    zip.remove('customXml/item2.xml');
    zip.remove('customXml/itemProps2.xml');
    zip.remove('customXml/_rels/item2.xml.rels');
    const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
    zip.file('word/_rels/document.xml.rels', rels.replace(/<Relationship [^>]*item2\.xml"\/>/, ''));
    return zip.generateAsync({ type: 'nodebuffer' });
}

async function importThroughRoute(buffer: Buffer) {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(buffer)], 'doc.docx', { type: MIME }));
    const response = await POST(new Request('http://localhost/api/parse-document', { method: 'POST', body: form }));
    return response.json();
}

const sectionOf = async (buffer: Buffer) => {
    const xml = await (await JSZip.loadAsync(buffer)).file('word/document.xml')!.async('string');
    return {
        pgSz: xml.match(/<w:pgSz [^>]*\/>/)?.[0],
        pgMar: xml.match(/<w:pgMar [^>]*\/>/)?.[0],
    };
};

describe('importación de la página de un .docx', () => {
    it('lee tamaño, orientación y márgenes que Word guarda', async () => {
        const zip = await JSZip.loadAsync(await plainWordFile(withLayout({ pageSize: 'a4', orientation: 'landscape', margins: { top: '2cm', right: '2cm', bottom: '2cm', left: '2cm' } })));
        const setup = await readDocxPageSetup(zip);
        expect(setup?.layout).toEqual({
            pageSize: 'a4',
            orientation: 'landscape',
            margins: { top: 0.7875, right: 0.7875, bottom: 0.7875, left: 0.7875 },
        });
    });

    it('una página Carta con márgenes de una pulgada no declara nada', async () => {
        const zip = await JSZip.loadAsync(await plainWordFile(withLayout({})));
        expect(await readDocxPageSetup(zip)).toBeUndefined();
    });

    it('guarda un tamaño de papel desconocido como medidas', async () => {
        const zip = await JSZip.loadAsync(await plainWordFile(withLayout({ pageSize: { widthIn: 6, heightIn: 9 } })));
        expect((await readDocxPageSetup(zip))?.layout?.pageSize).toEqual({ widthIn: 6, heightIn: 9 });
    });

    it('lee el pie de página y descarta los números de página y demás campos', async () => {
        const zip = await JSZip.loadAsync(await plainWordFile(withLayout({}, { footer: { text: 'Borrador confidencial' } })));
        expect((await readDocxPageSetup(zip))?.footer).toEqual({ text: 'Borrador confidencial' });

        // Un pie que solo tiene el campo PAGE no aporta texto.
        const pageOnly = await JSZip.loadAsync(await plainWordFile(withLayout({}, { footer: { text: 'x' } })));
        const footerName = Object.keys(pageOnly.files).find(name => /^word\/footer\d*\.xml$/.test(name))!;
        pageOnly.file(footerName, '<w:ftr xmlns:w="w"><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>');
        expect((await readDocxPageSetup(pageOnly))?.footer).toBeUndefined();
    });

    it('entiende las medidas con unidad que escriben otras herramientas', async () => {
        const zip = await JSZip.loadAsync(await plainWordFile(withLayout({})));
        const xml = await zip.file('word/document.xml')!.async('string');
        zip.file('word/document.xml', xml.replace(/<w:pgMar [^>]*\/>/, '<w:pgMar w:top="2.5cm" w:right="25.4mm" w:bottom="72pt" w:left="0.75in" w:header="708" w:footer="708" w:gutter="0"/>'));
        expect((await readDocxPageSetup(zip))?.layout?.margins).toEqual({ top: 0.9843, right: 1, bottom: 1, left: 0.75 });
    });

    it('no pisa una presentación que el primer bloque ya declara', () => {
        const blocks = [{ type: 'Heading1', text: 'T', metadata: { documentPresentation: { layout: { pageSize: 'legal' } } } }];
        expect(applyPageSetupToBlocks(blocks, { layout: { pageSize: 'a4' } })).toBe(blocks);
        expect(applyPageSetupToBlocks([], { layout: { pageSize: 'a4' } })).toEqual([]);
    });
});

describe('ida y vuelta de la página por Word (exportar → importar como Word → exportar)', () => {
    it('A4 apaisado con márgenes y pie sobreviven y se vuelven a exportar idénticos', async () => {
        const original = await plainWordFile(withLayout(
            { pageSize: 'a4', orientation: 'landscape', margins: { top: '2cm', right: '2.5cm', bottom: '2cm', left: '3cm' } },
            { footer: { text: 'Borrador confidencial' } },
        ));

        const imported = await importThroughRoute(original);
        const presentation = imported.blocks[0].metadata.documentPresentation;
        expect(presentation.layout.pageSize).toBe('a4');
        expect(presentation.layout.orientation).toBe('landscape');
        expect(presentation.footer).toEqual({ text: 'Borrador confidencial' });

        const reexported = await generateDocxBuffer(imported.blocks, undefined, { citationStyle: 'apa7' });
        const before = await sectionOf(original);
        const after = await sectionOf(reexported);
        expect(after.pgSz).toBe(before.pgSz);
        // Los márgenes vuelven en el mismo valor (twips), sin deriva por conversión de unidades.
        const numbers = (tag?: string) => (tag?.match(/w:(top|right|bottom|left)="(\d+)"/g) ?? []);
        expect(numbers(after.pgMar)).toEqual(numbers(before.pgMar));

        const footer = Object.keys((await JSZip.loadAsync(reexported)).files).find(name => /^word\/footer\d*\.xml$/.test(name));
        expect(footer).toBeTruthy();
    });

    it('un documento Carta normal no recibe metadata de presentación al importarlo', async () => {
        const imported = await importThroughRoute(await plainWordFile(withLayout({})));
        expect(imported.blocks[0].metadata?.documentPresentation).toBeUndefined();
    });
});

describe('importación de secciones horizontales de un .docx', () => {
    const turned = { presentation: { orientation: 'landscape' } };
    const mixed = [
        { type: 'Heading1', text: 'Requisitos funcionales' },
        { type: 'Paragraph', text: 'Descripción vertical del sistema.' },
        { type: 'Heading2', text: 'Requisitos no funcionales', metadata: turned },
        { type: 'Table', text: '| Identificador | Requisito |\n| --- | --- |\n| RNF-01 | Rendimiento medible |', metadata: turned },
        { type: 'Paragraph', text: 'Conclusión otra vez en vertical.' },
    ];

    it('marca como horizontales solo los bloques de la sección apaisada', async () => {
        const imported = await importThroughRoute(await plainWordFile(mixed));
        const orientations = imported.blocks
            .filter((block: any) => block.type !== 'HeaderImage')
            .map((block: any) => block.metadata?.presentation?.orientation ?? null);
        const landscapeTexts = imported.blocks
            .filter((block: any) => block.metadata?.presentation?.orientation === 'landscape')
            .map((block: any) => block.type);
        expect(landscapeTexts).toEqual(['Heading2', 'Table']);
        expect(orientations[0]).toBeNull();
        expect(orientations.at(-1)).toBeNull();
        // El documento conserva su página vertical: no se declara apaisado entero.
        expect(imported.blocks[0].metadata?.documentPresentation?.layout?.orientation).toBeUndefined();
    });

    it('un documento con una sola orientación no marca bloques', () => {
        const blocks = [{ type: 'Paragraph', text: 'Hola mundo' }];
        expect(applySectionOrientationsToBlocks(blocks, [{ orientation: 'landscape', text: 'holamundo' }])).toBe(blocks);
    });
});
