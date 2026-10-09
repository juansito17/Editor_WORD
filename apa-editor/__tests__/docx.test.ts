import { describe, it, expect } from 'vitest';
import { generateApaDocxBuffer, generateDocxBuffer, parseReferenceText } from '../src/lib/docxGenerator';
import JSZip from 'jszip';
import { readEmbeddedEditorState } from '../src/lib/docxEmbeddedState';

describe('docxGenerator', () => {
    it('should successfully generate a docx buffer from blocks', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Introduction' },
            { type: 'Paragraph', text: 'This is a test paragraph.' }
        ];
        const buffer = await generateApaDocxBuffer(blocks);
        expect(buffer).toBeDefined();
        expect(buffer).toBeInstanceOf(Buffer);

        // A valid docx file starts with the local file header signature for a ZIP archive (PK\x03\x04)
        expect(buffer.toString('hex', 0, 4)).toBe('504b0304');
    });

    it('should handle completely empty blocks gracefully', async () => {
        const buffer = await generateApaDocxBuffer([]);
        expect(buffer).toBeDefined();
        expect(buffer).toBeInstanceOf(Buffer);
    });

    it('exports figure and table lists using Word TC fields', async () => {
        const sampleBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const blocks = [
            {
                type: 'TableOfFigures',
                text: 'Tabla de ilustraciones',
                metadata: {
                    documentPresentation: { labels: { table: 'Tabla', figure: 'Figura' }, numbering: { table: 'auto', figure: 'auto' } },
                },
            },
            { type: 'TableOfTables', text: 'Lista de cuadros' },
            { type: 'Heading1', text: 'Resultados' },
            {
                type: 'Figure',
                text: '',
                metadata: { src: sampleBase64, presentation: { caption: { title: 'Punto rojo', tocEntry: 'Figura 1. Punto rojo' } } },
            },
            {
                type: 'Table',
                text: '| Variable | Valor |\n| --- | --- |\n| Alfa | 1 |',
                metadata: { presentation: { caption: { title: 'Datos de prueba', tocEntry: 'Tabla 1. Datos de prueba' } } },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('TOC \\f F \\h \\z');
        expect(documentXml).toContain('TOC \\f T \\h \\z');
        expect(documentXml).toContain('TC "Figura 1. Punto rojo" \\f F');
        expect(documentXml).toContain('TC "Tabla 1. Datos de prueba" \\f T');
    });

    it('should process TC fields and convert them to complex fields even if there are no references, TOC, TOF, or equations (only tables)', async () => {
        const blocks = [
            {
                type: 'Table',
                text: '| Variable | Valor |\n| --- | --- |\n| Alfa | 1 |',
                metadata: { presentation: { caption: { tocEntry: 'Tabla 1. Datos de prueba' } } },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        // Check that the TC field is outputted as a complex field, not a simple field
        expect(documentXml).toContain('TC "Tabla 1. Datos de prueba" \\f T');
        expect(documentXml).not.toContain('<w:fldSimple w:instr="TC');
    });

    it('should handle references section correctly', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Referencias' },
            {
                type: 'Reference',
                text: 'Smith, J. (2020). Book title. Publisher.',
                metadata: { type: 'Book', author: 'Smith, J.', year: '2020', title: 'Book title', publisher: 'Publisher' }
            }
        ];
        const buffer = await generateApaDocxBuffer(blocks);
        expect(buffer).toBeDefined();
        expect(buffer).toBeInstanceOf(Buffer);
    });

    it('should serialize references with explicit left and hanging indent in document xml', async () => {
        const blocks = [
            {
                type: 'Reference',
                text: 'Smith, J. (2020). Book title. Publisher.',
                metadata: { type: 'Book', author: 'Smith, J.', year: '2020', title: 'Book title', publisher: 'Publisher' }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toMatch(/<w:ind[^>]*w:left="720"[^>]*w:hanging="720"|<w:ind[^>]*w:hanging="720"[^>]*w:left="720"/);
    });

    it('preserves the model-selected reference order under a single heading', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Referencias' },
            {
                type: 'Reference',
                text: 'Zimmer, Z. (2021). Zulu Book. Alpha Press.',
                metadata: { type: 'Book', author: 'Zimmer, Z.', year: '2021', title: 'Zulu Book', publisher: 'Alpha Press' },
            },
            {
                type: 'Reference',
                text: 'Adams, A. (2020). Alpha Book. Beta Press.',
                metadata: { type: 'Book', author: 'Adams, A.', year: '2020', title: 'Alpha Book', publisher: 'Beta Press' },
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect((documentXml.match(/Referencias/g) ?? [])).toHaveLength(1);
        expect(documentXml.indexOf('Zimmer, Z. (2021).')).toBeLessThan(documentXml.indexOf('Adams, A. (2020).'));
    });

    it('should avoid duplicating the references heading when an empty paragraph exists before the first reference', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Resultados' },
            { type: 'Paragraph', text: 'Texto previo a la bibliografía.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Paragraph', text: '' },
            {
                type: 'Reference',
                text: 'Smith, J. (2020). Book title. Publisher.',
                metadata: { type: 'Book', author: 'Smith, J.', year: '2020', title: 'Book title', publisher: 'Publisher' },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect((documentXml.match(/Referencias/g) ?? [])).toHaveLength(1);
    });

    it('should preserve unrelated headings named Referencias outside the final bibliography section', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Paragraph', text: 'Esta sección no corresponde a la bibliografía final.' },
            { type: 'Heading1', text: 'Resultados' },
            { type: 'Paragraph', text: 'Texto del cuerpo del documento.' },
            { type: 'Heading1', text: 'Referencias' },
            {
                type: 'Reference',
                metadata: { type: 'Book', author: 'Smith, J.', year: '2020', title: 'Book title', publisher: 'Publisher' },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect((documentXml.match(/Referencias/g) ?? [])).toHaveLength(2);
        expect(documentXml).toContain('Esta sección no corresponde a la bibliografía final.');
    });

    it('preserves content after a model-selected references section', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Marco teórico' },
            { type: 'Paragraph', text: 'Contenido inicial.' },
            { type: 'Heading1', text: 'Referencias' },
            {
                type: 'Reference',
                text: 'Smith, J. (2020). Book title. Publisher.',
                metadata: { type: 'Book', author: 'Smith, J.', year: '2020', title: 'Book title', publisher: 'Publisher' },
            },
            { type: 'Heading1', text: 'Metodología' },
            { type: 'Paragraph', text: 'Contenido que no debe quedar después de las referencias.' },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        const methodologyIndex = documentXml.indexOf('Metodología');
        const referencesHeadingIndex = documentXml.indexOf('Referencias');
        const referenceEntryIndex = documentXml.indexOf('Smith, J. (2020).');

        expect(methodologyIndex).toBeGreaterThan(-1);
        expect(referencesHeadingIndex).toBeLessThan(methodologyIndex);
        expect(referenceEntryIndex).toBeGreaterThan(referencesHeadingIndex);
        expect(referenceEntryIndex).toBeLessThan(methodologyIndex);
    });

    it('should inject journal metadata fields into bibliography xml', async () => {
        const blocks = [
            {
                type: 'Reference',
                metadata: {
                    type: 'JournalArticle',
                    author: 'Smith, J.',
                    year: '2020',
                    title: 'Article title',
                    journal: 'Journal of Testing',
                    volume: '12',
                    issue: '3',
                    pages: '45-67',
                    url: 'https://doi.org/10.1000/test',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const bibliographyXml = await zip.file('customXml/item1.xml')!.async('string');

        expect(bibliographyXml).toContain('<b:SourceType>JournalArticle</b:SourceType>');
        expect(bibliographyXml).toContain('<b:JournalName>Journal of Testing</b:JournalName>');
        expect(bibliographyXml).toContain('<b:Volume>12</b:Volume>');
        expect(bibliographyXml).toContain('<b:Issue>3</b:Issue>');
        expect(bibliographyXml).toContain('<b:Pages>45-67</b:Pages>');
    });

    it('exports IEEE references exactly as the model numbered them without APA bibliography fields', async () => {
        const blocks = [
            { type: 'Paragraph', text: 'Evidence appears in prior work [1].' },
            {
                type: 'Reference',
                text: '[1] A. Smith, "Paper title," Journal, 2020.',
                metadata: { type: 'JournalArticle', author: 'Smith, A.', year: '2020', title: 'Paper title', journal: 'Journal' },
            },
        ];

        const buffer = await generateDocxBuffer(blocks, undefined, { citationStyle: 'ieee' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('[1] A. Smith');
        expect(documentXml).not.toContain('>References<');
        expect(documentXml).not.toContain('APASeventhEdition.xsl');
    });

    it('exports an IEEE reference literal from presentation JSON without reconstructing its language', async () => {
        const buffer = await generateDocxBuffer([
            { type: 'Paragraph', text: '先行研究を参照する [4]。' },
            {
                type: 'Reference',
                text: '',
                metadata: {
                    presentation: { reference: { text: '[4] 田中 太郎『多言語の参考文献』第12巻第3号、10–20頁、2024年。' } },
                },
            },
        ], undefined, { citationStyle: 'ieee' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('[4] 田中 太郎『多言語の参考文献』第12巻第3号、10–20頁、2024年。');
        expect(documentXml).not.toContain('Available:');
        expect(documentXml).not.toContain('Referencia sin datos.');
    });

    it('exports an APA reference literal from metadata JSON without rebuilding its connectors', async () => {
        const literalReference = '山田 太郎と佐藤 花子（2026年）。『モデルが選んだ参考文献』。学術出版社。';
        const buffer = await generateApaDocxBuffer([
            {
                type: 'Reference',
                text: '',
                metadata: {
                    type: 'Book',
                    author: '山田 太郎、佐藤 花子',
                    year: '2026',
                    title: 'モデルが選んだ参考文献',
                    formattedText: literalReference,
                },
            },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain(literalReference);
        expect(documentXml).not.toContain('&amp;');
    });

    it('preserves the selected IEEE reference order and labels', async () => {
        const blocks = [
            { type: 'Paragraph', text: 'Second source is cited first [2], then the first source [1].' },
            {
                type: 'Reference',
                text: '[1] A. Alpha, "Alphabetic first," Journal, 2020.',
                metadata: { title: 'Alphabetic first' },
            },
            {
                type: 'Reference',
                text: '[2] Z. Zulu, "Cited first," Conference, 2021.',
                metadata: { title: 'Cited first' },
            },
            {
                type: 'Reference',
                text: 'M. Middle, "Uncited," Report, 2022.',
                metadata: { title: 'Uncited' },
            },
        ];

        const buffer = await generateDocxBuffer(blocks, undefined, { citationStyle: 'ieee' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const contentTypesXml = await zip.file('[Content_Types].xml')!.async('string');

        expect(documentXml.indexOf('[1] A. Alpha')).toBeLessThan(documentXml.indexOf('[2] Z. Zulu'));
        expect(documentXml.indexOf('[2] Z. Zulu')).toBeLessThan(documentXml.indexOf('M. Middle'));
        expect(documentXml).toContain('Second source is cited first [2], then the first source [1].');
        expect(documentXml).not.toContain('Bibliography');
        expect(contentTypesXml).not.toContain('bibliography');
        expect(await zip.file('customXml/item1.xml')?.async('string')).toBeUndefined();
    });

    it('should render IEEE body formatting without APA paragraph rules', async () => {
        const sampleBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const blocks = [
            {
                type: 'TitlePage',
                metadata: {
                    title: 'IEEE Paper Title',
                    author: 'A. Author',
                    affiliation: 'IEEE University',
                    documentPresentation: {
                        labels: { abstract: 'Abstract-', keywords: 'Index Terms-' },
                        word: { columns: 2 },
                    },
                },
            },
            { type: 'Abstract', text: 'This paper summarizes the contribution [1].', metadata: { keywords: ['formatting', 'IEEE'] } },
            { type: 'Heading1', text: 'Introduction' },
            { type: 'Paragraph', text: 'Body text keeps numeric citations as plain IEEE citations [1].' },
            { type: 'Table', text: '| Metric | Value |\n| --- | --- |\n| Accuracy | 95 |', metadata: { presentation: { caption: { text: 'TABLE I', title: 'RESULTS' } } } },
            { type: 'Figure', text: '', metadata: { src: sampleBase64, presentation: { caption: { text: 'Fig. 1. Architecture' } } } },
            { type: 'Reference', text: '[1] A. Author, "Paper title," Journal, 2024.' },
        ];

        const buffer = await generateDocxBuffer(blocks, undefined, { citationStyle: 'ieee' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('Abstract-');
        expect(documentXml).toContain('Index Terms-');
        expect(documentXml).toContain('TABLE I');
        expect(documentXml).toContain('RESULTS');
        expect(documentXml).toContain('Fig. 1. Architecture');
        expect(documentXml).toContain('Body text keeps numeric citations as plain IEEE citations [1].');
        expect(documentXml).not.toContain('CITATION Ref');
        expect(documentXml).toContain('<w:sz w:val="20"/>');
        expect(documentXml).toContain('<w:spacing w:after="0" w:before="0" w:line="240"');
        expect(documentXml).toContain('<w:jc w:val="both"/>');
        expect(documentXml).toContain('<w:type w:val="continuous"/>');
        expect(documentXml).toContain('<w:cols w:num="1"/>');
        expect(documentXml).toContain('<w:cols w:num="2" w:space="360"/>');
        expect(documentXml.indexOf('<w:cols w:num="1"/>')).toBeLessThan(documentXml.lastIndexOf('<w:cols w:num="2" w:space="360"/>'));
        expect(documentXml).not.toContain('<w:cols w:num="2" w:space="360"/><w:type w:val="continuous"/>');
        expect(documentXml).toMatch(/TABLE I[\s\S]{0,500}<w:sz w:val="16"/);
        expect(documentXml).toMatch(/<w:sz w:val="16"[\s\S]{0,500}Metric/);
        expect(documentXml).toMatch(/<w:tblBorders>[\s\S]*<w:top w:val="none"[\s\S]*<w:insideH w:val="none"[\s\S]*<w:insideV w:val="none"/);
        expect(documentXml).not.toMatch(/Body text keeps numeric citations[\s\S]{0,900}<w:ind[^>]*w:firstLine="720"/);
    });

    it('does not invent a two-column IEEE layout when the model omits it', async () => {
        const buffer = await generateDocxBuffer([
            { type: 'Heading1', text: 'Introduction' },
            { type: 'Paragraph', text: 'The model selected a single-column document.' },
            { type: 'Reference', text: '[1] A. Author, "Paper," 2024.' },
        ], undefined, { citationStyle: 'ieee' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('<w:cols w:num="2"');
    });

    it('renders a professional APA title page without student-only fields and with its author note', async () => {
        const buffer = await generateDocxBuffer([
            {
                type: 'TitlePage',
                metadata: {
                    title: 'Professional Paper Title',
                    author: 'Alex Author',
                    affiliation: 'Example University',
                    course: 'Student-only course',
                    instructor: 'Student-only instructor',
                    date: 'Student-only date',
                    runningHead: 'PROFESSIONAL PAPER',
                    authorNote: 'The author has no conflicts of interest to disclose.',
                    presentation: { labels: { authorNote: 'Author Note' } },
                },
            },
            { type: 'Paragraph', text: 'Body begins here.' },
        ], undefined, { citationStyle: 'apa7', apaPaperType: 'professional' });

        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const headerXml = await zip.file('word/header1.xml')!.async('string');

        expect(headerXml).toContain('PROFESSIONAL PAPER');
        expect(documentXml).toContain('Professional Paper Title');
        expect(documentXml).toContain('Author Note');
        expect(documentXml).toContain('The author has no conflicts of interest to disclose.');
        expect(documentXml).not.toContain('Student-only course');
        expect(documentXml).not.toContain('Student-only instructor');
        expect(documentXml).not.toContain('Student-only date');
    });

    it('preserves an independent AuthorNote instead of forcing it into or removing it from the title page', async () => {
        const buffer = await generateDocxBuffer([
            { type: 'Paragraph', text: 'Before the note.' },
            { type: 'AuthorNote', text: 'Independent model-selected note.', metadata: { label: 'Author Note' } },
            { type: 'Paragraph', text: 'After the note.' },
        ], undefined, { citationStyle: 'apa7', apaPaperType: 'professional' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('Before the note.');
        expect(documentXml).toContain('Independent model-selected note.');
        expect(documentXml).toContain('After the note.');
    });

    it('preserves self-contained APA appendices after references and starts them on a new page', async () => {
        const buffer = await generateApaDocxBuffer([
            { type: 'Heading1', text: 'Method' },
            { type: 'Paragraph', text: 'Body content.' },
            {
                type: 'Reference',
                text: 'Smith, J. (2024). Testing APA output. Press.',
                metadata: { type: 'Book', author: 'Smith, J.', year: '2024', title: 'Testing APA output', publisher: 'Press' },
            },
            {
                type: 'Appendix',
                text: 'The complete collection instrument is reproduced here.',
                metadata: { presentation: { appendix: { text: 'Appendix', title: 'Collection Instrument' } } },
            },
        ]);

        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const referenceIndex = documentXml.indexOf('Smith, J. (2024).');
        const appendixIndex = documentXml.indexOf('Appendix');

        expect(referenceIndex).toBeGreaterThan(-1);
        expect(appendixIndex).toBeGreaterThan(referenceIndex);
        expect(documentXml).toContain('Collection Instrument');
        expect(documentXml).toContain('The complete collection instrument is reproduced here.');
        expect(documentXml.slice(referenceIndex, appendixIndex)).toContain('<w:br w:type="page"/>');
    });

    it('should embed the complete editor JSON state for lossless DOCX re-import', async () => {
        const sampleBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const blocks = [
            {
                type: 'TitlePage',
                metadata: {
                    title: 'Documento de prueba',
                    author: 'Ana Perez',
                    affiliation: 'Universidad Test',
                    course: 'Metodologia',
                    instructor: 'Dra. Gomez',
                    date: '18 de mayo de 2026',
                    lang: 'es',
                },
            },
            { type: 'Heading1', text: 'Resultados' },
            {
                type: 'Paragraph',
                text: 'El modelo conserva citas editables (Smith, 2024).',
                metadata: { tags: ['roundtrip', 'citation'] },
            },
            {
                type: 'Table',
                text: '| Variable | Valor |\n| --- | --- |\n| Alfa | 1 |',
                metadata: { title: 'Tabla 1. Datos', note: 'Nota completa de la tabla.' },
            },
            {
                type: 'Equation',
                text: 'E = mc^2',
                metadata: { number: '1' },
            },
            {
                type: 'Figure',
                text: '',
                metadata: { title: 'Figura 1. Punto', note: 'Nota de figura.', src: sampleBase64 },
            },
            {
                type: 'Reference',
                text: 'Smith, J. (2024). Testing APA output. Journal of Formatting, 12(3), 45-67. https://doi.org/10.1234/example',
                metadata: {
                    type: 'JournalArticle',
                    author: 'Smith, J.',
                    authors: [{ last: 'Smith', first: 'J.' }],
                    year: '2024',
                    title: 'Testing APA output',
                    journal: 'Journal of Formatting',
                    volume: '12',
                    issue: '3',
                    pages: '45-67',
                    doi: '10.1234/example',
                    url: 'https://doi.org/10.1234/example',
                },
            },
        ];
        const comments = [
            {
                text: 'Revisar esta afirmacion.',
                blockIndices: [2],
                selection: 'modelo conserva citas',
                author: 'Codex',
                date: '2026-05-18T00:00:00.000Z',
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks, comments);
        const zip = await JSZip.loadAsync(buffer);
        const embeddedState = await readEmbeddedEditorState(zip);
        const contentTypesXml = await zip.file('[Content_Types].xml')!.async('string');
        const relsXml = await zip.file('word/_rels/document.xml.rels')!.async('string');

        // The blocks and comments are stored verbatim; the text fingerprint lets the importer tell that
        // the file was edited in Word afterwards.
        expect(embeddedState).toEqual({ blocks, comments, textFingerprint: expect.stringMatching(/^[0-9a-f]{32}$/) });
        expect(contentTypesXml).toContain('/customXml/itemProps2.xml');
        expect(relsXml).toContain('Target="../customXml/item2.xml"');
    });

    it('does not reconstruct a visible APA reference from structured metadata alone', async () => {
        const blocks = [
            { type: 'TitlePage', metadata: { lang: 'es' } },
            {
                type: 'Reference',
                metadata: {
                    type: 'Book',
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                    title: 'E-commerce 2021',
                    publisher: 'Pearson',
                },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('Laudon, K. C., &amp; Traver, C. G. (2021).');
        expect(documentXml).not.toContain('Laudon, K. C., y Traver, C. G. (2021).');
    });

    it('keeps citation-looking prose literal when the model did not declare a citation', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Los datos más recientes confirman la tendencia (World Health Organization, 2023).',
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Report',
                    author: 'World Health Organization',
                    year: '2023',
                    title: 'Global health report',
                    publisher: 'WHO',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('CITATION Ref1');
        expect(documentXml).toContain('World Health Organization, 2023');
    });

    it('uses a Word bibliography LCID only when the model declares it in presentation JSON', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Evidence supports the finding (World Health Organization, 2023).',
                metadata: {
                    documentPresentation: { locale: 'ja-JP', word: { citationLcid: 1041 } },
                    presentation: {
                        citations: [{ text: '(World Health Organization, 2023)', sourceId: 'who-2023' }],
                    },
                },
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Report',
                    author: 'World Health Organization',
                    year: '2023',
                    title: 'Global health report',
                    publisher: 'WHO',
                    sourceId: 'who-2023',
                },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const bibliographyXml = await zip.file('customXml/item1.xml')!.async('string');

        expect(documentXml).toContain('CITATION Ref1 \\l 1041');
        expect(bibliographyXml).toContain('<b:LCID>1041</b:LCID>');
    });

    it('does not infer corporate acronym narrative citations', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Según la CCCE (2025), las ventas minoristas en línea siguen creciendo.',
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Report',
                    author: 'Cámara Colombiana de Comercio Electrónico',
                    year: '2025',
                    title: 'Informe anual del comportamiento del eCommerce en Colombia',
                    publisher: 'CCCE',
                    url: 'https://www.ccce.org.co/',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('CITATION Ref1');
        expect(documentXml).toContain('CCCE (2025)');
    });

    it('does not infer long institutional parenthetical citations', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La expansión de la conectividad permitió la descentralización regional (Ministerio de Tecnologías de la Información y las Comunicaciones [MinTIC], 2024).',
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Report',
                    author: 'Ministerio de Tecnologías de la Información y las Comunicaciones',
                    year: '2024',
                    title: 'Boletín trimestral de las TIC: Cifras de penetración de internet y telefonía móvil en Colombia',
                    publisher: 'Gobierno de Colombia',
                    url: 'https://colombiatic.mintic.gov.co/',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('CITATION Ref1');
        expect(documentXml).toContain('Ministerio de Tecnologías de la Información y las Comunicaciones [MinTIC], 2024');
    });

    it('does not infer mixed-case institutional acronym citations', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La inversiÃ³n pÃºblica fortaleciÃ³ la conectividad regional (MinTIC, 2024).',
            },
            {
                type: 'Reference',
                text: 'Ministerio de TecnologÃ­as de la InformaciÃ³n y las Comunicaciones [MinTIC]. (2024). MinTIC invertirÃ¡ $17.022 millones para conectar hogares. https://mintic.gov.co',
                metadata: {},
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('CITATION Ref1');
        expect(documentXml).toContain('MinTIC, 2024');
    });

    it('does not infer citations from news dates', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'La conectividad local fue descrita en prensa especializada (DPL News, 2022).',
            },
            {
                type: 'Reference',
                text: 'DPL News. (2022, abril 25). Colombia | Fatiga: el rappi de ApartadÃ³ que sueÃ±a con conectar a todo un paÃ­s. https://dplnews.com/article',
                metadata: {},
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('CITATION Ref1');
        expect(documentXml).toContain('DPL News, 2022');
    });

    it('does not normalize a spaced year suffix unless the model declares a transformation', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Nariño (El País, 2026 a).',
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'InternetSite',
                    author: 'El País',
                    year: '2026a',
                    title: 'Noticias de Nariño',
                    url: 'https://example.com/narino',
                },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('CITATION Ref1');
        expect(documentXml).toContain('El País, 2026 a');
    });

    it('should keep consecutive list items together across page boundaries', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Resultados' },
            { type: 'ListItem', text: 'Primer factor de análisis con explicación extensa para simular salto de página.' },
            { type: 'ListItem', text: 'Segundo factor de análisis con explicación extensa para simular salto de página.' },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('<w:keepLines/>');
        expect(documentXml).toContain('<w:keepNext/>');
    });

    it('does not infer compound-surname narrative citations', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'De la Cruz (2022) sostiene que el fenómeno es acumulativo.',
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Book',
                    author: 'De la Cruz, M.',
                    year: '2022',
                    title: 'Fenómenos acumulativos',
                    publisher: 'Editorial Test',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('CITATION Ref1');
        expect(documentXml).toContain('De la Cruz (2022)');
    });

    it('does not infer localized two-author citations', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'El modelo sigue siendo una referencia central en comercio electrónico (Laudon y Traver, 2021).',
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Book',
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                    title: 'E-commerce: Negocios, tecnología, sociedad',
                    publisher: 'Pearson Educación',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('CITATION Ref1');
        expect(documentXml).toContain('Laudon y Traver, 2021');
    });

    it('links an inline Heading4 citation only from its explicit model contract', async () => {
        const blocks = [
            {
                type: 'Heading4',
                text: 'Hallazgo clave. De la Cruz (2022) sostiene que el fenómeno es acumulativo.',
                metadata: {
                    presentation: {
                        citations: [{ text: 'De la Cruz (2022)', sourceId: 'de-la-cruz-2022' }],
                    },
                },
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Book',
                    author: 'De la Cruz, M.',
                    year: '2022',
                    title: 'Fenómenos acumulativos',
                    publisher: 'Editorial Test',
                    sourceId: 'de-la-cruz-2022',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('CITATION Ref1');
        expect(documentXml).toContain('De la Cruz (2022)');
    });

        it('keeps a compact pipe paragraph literal instead of inventing a DOCX table', async () => {
            const blocks = [
                {
                    type: 'Paragraph',
                    text: '| Aspecto | Comercio Tradicional en Urabá | Comercio Digital con UrabáGo | :--- | :--- | :--- | Productos | Limitados al espacio físico y stock local visible. | Catálogo extendido y búsqueda centralizada. | Servicios | Atención presencial en horarios restringidos. | Disponibilidad 24/7 y soporte multicanal. |',
                },
            ];

            const buffer = await generateApaDocxBuffer(blocks);
            const zip = await JSZip.loadAsync(buffer);
            const documentXml = await zip.file('word/document.xml')!.async('string');

            expect(documentXml).not.toContain('<w:tbl>');
            expect(documentXml).toContain('Aspecto');
            expect(documentXml).toContain('Productos');
            expect(documentXml).toContain('Servicios');
        });

        it('should mark the first table row as repeatable header in Word', async () => {
            const blocks = [
                {
                    type: 'Table',
                    text: '| Variable | M | DE |\n| --- | --- | --- |\n| Edad | 22.4 | 3.1 |\n| Puntaje | 87.2 | 5.8 |',
                },
            ];

            const buffer = await generateApaDocxBuffer(blocks);
            const zip = await JSZip.loadAsync(buffer);
            const documentXml = await zip.file('word/document.xml')!.async('string');
            const firstRowXml = documentXml.match(/<w:tr>[\s\S]*?<\/w:tr>/)?.[0] ?? '';

            expect(firstRowXml).toContain('<w:tblHeader');
        });
    it('treats structured reference metadata as authoritative during export', async () => {
        const blocks = [
            {
                type: 'Reference',
                text: 'Cámara Colombiana de Comercio Electrónico. (2025). Informe de la industria de comercio electrónico en Colombia. CCCE. https://www.ccce.org.co/',
                metadata: {
                    type: 'Report',
                    author: 'Cámara Colombiana de Comercio Electrónico',
                    year: '2025',
                    title: 'Informe anual del comportamiento del eCommerce en Colombia',
                    publisher: 'CCCE',
                    url: 'https://www.ccce.org.co/',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const bibliographyXml = await zip.file('customXml/item1.xml')!.async('string');
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(bibliographyXml).toContain('<b:Title>Informe anual del comportamiento del eCommerce en Colombia</b:Title>');
        expect(bibliographyXml).not.toContain('<b:LCID>1033</b:LCID>');
        expect(documentXml).toContain('Informe de la industria de comercio electr');
    });

    it('should translate a Table block into a Word Table element', async () => {
        const blocks = [
            {
                type: 'Table',
                text: '| Header 1 | Header 2 |\n|---|---|\n| Value 1 | Value 2 |',
                metadata: {
                    title: 'Tabla 1. Datos de prueba',
                    note: 'Esta es una nota adjunta a la tabla.'
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('<w:tbl>'); // Table start
        expect(documentXml).toContain('Header 1');
        expect(documentXml).toContain('Value 2');
        expect(documentXml).toContain('Tabla 1');
        expect(documentXml).toContain('Datos de prueba');
        expect(documentXml).toContain('Esta es una nota adjunta a la tabla.');
    });

    it('should parse a Figure block into ImageRun via base64 data', async () => {
        // Red dot 1x1 png base64
        const sampleBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const blocks = [
            {
                type: 'Figure',
                metadata: {
                    title: 'Figura 1. Punto rojo',
                    note: 'Ejemplo de punto',
                    src: sampleBase64
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        // It should contain the title and note
        expect(documentXml).toContain('Figura 1');
        expect(documentXml).toContain('Punto rojo');
        expect(documentXml).toContain('Ejemplo de punto');
        // Word stores images in /word/media/ directory inside the ZIP
        const mediaFiles = Object.keys(zip.files).filter(f => f.startsWith('word/media/'));
        expect(mediaFiles.length).toBeGreaterThan(0); // At least one image should be attached
    });

    it('exports declared figure width, alignment and left indent', async () => {
        const sampleBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const buffer = await generateApaDocxBuffer([
            { type: 'Figure', metadata: { src: sampleBase64, width: 150, indentLeft: '1in' } },
            { type: 'Figure', metadata: { src: sampleBase64, width: '2in', align: 'right' } },
            { type: 'Figure', metadata: { src: sampleBase64, float: { offsetX: '1in', offsetY: 36 } } },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        // 150pt = 1905000 EMU wide; the 1in indent is 1440 twips.
        expect(documentXml).toContain('cx="1905000" cy="1905000"');
        expect(documentXml).toMatch(/<w:ind w:left="1440"\/>[\s\S]*?cx="1905000"/);
        expect(documentXml).toMatch(/<w:jc w:val="right"\/>[\s\S]*?cx="1828800"/);
        expect(documentXml).toMatch(/<wp:positionH relativeFrom="page"><wp:posOffset>914400<\/wp:posOffset>/);
        expect(documentXml).toMatch(/<wp:positionV relativeFrom="page"><wp:posOffset>457200<\/wp:posOffset>/);
    });

    it('preserves model-declared Unicode image alternative text in native Word accessibility properties', async () => {
        const sampleBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const buffer = await generateApaDocxBuffer([{
            type: 'Figure',
            metadata: {
                src: sampleBase64,
                presentation: {
                    altText: {
                        name: '図の識別子',
                        title: '検証図',
                        description: '多言語の代替テキスト',
                    },
                },
            },
        }]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('name="図の識別子"');
        expect(documentXml).toContain('title="検証図"');
        expect(documentXml).toContain('descr="多言語の代替テキスト"');
    });

    it('creates native Word citation fields from model-declared Unicode source IDs without parsing the literal', async () => {
        const visibleCitation = '［田中・佐藤、2026年］';
        const buffer = await generateDocxBuffer([
            {
                type: 'Paragraph',
                text: `先行研究${visibleCitation}を比較した。`,
                metadata: {
                    presentation: {
                        citations: [{ text: visibleCitation, sourceIds: ['資料-田中-2026'] }],
                    },
                },
            },
            {
                type: 'Reference',
                metadata: {
                    sourceId: '資料-田中-2026',
                    type: 'Misc',
                    formattedText: '田中 太郎・佐藤 花子（2026年）。『モデルが関連付けた資料』。学術出版社。',
                },
            },
        ], undefined, { citationStyle: 'apa7' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const sourcesXml = await zip.file('customXml/item1.xml')!.async('string');

        expect(documentXml).toContain(visibleCitation);
        expect(documentXml).toContain('CITATION Ref1');
        expect(sourcesXml).toContain('<b:Tag>Ref1</b:Tag>');
    });

    it('uses the same explicit citation contract for IEEE without imposing ASCII brackets', async () => {
        const visibleCitation = '〔١〕';
        const buffer = await generateDocxBuffer([
            {
                type: 'Paragraph',
                text: `تؤكد الدراسة ${visibleCitation} النتيجة.`,
                metadata: {
                    presentation: {
                        citations: [{ text: visibleCitation, sourceIds: ['arabic-study'] }],
                    },
                },
            },
            {
                type: 'Reference',
                metadata: {
                    sourceId: 'arabic-study',
                    type: 'Misc',
                    formattedText: '〔١〕 أحمد علي، «مرجع يختاره النموذج»، ٢٠٢٦.',
                },
            },
        ], undefined, { citationStyle: 'ieee' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const sourcesXml = await zip.file('customXml/item1.xml')!.async('string');

        expect(documentXml).toContain(visibleCitation);
        expect(documentXml).toContain('CITATION Ref1');
        expect(documentXml).not.toContain('[1]');
        expect(sourcesXml).toContain('<b:Tag>Ref1</b:Tag>');
        expect(sourcesXml).toContain('IEEE2006.xsl');
    });

    it('does not invent table or figure labels when the model omits presentation metadata', async () => {
        const sampleBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const buffer = await generateApaDocxBuffer([
            { type: 'Table', text: '| Metric | Value |\n|---|---|\n| Accuracy | 95 |' },
            { type: 'Figure', metadata: { src: sampleBase64 } },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const stylesXml = await zip.file('word/styles.xml')!.async('string');

        expect(documentXml).not.toContain('Tabla 1');
        expect(documentXml).not.toContain('Figura 1');
        expect(stylesXml).not.toContain('<w:lang ');
    });

    it('should place header image and page number in a header table to avoid wrapping in Word Web', async () => {
        const sampleBase64 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const blocks = [
            {
                type: 'HeaderImage',
                metadata: {
                    src: sampleBase64,
                    presentation: {
                        altText: { description: '識別用のヘッダー画像' },
                    },
                },
            },
            { type: 'Paragraph', text: 'Contenido de prueba.' },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const headerFiles = Object.keys(zip.files).filter(f => /^word\/header\d+\.xml$/.test(f));

        expect(headerFiles.length).toBeGreaterThan(0);

        const headerXml = await zip.file(headerFiles[0])!.async('string');
        expect(headerXml).toContain('<w:tbl>');
        expect(headerXml).not.toContain('<w:tab/>');
        expect(headerXml).toContain('descr="識別用のヘッダー画像"');
    });

    it('should render a student title page and push body content to the next page', async () => {
        const blocks = [
            {
                type: 'TitlePage',
                metadata: {
                    title: 'Impacto del comercio electrónico en Colombia',
                    author: 'Ana Perez',
                    affiliation: 'Universidad Nacional',
                    course: 'Metodología de la Investigación',
                    instructor: 'Dra. Gomez',
                    date: '8 de marzo de 2026',
                },
            },
            { type: 'Paragraph', text: 'Este es el inicio del cuerpo del documento.' },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('Impacto del comercio electrónico en Colombia');
        expect(documentXml).toContain('Ana Perez');
        expect(documentXml).toContain('Universidad Nacional');
        expect(documentXml).toContain('Metodología de la Investigación');
        expect(documentXml).toContain('Dra. Gomez');
        expect(documentXml).toContain('8 de marzo de 2026');
        expect(documentXml).toContain('Este es el inicio del cuerpo del documento.');
        expect(documentXml).toContain('w:type="page"');
    });

    it('does not invent missing title-page values during export', async () => {
        const buffer = await generateApaDocxBuffer([
            { type: 'TitlePage', metadata: { affiliation: 'Universidad de prueba' } },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('Universidad de prueba');
        expect(documentXml).not.toContain('Sin título');
        expect(documentXml).not.toContain('Untitled');
        expect(documentXml).not.toContain('Autor desconocido');
        expect(documentXml).not.toContain('Unknown Author');
    });

    it('preserves an explicit PageBreak block between its neighboring content', async () => {
        const buffer = await generateApaDocxBuffer([
            { type: 'Paragraph', text: 'Contenido antes del salto.' },
            { type: 'PageBreak' },
            { type: 'Paragraph', text: 'Contenido después del salto.' },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const beforeIndex = documentXml.indexOf('Contenido antes del salto.');
        const afterIndex = documentXml.indexOf('Contenido después del salto.');

        expect(beforeIndex).toBeGreaterThan(-1);
        expect(afterIndex).toBeGreaterThan(beforeIndex);
        expect(documentXml.slice(beforeIndex, afterIndex)).toContain('<w:br w:type="page"/>');
    });

    it('should render list items with left indent and preserve citation fields', async () => {
        const blocks = [
            {
                type: 'ListItem',
                text: 'Conclusión respaldada por evidencia reciente (Laudon y Traver, 2021).',
                metadata: {
                    presentation: {
                        citations: [{ text: '(Laudon y Traver, 2021)', sourceId: 'laudon-traver-2021' }],
                    },
                },
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Book',
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                    title: 'E-commerce: Negocios, tecnología, sociedad',
                    publisher: 'Pearson Educación',
                    sourceId: 'laudon-traver-2021',
                },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('Conclusión respaldada por evidencia reciente');
        expect(documentXml).toContain('CITATION Ref1');
        expect(documentXml).toMatch(/<w:ind[^>]*w:left="720"/);
    });

    it('should render heading5 inline content with first-line indent and continuation text', async () => {
        const blocks = [
            {
                type: 'Heading5',
                text: 'Nota interpretativa. Esta observación sintetiza el hallazgo principal.',
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('Nota interpretativa.');
        expect(documentXml).toContain('Esta observación sintetiza el hallazgo principal.');
        expect(documentXml).toMatch(/<w:ind[^>]*w:firstLine="720"/);
    });

    it('does not invent an abstract heading and keeps the body without first-line indent', async () => {
        const blocks = [
            { type: 'Abstract', text: 'Este es el resumen del documento.' },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).not.toContain('Resumen');
        expect(documentXml).toContain('Este es el resumen del documento.');
        expect(documentXml).not.toMatch(/Este es el resumen del documento\.[\s\S]*?<w:ind[^>]*w:firstLine="720"/);
    });

    it('should render block quotes with left indent and no first-line indent', async () => {
        const blocks = [
            { type: 'BlockQuote', text: 'Este es un bloque de cita de más de cuarenta palabras preparado para comprobar que el documento Word respete la sangría izquierda sin añadir sangría de primera línea.' },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('bloque de cita');
        expect(documentXml).toMatch(/<w:ind[^>]*w:left="720"/);
        expect(documentXml).not.toMatch(/<w:ind[^>]*w:left="720"[^>]*w:firstLine="720"/);
    });

    it('does not infer a citation from an APA-looking reference literal', async () => {
        const blocks = [
            { type: 'Paragraph', text: 'Los indicadores sociales muestran retrocesos (CEPAL, s.f.).' },
            {
                type: 'Reference',
                text: 'Comisión Económica para América Latina y el Caribe (CEPAL). (s.f.). Panorama social. https://cepal.org/',
                metadata: { type: 'InternetSite', author: 'Comisión Económica para América Latina y el Caribe (CEPAL)', year: 's.f.', title: 'Panorama social', url: 'https://cepal.org/' }
            }
        ];
        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const xml = await zip.file('word/document.xml')!.async('string');
        expect(xml).not.toMatch(/CITATION Ref\d+/);
    });

    it('parseReferenceText should extract s.f. year from reference text', () => {
        const text = 'CEPAL. (s.f.). Panorama social de América Latina. https://cepal.org/';
        const result = parseReferenceText(text);
        expect(result.author).toContain('CEPAL');
        expect(result.year).toBe('s.f.');
    });

    it('generates a citation field for parenthetical text declared by the model', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'Según los indicadores disponibles (CEPAL, s.f.).',
                metadata: {
                    presentation: {
                        citations: [{ text: '(CEPAL, s.f.)', sourceId: 'cepal-sf' }],
                    },
                },
            },
            {
                type: 'Reference',
                text: 'CEPAL. (s.f.). Panorama social. https://cepal.org/',
                metadata: { type: 'InternetSite', author: 'CEPAL', year: 's.f.', title: 'Panorama social', url: 'https://cepal.org/', sourceId: 'cepal-sf' }
            }
        ];
        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const xml = await zip.file('word/document.xml')!.async('string');
        expect(xml).toMatch(/CITATION Ref\d+/);
        expect(xml).toContain('CEPAL, s.f.');
    });

    it('generates a multi-source citation field only from declared source IDs', async () => {
        const blocks = [
            {
                type: 'Paragraph',
                text: 'El crecimiento se explica (Kalmanovitz, 2003; CEPAL, s.f.).',
                metadata: {
                    presentation: {
                        citations: [{
                            text: '(Kalmanovitz, 2003; CEPAL, s.f.)',
                            sourceIds: ['kalmanovitz-2003', 'cepal-sf'],
                        }],
                    },
                },
            },
            {
                type: 'Reference',
                metadata: { type: 'Book', author: 'Kalmanovitz, S.', year: '2003', title: 'Economía colombiana', publisher: 'FCE', sourceId: 'kalmanovitz-2003' }
            },
            {
                type: 'Reference',
                metadata: { type: 'InternetSite', author: 'CEPAL', year: 's.f.', title: 'Panorama social', url: 'https://cepal.org/', sourceId: 'cepal-sf' }
            }
        ];
        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const xml = await zip.file('word/document.xml')!.async('string');
        expect(xml).toMatch(/CITATION Ref\d+[\s\S]*?\\m Ref\d+/);
    });

    it('preserves both the visible reference literal and authoritative bibliography metadata', async () => {
        const blocks = [
            {
                type: 'Reference',
                text: 'Laudon, K. C., & Traver, C. G. (2021). E-commerce (3rd) (3rd). Pearson.',
                metadata: {
                    type: 'Book',
                    author: 'Laudon, K. C., & Traver, C. G.',
                    year: '2021',
                    title: 'E-commerce (3rd)',
                    editionFormatted: '(3rd)',
                    publisher: 'Pearson',
                }
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const bibliographyXml = await zip.file('customXml/item1.xml')!.async('string');
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(bibliographyXml).toContain('<b:Title>E-commerce (3rd)</b:Title>');
        expect(documentXml).toContain('E-commerce');
        expect(documentXml).toContain('(3rd) (3rd)');
    });

    it('preserves a TitlePage at the model-selected position in the exported document', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Paragraph', text: 'Texto de la introducción.' },
            {
                type: 'TitlePage',
                metadata: {
                    title: 'Mi Portada Ordenada',
                    author: 'Juan Perez',
                    lang: 'es',
                },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        const titleIndex = documentXml.indexOf('Mi Portada Ordenada');
        const introTextIndex = documentXml.indexOf('Texto de la introducción');

        expect(titleIndex).toBeGreaterThan(-1);
        expect(introTextIndex).toBeGreaterThan(-1);

        // The export preserves the semantic block sequence selected by the model.
        expect(titleIndex).toBeGreaterThan(introTextIndex);
        // A selected/legacy APA heading remains visible; compliance is
        // reported as a warning instead of the exporter silently hiding it.
        expect(documentXml).toContain('>Introducción<');
    });

    it('does not apply the APA introduction suppression marker to IEEE export', async () => {
        const buffer = await generateDocxBuffer([
            { type: 'Heading1', text: 'Introducción', __apaSuppressed: true },
            { type: 'Paragraph', text: 'Contenido IEEE.' },
        ], undefined, { citationStyle: 'ieee' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('>Introducción<');
    });

    it('exports APA keywords and a Keywords block', async () => {
        const buffer = await generateApaDocxBuffer([
            {
                type: 'Abstract',
                text: 'Resumen.',
                metadata: { label: 'Resumen', keywords: ['ciencia', 'datos'], keywordsLabel: 'Palabras clave:' },
            },
            { type: 'Keywords', text: 'ciencia, datos', metadata: {} },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('Palabras clave:');
        expect(documentXml).toContain('ciencia, datos');
    });

    it('exports the same Unicode presentation JSON that Canvas uses without translating labels', async () => {
        const buffer = await generateApaDocxBuffer([
            {
                type: 'Abstract',
                text: '本稿の要約です。',
                metadata: {
                    keywords: ['検証', '相互運用性'],
                    documentPresentation: {
                        locale: 'ja-JP',
                        labels: { abstract: '要旨', keywords: 'キーワード：', table: '表', figure: '図', note: '注.' },
                        numbering: { table: 'auto', figure: 'auto' },
                    },
                },
            },
            {
                type: 'Table',
                text: '| 指標 | 値 |\n| --- | --- |\n| 精度 | 95 |',
                metadata: { presentation: { caption: { title: '評価結果' }, note: { text: 'モデルが選択した注記。' } } },
            },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const stylesXml = await zip.file('word/styles.xml')!.async('string');

        expect(documentXml).toContain('要旨');
        expect(documentXml).toContain('キーワード：');
        expect(documentXml).toContain('表 1');
        expect(documentXml).toContain('評価結果');
        expect(documentXml).toContain('注.');
        expect(documentXml).not.toContain('Tabla');
        expect(documentXml).not.toContain('Table 1');
        expect(stylesXml).toContain('w:lang w:val="ja-JP"');
    });

    it('links explicitly declared IEEE citations in abstract and non-table fallback text', async () => {
        const sourceId = 'arabic-study';
        const literal = '〔١〕';
        const buffer = await generateDocxBuffer([
            {
                type: 'Abstract',
                text: `ملخص ${literal}`,
                metadata: {
                    presentation: { citations: [{ text: literal, sourceIds: [sourceId] }] },
                },
            },
            {
                type: 'Table',
                text: `not a pipe table ${literal}`,
                metadata: {
                    presentation: { citations: [{ text: literal, sourceIds: [sourceId] }] },
                },
            },
            {
                type: 'Reference',
                text: 'مرجع اختاره النموذج.',
                metadata: { sourceId, type: 'ArticleJournal', title: 'مرجع' },
            },
        ], undefined, { citationStyle: 'ieee' });
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain(literal);
        expect((documentXml.match(/CITATION Ref1/g) ?? []).length).toBe(2);
    });

    it('exports an explicit model-defined reference role without coercing its block type', async () => {
        const buffer = await generateApaDocxBuffer([
            {
                type: 'LegalAuthority',
                text: 'Example v. Sample, 123 U.S. 456 (2020).',
                metadata: {
                    role: 'reference',
                    sourceType: 'Case',
                    title: 'Example v. Sample',
                    year: '2020',
                    court: 'Supreme Court',
                    caseNumber: '123',
                },
            },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const bibliographyXml = await zip.file('customXml/item1.xml')!.async('string');
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(bibliographyXml).toContain('<b:SourceType>Case</b:SourceType>');
        expect(bibliographyXml).toContain('<b:Court>Supreme Court</b:Court>');
        expect(documentXml).toContain('Example v. Sample, 123 U.S. 456 (2020).');
        expect(documentXml).toMatch(/<w:ind[^>]*w:left="720"[^>]*w:hanging="720"/);
    });

    it('exports readable content for a metadata-only custom semantic block and preserves it for round-trip', async () => {
        const blocks = [{
            type: 'RequirementMatrix',
            text: '',
            metadata: {
                title: 'Matriz de requisitos',
                rows: [{ id: 'RF-01', priority: 'high' }],
            },
        }];
        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');
        const embeddedState = await readEmbeddedEditorState(zip);

        expect(documentXml).toContain('Matriz de requisitos');
        expect(documentXml).toContain('RF-01 | high');
        expect(embeddedState).toEqual({ blocks, comments: [], textFingerprint: expect.stringMatching(/^[0-9a-f]{32}$/) });
    });

    it('exports arbitrary model-defined metadata as readable Word content', async () => {
        const buffer = await generateApaDocxBuffer([
            {
                type: 'Traceability Map',
                metadata: {
                    title: 'Trazabilidad',
                    approval: { status: 'draft', owner: 'Arquitectura' },
                    sources: ['RF-01', 'UC-03'],
                },
            },
        ]);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect(documentXml).toContain('Trazabilidad');
        expect(documentXml).toContain('Approval: Status: draft; Owner: Arquitectura');
        expect(documentXml).toContain('Sources: RF-01; UC-03');
        expect(await readEmbeddedEditorState(zip)).toEqual(expect.objectContaining({
            blocks: [expect.objectContaining({ type: 'Traceability Map' })],
        }));
    });
});

