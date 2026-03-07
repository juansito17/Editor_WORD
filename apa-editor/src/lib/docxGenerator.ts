import { Document, Packer, Paragraph, TextRun, AlignmentType, PageBreak, Header, PageNumber, SimpleField } from 'docx';
import JSZip from 'jszip';
import { create } from 'xmlbuilder2';
import crypto from 'crypto';

/** Extrae autor, año, título y editorial de un texto de referencia en formato APA 7. */
function parseReferenceText(text: string): { author: string; year: string; title: string; publisher: string; url: string } {
    const clean = text.replace(/\*([^*]+)\*/g, '$1').trim(); // quitar markdown *cursiva*

    // Extraer URL primero (puede estar en cualquier posición al final)
    const urlMatch = clean.match(/(https?:\/\/\S+)/);
    const url = urlMatch ? urlMatch[1].replace(/\.?$/, '') : '';
    const withoutUrl = clean.replace(/\s*https?:\/\/\S+/g, '').trim();

    // Patrón: "Autor, A. B. (Año). Título. Editorial."
    const m = withoutUrl.match(/^(.+?)\((\d{4}[a-z]?|n\.d\.)\)\.\s*(.+?)\s*\.\s*([^\.]+)\.?\s*$/);
    if (m) {
        return {
            author: m[1].trim().replace(/,\s*$/, ''),
            year: m[2].trim(),
            title: m[3].trim().replace(/\.$/, ''),
            publisher: m[4].trim().replace(/\.$/, ''),
            url,
        };
    }

    // Fallback: al menos extraer autor y año
    const m2 = withoutUrl.match(/^(.+?)\((\d{4}[a-z]?|n\.d\.)\)\.\s*(.+)/);
    if (m2) {
        return {
            author: m2[1].trim().replace(/,\s*$/, ''),
            year: m2[2].trim(),
            title: m2[3].trim().replace(/\.$/, ''),
            publisher: '',
            url,
        };
    }

    return { author: '', year: '', title: clean.slice(0, 200), publisher: '', url };
}

/**
 * Convierte el texto de un bloque en un array de TextRun / SimpleField.
 * Detecta citas APA en paréntesis — ej. (García, 2023) — y las convierte en
 * campos CITATION de Word que el gestor de fuentes puede reconocer.
 */
function parseCitationRuns(
    text: string,
    tagMap: Map<string, string>,  // "García_2023" → "Ref1"
    runProps: { font: string; size: number; bold?: boolean; italics?: boolean }
): (TextRun | SimpleField)[] {
    interface CiteMatch { start: number; end: number; fullText: string; instr: string; }

    // Construye la instrucción CITATION para uno o varios autores separados por ";"
    function buildInstr(inner: string): string | null {
        const parts = inner.split(';').map(s => s.trim());
        const tags: string[] = [];
        for (const part of parts) {
            const yearM = part.match(/(\d{4}[a-z]?|n\.d\.)/);
            const year = yearM?.[1] ?? '';
            const firstName = part.split(/[,&]/)[0].trim();
            const tag = tagMap.get(`${firstName}_${year}`) ?? tagMap.get(firstName);
            if (tag && !tags.includes(tag)) tags.push(tag);
        }
        if (tags.length === 0) return null;
        // CITATION Ref1 \l 9226 \m Ref2 \m Ref3 …
        return ` CITATION ${tags[0]} \\l 9226 ${tags.slice(1).map(t => `\\m ${t} `).join('')}`.trimEnd() + ' ';
    }

    const allMatches: CiteMatch[] = [];

    // Patrón 1 — Cita parentética: (García, 2023) / (García & López, 2023) / (García, 2023; López, 2021)
    const PAREN_RE = /\(([A-ZÁ-ÚÑa-zá-úñ][^\d()]{1,80},\s*(?:n\.d\.|\d{4}[a-z]?)(?:[,;][^)]+)?)\)/g;
    let m: RegExpExecArray | null;
    while ((m = PAREN_RE.exec(text)) !== null) {
        const instr = buildInstr(m[1]);
        if (instr) allMatches.push({ start: m.index, end: m.index + m[0].length, fullText: m[0], instr });
    }

    // Patrón 2 — Cita narrativa: García (2023) / García et al. (2023) / García & López (2023)
    // Excluye palabras comunes que no son apellidos: Table, Figure, etc.
    const EXCL = /^(?:Table|Figure|Fig|Section|Chapter|Appendix|Eq|Equation|Note|Box)\b/i;
    const NARR_RE = /([A-ZÁ-ÚÑ][a-zá-úñ]+(?:\s+et\s+al\.)?(?:\s*&\s*[A-ZÁ-ÚÑ][a-zá-úñ]+)?)\s+(\(\d{4}[a-z]?(?:,\s*p{1,2}\.\s*\d[\d\u2013-]*)?\))/g;
    while ((m = NARR_RE.exec(text)) !== null) {
        if (EXCL.test(m[1])) continue;
        if (allMatches.some(mx => m!.index < mx.end && m!.index + m![0].length > mx.start)) continue;
        const year = m[2].match(/\d{4}[a-z]?/)?.[0] ?? '';
        const firstName = m[1].replace(/\s+et\s+al\./i, '').split(/\s*&\s*/)[0].trim();
        const tag = tagMap.get(`${firstName}_${year}`) ?? tagMap.get(firstName);
        if (tag) {
            allMatches.push({ start: m.index, end: m.index + m[0].length, fullText: m[0], instr: ` CITATION ${tag} \\l 9226 ` });
        }
    }

    allMatches.sort((a, b) => a.start - b.start);

    const runs: (TextRun | SimpleField)[] = [];
    let last = 0;
    for (const cm of allMatches) {
        if (cm.start < last) continue; // solapamiento, saltar
        if (cm.start > last) runs.push(new TextRun({ text: text.slice(last, cm.start), ...runProps }));
        runs.push(new SimpleField(cm.instr, cm.fullText));
        last = cm.end;
    }
    if (last < text.length) runs.push(new TextRun({ text: text.slice(last), ...runProps }));

    return runs.length > 0 ? runs : [new TextRun({ text, ...runProps })];
}

export async function generateApaDocxBuffer(blocks: any[]): Promise<Buffer> {
    // Extract references: prefer metadata; fall back to parsing the text string
    const referenceBlocks = blocks.filter((b: any) => b.type === 'Reference');
    console.log(`[docxGenerator] Total blocks: ${blocks.length}, Reference blocks: ${referenceBlocks.length}`);
    if (referenceBlocks.length > 0) {
        console.log('[docxGenerator] First ref block:', JSON.stringify(referenceBlocks[0]).slice(0, 200));
    }

    const references = referenceBlocks
        .filter((b: any) => b.metadata || b.text)
        .map((b: any) => b.metadata ?? parseReferenceText(b.text ?? ''));

    console.log(`[docxGenerator] References for XML injection: ${references.length}`);
    if (references.length > 0) {
        console.log('[docxGenerator] First parsed ref:', JSON.stringify(references[0]).slice(0, 200));
    }

    // Build citation tag map: "LastName_Year" → "Ref1", also "LastName" → "Ref1" as fallback
    const tagMap = new Map<string, string>();
    references.forEach((ref, i) => {
        const tag = `Ref${i + 1}`;
        if (ref.author) {
            const lastName = String(ref.author).split(',')[0].trim();
            const year = String(ref.year ?? '');
            if (lastName) {
                tagMap.set(`${lastName}_${year}`, tag);
                tagMap.set(lastName, tag); // fallback without year
            }
        }
    });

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
                const isBold = ['Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5'].includes(block.type);
                const isItalic = ['Heading3', 'Heading5'].includes(block.type);
                const baseRunProps = { font: 'Times New Roman' as const, size: 24, bold: isBold, italics: isItalic };

                // Para tipos con citas en el cuerpo, usar parseCitationRuns para detectar (Autor, Año)
                const hasCitations = ['Paragraph', 'Abstract', 'BlockQuote', 'ListItem'].includes(block.type);
                const textRun = new TextRun({ text, ...baseRunProps });

                const paragraphOptions: any = {
                    children: hasCitations
                        ? parseCitationRuns(text, tagMap, baseRunProps)
                        : [textRun],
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
                            ...parseCitationRuns(text, tagMap, baseRunProps)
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

    // 1. Build b:Sources XML (bibliography)
    const root = create({ version: '1.0', encoding: 'UTF-8', standalone: true })
        .ele('b:Sources', {
            'xmlns:b': 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
            'xmlns': 'http://schemas.openxmlformats.org/officeDocument/2006/bibliography',
            'SelectedStyle': '/APASeventhEdition.XSL',
            'StyleName': 'APA Seventh Edition',
        });

    references.forEach((ref, index) => {
        const tag = `Ref${index + 1}`;
        const source = root.ele('b:Source');
        source.ele('b:Tag').txt(tag).up()
            .ele('b:SourceType').txt(ref.type || 'Book').up();

        if (ref.author) {
            // Parse "Apellido, A. B." into Last / First parts
            const authorStr = String(ref.author);
            const commaIdx = authorStr.indexOf(',');
            const last = commaIdx >= 0 ? authorStr.slice(0, commaIdx).trim() : authorStr.trim();
            const first = commaIdx >= 0 ? authorStr.slice(commaIdx + 1).trim() : '';
            const person = source.ele('b:Author').ele('b:Author').ele('b:NameList').ele('b:Person');
            person.ele('b:Last').txt(last).up();
            if (first) person.ele('b:First').txt(first).up();
            person.up().up().up().up();
        }

        if (ref.title) source.ele('b:Title').txt(String(ref.title)).up();
        if (ref.year) source.ele('b:Year').txt(String(ref.year)).up();
        if (ref.publisher) source.ele('b:Publisher').txt(String(ref.publisher)).up();
        if (ref.city) source.ele('b:City').txt(String(ref.city)).up();
        if (ref.url) source.ele('b:URL').txt(String(ref.url)).up();
    });

    const sourcesXml = root.end({ prettyPrint: true });

    // 2. customXml/item1.xml
    zip.file('customXml/item1.xml', sourcesXml);

    // 3. customXml/itemProps1.xml  (GUID links item to bibliography schema)
    const guid = crypto.randomUUID().toUpperCase();
    const itemPropsXml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{${guid}}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="http://schemas.openxmlformats.org/officeDocument/2006/bibliography"/></ds:schemaRefs></ds:datastoreItem>`;
    zip.file('customXml/itemProps1.xml', itemPropsXml);

    // 4. customXml/_rels/item1.xml.rels  (required: links item1.xml → itemProps1.xml)
    const itemRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>`;
    zip.file('customXml/_rels/item1.xml.rels', itemRelsXml);

    // 5. [Content_Types].xml — add Override ONLY for itemProps1 (item1.xml is covered by Default xml)
    const contentTypesFile = zip.file('[Content_Types].xml');
    if (contentTypesFile) {
        let ct = await contentTypesFile.async('string');
        if (!ct.includes('customXml/itemProps1.xml')) {
            ct = ct.replace('</Types>', `<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>`);
            zip.file('[Content_Types].xml', ct);
        }
    }

    // 6. word/_rels/document.xml.rels — customXml relationship goes here (NOT in _rels/.rels)
    //    Target is ../customXml/item1.xml (relative from word/ folder)
    const docRelsFile = zip.file('word/_rels/document.xml.rels');
    if (docRelsFile) {
        let rels = await docRelsFile.async('string');
        if (!rels.includes('customXml/item1.xml')) {
            const rel = `<Relationship Id="rIdBib1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/>`;
            rels = rels.replace('</Relationships>', rel + '</Relationships>');
            zip.file('word/_rels/document.xml.rels', rels);
        }
    }

    // 7. Convert w:fldSimple CITATION fields → w:sdt with <w:citation/> + complex fldChar fields.
    //    Word only shows "Editar cita / Editar fuente" when the field is inside an SDT with <w:citation/>.
    const docXmlFile = zip.file('word/document.xml');
    if (docXmlFile) {
        let docXml = await docXmlFile.async('string');
        const FLD_RE = /<w:fldSimple w:instr="([^"]+)">([\s\S]*?)<\/w:fldSimple>/g;
        docXml = docXml.replace(FLD_RE, (_match, instr, innerRuns) => {
            const tMatch = innerRuns.match(/<w:t[^>]*>([^<]*)<\/w:t>/);
            const cachedText = tMatch ? tMatch[1] : '';
            const rPrMatch = innerRuns.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/);
            const rPr = rPrMatch ? `<w:rPr>${rPrMatch[1]}</w:rPr>` : '';
            // Wrap in w:sdt with <w:citation/> — required for Word's citation context menu
            return [
                `<w:sdt>`,
                `<w:sdtPr><w:citation/></w:sdtPr>`,
                `<w:sdtEndPr/>`,
                `<w:sdtContent>`,
                `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r>`,
                `<w:r>${rPr}<w:instrText xml:space="preserve">${instr}</w:instrText></w:r>`,
                `<w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r>`,
                `<w:r>${rPr}<w:t xml:space="preserve">${cachedText}</w:t></w:r>`,
                `<w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`,
                `</w:sdtContent>`,
                `</w:sdt>`,
            ].join('');
        });
        zip.file('word/document.xml', docXml);
    }

    return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}
