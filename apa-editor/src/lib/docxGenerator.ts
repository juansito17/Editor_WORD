import { Document, Packer, Paragraph, TextRun, AlignmentType, PageBreak, Header, PageNumber } from 'docx';
import JSZip from 'jszip';
import { create } from 'xmlbuilder2';
import crypto from 'crypto';

export async function generateApaDocxBuffer(blocks: any[]): Promise<Buffer> {
    // Extract all references directly from the blocks metadata for XML injection
    const references = blocks
        .filter((b: any) => b.type === 'Reference' && b.metadata)
        .map((b: any) => b.metadata);

    let hasInsertedReferencePageBreak = false;

    const doc = new Document({
        sections: [{
            headers: {
                default: new Header({
                    children: [
                        new Paragraph({
                            alignment: AlignmentType.RIGHT,
                            children: [
                                new TextRun({
                                    children: [PageNumber.CURRENT],
                                    font: 'Times New Roman',
                                    size: 24, // 12pt
                                })
                            ]
                        })
                    ]
                })
            },
            properties: {
                page: {
                    margin: {
                        top: '1in',
                        right: '1in',
                        bottom: '1in',
                        left: '1in',
                    },
                },
            },
            children: blocks.flatMap((block: any) => {
                // --- Special Handling for Title Page ---
                if (block.type === 'TitlePage') {
                    const m = block.metadata || {};
                    return [
                        // APA 7 says Title should be 3-4 lines down from the top.
                        // Each empty paragraph is 1 line.
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto' } }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto' } }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto' } }),

                        new Paragraph({
                            children: [new TextRun({ text: m.title || "Sin Título", font: 'Times New Roman', size: 24, bold: true })],
                            spacing: { line: 480, lineRule: 'auto' },
                            alignment: AlignmentType.CENTER
                        }),
                        new Paragraph({ children: [], spacing: { line: 480, lineRule: 'auto' } }), // extra blank line under title

                        new Paragraph({
                            children: [new TextRun({ text: m.author || "Autor Desconocido", font: 'Times New Roman', size: 24 })],
                            spacing: { line: 480, lineRule: 'auto' },
                            alignment: AlignmentType.CENTER
                        }),
                        new Paragraph({
                            children: [new TextRun({ text: m.affiliation || "", font: 'Times New Roman', size: 24 })],
                            spacing: { line: 480, lineRule: 'auto' },
                            alignment: AlignmentType.CENTER
                        }),
                        new Paragraph({
                            children: [new TextRun({ text: m.course || "", font: 'Times New Roman', size: 24 })],
                            spacing: { line: 480, lineRule: 'auto' },
                            alignment: AlignmentType.CENTER
                        }),
                        new Paragraph({
                            children: [new TextRun({ text: m.instructor || "", font: 'Times New Roman', size: 24 })],
                            spacing: { line: 480, lineRule: 'auto' },
                            alignment: AlignmentType.CENTER
                        }),
                        new Paragraph({
                            children: [new TextRun({ text: m.date || "", font: 'Times New Roman', size: 24 }), new PageBreak()],
                            spacing: { line: 480, lineRule: 'auto' },
                            alignment: AlignmentType.CENTER
                        })
                    ];
                }

                const rawText = block.text || '';

                // Para referencias: insertar zero-width spaces en URLs largas para que
                // Word pueda hacer line-break y no se salgan del margen de la página.
                const text = block.type === 'Reference'
                    ? rawText.replace(/(https?:\/\/[^\s]+)/g, (url: string) =>
                          url.replace(/([/\-_?&=#.])/g, '\u200B$1'))
                    : rawText;

                // Base text format
                const textRun = new TextRun({
                    text: text,
                    font: 'Times New Roman',
                    size: 24, // 12pt
                    bold: ['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'].includes(block.type),
                    italics: ['Heading3', 'Heading5'].includes(block.type),
                });

                const paragraphOptions: any = {
                    children: [textRun],
                    spacing: { line: 480, lineRule: 'auto' }, // APA double spacing everywhere
                };

                // Alignment and Indent properties based on block type
                switch (block.type) {
                    case 'Title':
                    case 'Heading1':
                        paragraphOptions.alignment = AlignmentType.CENTER;
                        // No indent
                        break;
                    case 'Heading2':
                    case 'Heading3':
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        // No indent
                        break;
                    case 'Heading4':
                    case 'Heading5': {
                        paragraphOptions.alignment = AlignmentType.LEFT;
                        paragraphOptions.indent = { firstLine: 720 };
                        // APA 7: inline — la parte del título va bold (+ italic en H5), el resto normal
                        const dotIdx = text.indexOf('. ');
                        if (dotIdx > -1) {
                            paragraphOptions.children = [
                                new TextRun({
                                    text: text.slice(0, dotIdx + 1),
                                    font: 'Times New Roman',
                                    size: 24,
                                    bold: true,
                                    italics: block.type === 'Heading5',
                                }),
                                new TextRun({
                                    text: text.slice(dotIdx + 1),
                                    font: 'Times New Roman',
                                    size: 24,
                                }),
                            ];
                        }
                        break;
                    }
                    case 'BlockQuote': // 40+ words citation — APA 7: left 0.5in, NO first-line indent, NO right indent
                        paragraphOptions.indent = { left: 720 };
                        break;
                    case 'Abstract':
                        // APA 7: sin sangría, se precede con un párrafo de título centrado+bold
                        paragraphOptions.indent = {}; // sin sangría primera línea
                        return [
                            new Paragraph({
                                children: [new TextRun({ text: 'Abstract', font: 'Times New Roman', size: 24, bold: true })],
                                alignment: AlignmentType.CENTER,
                                spacing: { line: 480, lineRule: 'auto' },
                            }),
                            new Paragraph(paragraphOptions),
                        ];
                        break;
                    case 'Reference':
                        paragraphOptions.indent = { hanging: 720 }; // 0.5 in hanging indent
                        break;
                    case 'ListItem':
                        paragraphOptions.indent = { left: 720 }; // 0.5in left indent for list items
                        // Prepend bullet character
                        paragraphOptions.children = [
                            new TextRun({ text: '\u2022\t', font: 'Times New Roman', size: 24 }),
                            textRun
                        ];
                        break;
                    case 'Paragraph':
                    default:
                        paragraphOptions.indent = { firstLine: 720 }; // 0.5 in first-line indent
                        break;
                }

                if (block.type === 'Reference' && !hasInsertedReferencePageBreak) {
                    hasInsertedReferencePageBreak = true;
                    return [
                        new Paragraph({ children: [new PageBreak()] }),
                        new Paragraph({
                            children: [new TextRun({ text: "Referencias", font: "Times New Roman", size: 24, bold: true })],
                            alignment: AlignmentType.CENTER,
                            spacing: { line: 480, lineRule: 'auto' }
                        }),
                        new Paragraph(paragraphOptions)
                    ];
                }

                return [new Paragraph(paragraphOptions)];
            }),
        }],
    });

    const rawBuffer = await Packer.toBuffer(doc);

    if (!references || references.length === 0) {
        return rawBuffer;
    }

    // Inject Bibliography XML using JSZip
    const zip = await JSZip.loadAsync(rawBuffer);

    // 1. Create the Bibliography XML
    const root = create({ version: '1.0', encoding: 'UTF-8' })
        .ele('b:Sources', {
            'SelectedStyle': '\\APA.XSL',
            'StyleName': 'APA',
            'xmlns:b': 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
            'xmlns': 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography'
        });

    references.forEach((ref, index) => {
        const tag = `Ref${index + 1} `;
        const source = root.ele('b:Source');
        source.ele('b:Tag').txt(tag).up()
            .ele('b:SourceType').txt(ref.type || 'Book').up();

        if (ref.author) {
            source.ele('b:Author')
                .ele('b:Author')
                .ele('b:NameList')
                .ele('b:Person')
                .ele('b:Last').txt(ref.author).up()
                .up()
                .up()
                .up()
                .up();
        }

        if (ref.title) source.ele('b:Title').txt(ref.title).up();
        if (ref.year) source.ele('b:Year').txt(ref.year).up();
        if (ref.publisher) source.ele('b:Publisher').txt(ref.publisher).up();
        if (ref.city) source.ele('b:City').txt(ref.city).up();
    });

    const sourcesXml = root.end({ prettyPrint: false });

    // 2. Add customXml/item1.xml
    zip.file('customXml/item1.xml', sourcesXml);

    // 3. Add customXml/itemProps1.xml
    const itemPropsXml = `<? xml version = "1.0" encoding = "UTF-8" standalone = "no" ?>
    <ds: datastoreItem ds: itemID = "{${crypto.randomUUID().toUpperCase()}}" xmlns: ds = "http://schemas.openxmlformats.org/officeDocument/2006/customXml" > <ds: schemaRefs > <ds:schemaRef ds: uri = "http://schemas.openxmlformats.org/officeDocument/2006/bibliography" /> </ds:schemaRefs></ds: datastoreItem > `;
    zip.file('customXml/itemProps1.xml', itemPropsXml);

    // 4. Update [Content_Types].xml
    const contentTypesFile = zip.file('[Content_Types].xml');
    if (contentTypesFile) {
        let contentTypesXml = await contentTypesFile.async('string');
        if (!contentTypesXml.includes('PartName="/customXml/item1.xml"')) {
            const injection = `< Override PartName = "/customXml/item1.xml" ContentType = "application/xml" /> <Override PartName="/customXml/itemProps1.xml" ContentType = "application/vnd.openxmlformats-officedocument.customXmlProperties+xml" /> `;
            contentTypesXml = contentTypesXml.replace('</Types>', injection + '</Types>');
            zip.file('[Content_Types].xml', contentTypesXml);
        }
    }

    // 5. Link customXml to document using _rels (if not done, Word might ignore it)
    // Usually Word uses the relationships for the root directory (/_rels/.rels)
    const rootRelsFile = zip.file('_rels/.rels');
    if (rootRelsFile) {
        let rootRelsXml = await rootRelsFile.async('string');
        if (!rootRelsXml.includes('customXml/item1.xml')) {
            const customXmlRel = `< Relationship Id = "rIdCustomXml1" Type = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target = "customXml/item1.xml" /> `;
            rootRelsXml = rootRelsXml.replace('</Relationships>', customXmlRel + '</Relationships>');
            zip.file('_rels/.rels', rootRelsXml);
        }
    }

    return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}
