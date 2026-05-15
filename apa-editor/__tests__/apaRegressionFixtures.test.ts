import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { parseReferenceText } from '../src/lib/docxGenerator';
import { generateApaDocxBuffer } from '../src/lib/docxGenerator';
import { apaReferenceFixtures } from './fixtures/apaReferenceFixtures';
import { apaAmbiguousReferenceFixtures } from './fixtures/apaAmbiguousReferenceFixtures';
import { getReferenceCanvasWarnings, getReferenceReviewFlags } from '../src/lib/referenceReview';

describe('APA regression fixtures', () => {
    it.each(apaReferenceFixtures)('should keep parsing fixture $id stable', ({ raw, expected }) => {
        const parsed = parseReferenceText(raw);

        expect(parsed.type).toBe(expected.type);
        if (expected.author) expect(parsed.author).toBe(expected.author);
        if (expected.year) expect(parsed.year).toBe(expected.year);
        if (expected.title) expect(parsed.title).toBe(expected.title);
        if (expected.publisher) expect(parsed.publisher).toBe(expected.publisher);
        if (expected.journal) expect(parsed.journal).toBe(expected.journal);
        if (expected.volume) expect(parsed.volume).toBe(expected.volume);
        if (expected.issue) expect(parsed.issue).toBe(expected.issue);
        if (expected.pages) expect(parsed.pages).toBe(expected.pages);
        if (expected.doi) expect(parsed.doi).toBe(expected.doi);
        if (expected.url) expect(parsed.url).toBe(expected.url);
        if (expected.conferenceName) expect(parsed.conferenceName).toBe(expected.conferenceName);
        if (expected.patentNumber) expect(parsed.patentNumber).toBe(expected.patentNumber);
        if (expected.court) expect(parsed.court).toBe(expected.court);
        if (expected.caseNumber) expect(parsed.caseNumber).toBe(expected.caseNumber);
        if (expected.version) expect(parsed.version).toBe(expected.version);
        if (expected.productionCompany) expect(parsed.productionCompany).toBe(expected.productionCompany);
        if (expected.medium) expect(parsed.medium).toBe(expected.medium);
        if (expected.institution) expect(parsed.institution).toBe(expected.institution);
    });

    it('should generate bibliography xml for all regression fixtures without losing source types', async () => {
        const blocks = apaReferenceFixtures.map(fixture => ({
            type: 'Reference',
            metadata: parseReferenceText(fixture.raw),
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
        const blocks = [{ type: 'Reference', metadata: parseReferenceText(raw) }];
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

    it('should keep incomplete institutional reports as Report instead of downgrading to Book', () => {
        const parsed = parseReferenceText('Cámara Colombiana de Comercio Electrónico. (2025). Informe de la industria de comercio electrónico en Colombia.');

        expect(parsed.type).toBe('Report');
        expect(parsed.author).toBe('Cámara Colombiana de Comercio Electrónico.');
        expect(parsed.title).toBe('Informe de la industria de comercio electrónico en Colombia');
        expect(parsed.publisher).toBe('');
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
