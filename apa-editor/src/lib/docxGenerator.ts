import { Document, Packer, Paragraph, TextRun, AlignmentType } from 'docx';

export async function generateApaDocxBuffer(text: string): Promise<Buffer> {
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

    return await Packer.toBuffer(doc);
}
