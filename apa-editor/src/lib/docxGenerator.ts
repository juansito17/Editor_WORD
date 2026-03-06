import { Document, Packer, Paragraph, TextRun, AlignmentType } from 'docx';
import JSZip from 'jszip';
import { create } from 'xmlbuilder2';
import crypto from 'crypto';

export async function generateApaDocxBuffer(text: string, references: any[] = []): Promise<Buffer> {
    const paragraphs = text.split(/\n+/).filter((p: string) => p.trim() !== '');

    const doc = new Document({
        sections: [{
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
            children: paragraphs.map((paragraphText: string) => {
                // Check if this appears to be a reference list item (Hanging indent)
                const isReference = /^[A-Z].*?\(\d{4}[a-z]?\)\./.test(paragraphText);
                const isHeading = paragraphText.toLowerCase() === 'referencias' || paragraphText.toLowerCase() === 'references';

                if (isHeading) {
                    return new Paragraph({
                        children: [
                            new TextRun({
                                text: paragraphText,
                                font: 'Times New Roman',
                                size: 24, // 12pt
                                bold: true,
                            }),
                        ],
                        spacing: { line: 480, lineRule: 'auto' }, // Double spacing
                        alignment: AlignmentType.CENTER,
                    });
                }

                if (isReference) {
                    return new Paragraph({
                        children: [
                            new TextRun({
                                text: paragraphText,
                                font: 'Times New Roman',
                                size: 24, // 12pt
                            }),
                        ],
                        spacing: { line: 480, lineRule: 'auto' }, // Double spacing
                        indent: {
                            hanging: 720, // Hanging indent for APA references (0.5in)
                        },
                    });
                }

                // Normal paragraph with first-line indent
                return new Paragraph({
                    children: [
                        new TextRun({
                            text: paragraphText,
                            font: 'Times New Roman',
                            size: 24, // 12pt
                        }),
                    ],
                    spacing: { line: 480, lineRule: 'auto' }, // Double spacing
                    indent: {
                        firstLine: 720, // APA 7 single indent for new paragraphs (0.5in)
                    },
                });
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
        const tag = `Ref${index + 1}`;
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
    const itemPropsXml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<ds:datastoreItem ds:itemID="{${crypto.randomUUID().toUpperCase()}}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="http://schemas.openxmlformats.org/officeDocument/2006/bibliography"/></ds:schemaRefs></ds:datastoreItem>`;
    zip.file('customXml/itemProps1.xml', itemPropsXml);

    // 4. Update [Content_Types].xml
    const contentTypesFile = zip.file('[Content_Types].xml');
    if (contentTypesFile) {
        let contentTypesXml = await contentTypesFile.async('string');
        if (!contentTypesXml.includes('PartName="/customXml/item1.xml"')) {
            const injection = `<Override PartName="/customXml/item1.xml" ContentType="application/xml"/><Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/>`;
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
            const customXmlRel = `<Relationship Id="rIdCustomXml1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="customXml/item1.xml"/>`;
            rootRelsXml = rootRelsXml.replace('</Relationships>', customXmlRel + '</Relationships>');
            zip.file('_rels/.rels', rootRelsXml);
        }
    }

    return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}
