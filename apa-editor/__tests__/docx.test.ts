import { describe, it, expect } from 'vitest';
import { generateApaDocxBuffer } from '../src/lib/docxGenerator';
import JSZip from 'jszip';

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

    it('should keep a single references heading and sort references alphabetically', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Referencias' },
            {
                type: 'Reference',
                metadata: { type: 'Book', author: 'Zimmer, Z.', year: '2021', title: 'Zulu Book', publisher: 'Alpha Press' },
            },
            {
                type: 'Reference',
                metadata: { type: 'Book', author: 'Adams, A.', year: '2020', title: 'Alpha Book', publisher: 'Beta Press' },
            }
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const documentXml = await zip.file('word/document.xml')!.async('string');

        expect((documentXml.match(/Referencias/g) ?? [])).toHaveLength(1);
        expect(documentXml.indexOf('Adams, A. (2020).')).toBeLessThan(documentXml.indexOf('Zimmer, Z. (2021).'));
    });

    it('should avoid duplicating the references heading when an empty paragraph exists before the first reference', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Resultados' },
            { type: 'Paragraph', text: 'Texto previo a la bibliografía.' },
            { type: 'Heading1', text: 'Referencias' },
            { type: 'Paragraph', text: '' },
            {
                type: 'Reference',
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

    it('should move references to the end even if input blocks contain more content after them', async () => {
        const blocks = [
            { type: 'Heading1', text: 'Marco teórico' },
            { type: 'Paragraph', text: 'Contenido inicial.' },
            { type: 'Heading1', text: 'Referencias' },
            {
                type: 'Reference',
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
        expect(referencesHeadingIndex).toBeGreaterThan(methodologyIndex);
        expect(referenceEntryIndex).toBeGreaterThan(referencesHeadingIndex);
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

    it('should convert corporate author parenthetical citations into Word citation fields', async () => {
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

        expect(documentXml).toContain('CITATION Ref1 \\l 1033');
        expect(documentXml).toContain('World Health Organization, 2023');
    });

    it('should convert corporate acronym narrative citations into Word citation fields', async () => {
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

        expect(documentXml).toContain('CITATION Ref1 \\l 1033');
        expect(documentXml).toContain('CCCE (2025)');
    });

    it('should convert long institutional parenthetical citations with bracketed acronym into Word citation fields', async () => {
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

        expect(documentXml).toContain('CITATION Ref1 \\l 1033');
        expect(documentXml).toContain('Ministerio de Tecnologías de la Información y las Comunicaciones [MinTIC], 2024');
    });

    it('should convert compound-surname narrative citations into Word citation fields', async () => {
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

        expect(documentXml).toContain('CITATION Ref1 \\l 1033');
        expect(documentXml).toContain('De la Cruz (2022)');
    });

    it('should convert two-author parenthetical citations written with y into Word citation fields', async () => {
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

        expect(documentXml).toContain('CITATION Ref1 \\l 1033');
        expect(documentXml).toContain('Laudon y Traver, 2021');
    });

    it('should convert inline Heading4 citations into Word citation fields', async () => {
        const blocks = [
            {
                type: 'Heading4',
                text: 'Hallazgo clave. De la Cruz (2022) sostiene que el fenómeno es acumulativo.',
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

        expect(documentXml).toContain('CITATION Ref1 \\l 1033');
        expect(documentXml).toContain('De la Cruz (2022)');
    });

    it('should prefer parsed reference text over conflicting metadata during export', async () => {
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

        expect(bibliographyXml).toContain('<b:Title>Informe de la industria de comercio electr');
        expect(bibliographyXml).toContain('<b:LCID>1033</b:LCID>');
        expect(bibliographyXml).not.toContain('Informe anual del comportamiento del eCommerce en Colombia');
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
});
