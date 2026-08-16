import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { parseReferenceText } from '../src/lib/docxGenerator';
import { generateApaDocxBuffer } from '../src/lib/docxGenerator';
import { apaReferenceFixtures } from './fixtures/apaReferenceFixtures';
import { apaAmbiguousReferenceFixtures } from './fixtures/apaAmbiguousReferenceFixtures';
import { getReferenceCanvasWarnings, getReferenceReviewFlags } from '../src/lib/referenceReview';

describe('APA regression fixtures', () => {
    it.each(apaReferenceFixtures)('extracts surface fields without inferring a source type for $id', ({ raw, expected }) => {
        const parsed = parseReferenceText(raw);

        expect(parsed.type).toBe('Misc');
        if (expected.author) expect(parsed.author).toBe(expected.author);
        if (expected.year) expect(parsed.year).toBe(expected.year);
        if (expected.title) expect(parsed.title).toBe(expected.title);
        if (expected.doi) expect(parsed.doi).toBe(expected.doi);
        if (expected.url) expect(parsed.url).toBe(expected.url);
    });

    it('should generate bibliography xml for all model-selected source types', async () => {
        const blocks = apaReferenceFixtures.map(fixture => ({
            type: 'Reference',
            metadata: fixture.expected,
        }));

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const bibliographyXml = await zip.file('customXml/item1.xml')!.async('string');

        expect((bibliographyXml.match(/<b:Source>/g) ?? [])).toHaveLength(apaReferenceFixtures.length);
        expect(bibliographyXml).toContain('<b:SourceType>Book</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>JournalArticle</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>InternetSite</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>Report</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>ConferenceProceedings</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>Patent</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>Case</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>ElectronicSource</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>Film</b:SourceType>');
        expect(bibliographyXml).toContain('<b:SourceType>Art</b:SourceType>');
    });

    it('should preserve Word APA XSL specialized source types and fields in bibliography xml', async () => {
        const blocks = [
            {
                type: 'Reference',
                metadata: {
                    type: 'ConferenceProceedings',
                    author: 'Garcia, M.',
                    year: '2024',
                    title: 'AI in learning',
                    conferenceName: 'International Education Conference',
                    pages: '10-18',
                    url: 'https://example.com/conference',
                },
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Patent',
                    author: 'Perez, A.',
                    year: '2022',
                    title: 'Adaptive document editor',
                    patentNumber: 'US1234567',
                    countryRegion: 'United States',
                },
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Case',
                    title: 'Example v. Sample',
                    year: '2020',
                    court: 'Supreme Court',
                    caseNumber: '123',
                    reporter: 'U.S.',
                },
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Film',
                    author: 'Lopez, C.',
                    year: '2021',
                    title: 'Research methods',
                    productionCompany: 'Academic Films',
                    countryRegion: 'Colombia',
                },
            },
            {
                type: 'Reference',
                metadata: {
                    type: 'Art',
                    author: 'Rivera, D.',
                    year: '1931',
                    title: 'Mural study',
                    medium: 'Painting',
                    institution: 'Museum of Modern Art',
                },
            },
        ];

        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const bibliographyXml = await zip.file('customXml/item1.xml')!.async('string');

        expect(bibliographyXml).toContain('<b:SourceType>ConferenceProceedings</b:SourceType>');
        expect(bibliographyXml).toContain('<b:ConferenceName>International Education Conference</b:ConferenceName>');
        expect(bibliographyXml).toContain('<b:SourceType>Patent</b:SourceType>');
        expect(bibliographyXml).toContain('<b:PatentNumber>US1234567</b:PatentNumber>');
        expect(bibliographyXml).toContain('<b:SourceType>Case</b:SourceType>');
        expect(bibliographyXml).toContain('<b:Court>Supreme Court</b:Court>');
        expect(bibliographyXml).toContain('<b:CaseNumber>123</b:CaseNumber>');
        expect(bibliographyXml).toContain('<b:SourceType>Film</b:SourceType>');
        expect(bibliographyXml).toContain('<b:ProductionCompany>Academic Films</b:ProductionCompany>');
        expect(bibliographyXml).toContain('<b:SourceType>Art</b:SourceType>');
        expect(bibliographyXml).toContain('<b:Artist>');
        expect(bibliographyXml).toContain('<b:Medium>Painting</b:Medium>');
    });

    it.each(apaReferenceFixtures)('should preserve xml fingerprint for fixture $id', async ({ raw, xmlContains = [] }) => {
        const fixture = apaReferenceFixtures.find(candidate => candidate.raw === raw)!;
        const blocks = [{ type: 'Reference', metadata: fixture.expected }];
        const buffer = await generateApaDocxBuffer(blocks);
        const zip = await JSZip.loadAsync(buffer);
        const bibliographyXml = await zip.file('customXml/item1.xml')!.async('string');

        xmlContains.forEach(fragment => {
            expect(bibliographyXml).toContain(fragment);
        });
    });

    it.each(apaAmbiguousReferenceFixtures)('should flag ambiguous fixture $id for review', ({ raw, expectedSignals }) => {
        const parsed = parseReferenceText(raw);
        const signals = getReferenceReviewFlags(parsed);

        if (expectedSignals.missingAuthor) expect(signals.missingAuthor).toBe(true);
        if (expectedSignals.missingYear) expect(signals.missingYear).toBe(true);
        if (expectedSignals.missingSourceContainer) expect(signals.missingSourceContainer).toBe(true);
        if (expectedSignals.genericFallbackType) expect(signals.genericFallbackType).toBe(true);
    });

    it('uses Misc for incomplete plain-text sources until the model chooses a category', () => {
        const parsed = parseReferenceText('Cámara Colombiana de Comercio Electrónico. (2025). Informe de la industria de comercio electrónico en Colombia.');

        expect(parsed.type).toBe('Misc');
        expect(parsed.author).toBe('Cámara Colombiana de Comercio Electrónico.');
        expect(parsed.title).toBe('Informe de la industria de comercio electrónico en Colombia');
        expect(parsed.publisher).toBeUndefined();
    });

    it('should warn in canvas when a reference has no usable url', () => {
        const warnings = getReferenceCanvasWarnings({
            author: 'Laudon, K. C., Traver, C. G.',
            year: '2021',
            title: 'E-commerce',
            publisher: 'Pearson',
            url: '',
        });

        expect(warnings).toContain('Advertencia: esta referencia no tiene una URL verificable.');
    });

    it('should treat placeholder urls as missing for canvas warnings', () => {
        const warnings = getReferenceCanvasWarnings({
            author: 'Cámara Colombiana de Comercio Electrónico',
            year: '2025',
            title: 'Informe anual',
            publisher: 'CCCE',
            url: 'https://www.ccce.org.co/[enlace-exacto-del-pdf]',
        });

        expect(warnings).toContain('Advertencia: esta referencia no tiene una URL verificable.');
    });
});
