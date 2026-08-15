import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:dns/promises', () => ({
    default: { lookup: vi.fn().mockResolvedValue([{ address: '93.184.216.34', family: 4 }]) },
}));

import { buildApaFromCrossRef, extractDoi, fetchUrlText, isSsrfBlocked, resolveDoi, verifyUrls } from '../src/lib/referenceTools';
import { parseReferenceText } from '../src/lib/docxGenerator';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('referenceTools core utilities', () => {
    it('should block SSRF targets and allow public urls', () => {
        expect(isSsrfBlocked('http://localhost/test')).toBe(true);
        expect(isSsrfBlocked('http://192.168.1.10/test')).toBe(true);
        expect(isSsrfBlocked('notaurl')).toBe(true);
        expect(isSsrfBlocked('https://example.org/article')).toBe(false);
    });

    it('should extract DOI from doi url and bare doi text', () => {
        expect(extractDoi('https://doi.org/10.1000/xyz123.')).toBe('10.1000/xyz123');
        expect(extractDoi('DOI: 10.1038/nature12345;')).toBe('10.1038/nature12345');
        expect(extractDoi('sin doi')).toBeNull();
    });

    it('should resolve doi metadata from CrossRef', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
            message: {
                title: ['Testing APA output'],
                author: [{ family: 'Smith', given: 'Jane' }],
                issued: { 'date-parts': [[2024]] },
                'container-title': ['Journal of Formatting'],
                DOI: '10.1234/example',
                URL: 'https://doi.org/10.1234/example',
            }
        }), { status: 200 }));

        const resolved = await resolveDoi('10.1234/example');

        expect(resolved.type).toBe('doi');
        expect(resolved.title).toBe('Testing APA output');
        expect(resolved.authors).toBe('Smith, J.');
        expect(resolved.year).toBe('2024');
        expect(resolved.source).toBe('Journal of Formatting');
        expect(resolved.doi).toBe('10.1234/example');
    });

    it('should extract readable text and title from html pages', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(`
            <html>
              <head>
                <title>Sample Article</title>
                <style>.hidden{display:none}</style>
                <script>console.log('ignore')</script>
              </head>
              <body>
                <main><h1>Heading</h1><p>Useful content.</p></main>
              </body>
            </html>
        `, { status: 200 }));

        const result = await fetchUrlText('https://example.org/article');

        expect(result.title).toBe('Sample Article');
        expect(result.text).toContain('Heading');
        expect(result.text).toContain('Useful content.');
        expect(result.text).not.toContain('console.log');
    }, 30000);

    it('should handle large HTML with sanitize + regex markdown fallback', async () => {
        // Real content first (so it survives the 12K truncation), then filler
        // to push total HTML >600K for the regex markdown path.
        const visibleFiller = Array.from({ length: 8000 }, (_, i) =>
            `<p>Filler paragraph number ${i} with some extra text to make this long enough for the test.</p>`
        ).join('\n');
        const html = `<html><head><title>Large Document</title>
<script>var a="x";</script></head><body>
<main><h1>Actual Heading</h1><p>Real content here with <a href="https://example.com">a link</a> inside.</p>
<ul><li>Item one</li><li>Item two</li></ul></main>
${visibleFiller}
</body></html>`;

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(html, { status: 200 }));

        const result = await fetchUrlText('https://example.org/large');

        // Should extract title and content via regex markdown (no jsdom needed)
        expect(result.title).toBe('Large Document');
        // Real content is at the start, before 12K truncation
        expect(result.text).toContain('Actual Heading');
        expect(result.text).toContain('Real content');
        expect(result.text).toContain('Item one');
        // Script content should not leak (htmlToMarkdown strips it)
        expect(result.text).not.toContain('var a');
    }, 15000);

    it('should verify urls including HEAD fallback to GET and blocked urls', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(new Response('', { status: 200 }))
            .mockResolvedValueOnce(new Response('', { status: 405 }))
            .mockResolvedValueOnce(new Response('', { status: 200 }));

        const result = await verifyUrls([
            'https://example.org/alive',
            'https://example.org/no-head',
            'http://localhost/private',
        ]);

        expect(result[0]).toEqual({ url: 'https://example.org/alive', alive: true, status: 200 });
        expect(result[1]).toEqual({ url: 'https://example.org/no-head', alive: true, status: 200 });
        expect(result[2].alive).toBe(false);
        expect(result[2].error).toContain('bloqueada');
        expect(fetchSpy).toHaveBeenCalledTimes(3);
    });

    it('should treat automation-blocked urls as uncertain instead of inactive', async () => {
        vi.spyOn(globalThis, 'fetch')
            .mockRejectedValueOnce(new Error('unexpected EOF while reading'))
            .mockRejectedValueOnce(new Error('socket hang up'));

        const result = await verifyUrls([
            'https://www.fenalcoantioquia.com/blogs/post/el-67-9-de-la-empresas-de-uraba-pertenecen-al-cluster-comercio',
        ]);

        expect(result[0]).toEqual(expect.objectContaining({
            alive: false,
            uncertain: true,
        }));
        expect(result[0].error).toContain('No verificable automáticamente');
    });

    it('should treat restricted responses as accessible instead of inactive', async () => {
        vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(new Response('', { status: 403 }))
            .mockResolvedValueOnce(new Response('', { status: 403 }));

        const result = await verifyUrls([
            'https://example.org/restricted',
        ]);

        expect(result[0]).toEqual({ url: 'https://example.org/restricted', alive: true, status: 403 });
    });
});

describe('buildApaFromCrossRef', () => {
    it('should abbreviate author lists longer than twenty authors', () => {
        const authors = Array.from({ length: 21 }, (_, index) => ({
            family: `Author${index + 1}`,
            given: `Person ${index + 1}`,
        }));

        const reference = buildApaFromCrossRef({
            type: 'journal-article',
            title: ['Large collaboration paper'],
            author: authors,
            issued: { 'date-parts': [[2024]] },
            'container-title': ['Journal of Large Teams'],
            volume: '5',
            issue: '1',
            page: '10-20',
        });

        expect(reference).toContain('Author1, P.');
        expect(reference).toContain('Author19, P.');
        expect(reference).toContain('... Author21, P.');
        expect(reference).not.toContain('Author20, P.');
    });

    it('should format books with italic title and publisher', () => {
        const reference = buildApaFromCrossRef({
            type: 'book',
            title: ['Book title'],
            author: [{ family: 'Smith', given: 'Jane' }],
            issued: { 'date-parts': [[2020]] },
            publisher: 'Publisher',
        });

        expect(reference).toBe('Smith, J. (2020). *Book title*. Publisher.');
    });

    it('should format journal articles with journal metadata and DOI', () => {
        const reference = buildApaFromCrossRef({
            type: 'journal-article',
            title: ['Testing APA output'],
            author: [
                { family: 'Smith', given: 'Jane' },
                { family: 'Doe', given: 'Alex' },
            ],
            issued: { 'date-parts': [[2024]] },
            'container-title': ['Journal of Formatting'],
            volume: '12',
            issue: '3',
            page: '45-67',
            DOI: '10.1234/example',
        });

        expect(reference).toBe('Smith, J., & Doe, A. (2024). Testing APA output. *Journal of Formatting*, *12*(3), 45-67. https://doi.org/10.1234/example');
    });

    it('should format corporate CrossRef authors instead of treating them as unknown', () => {
        const reference = buildApaFromCrossRef({
            type: 'report',
            title: ['Global report'],
            author: [{ name: 'World Health Organization' }],
            published: { 'date-parts': [[2023]] },
            publisher: 'World Health Organization',
            URL: 'https://example.org/report',
        });

        expect(reference).toContain('World Health Organization (2023).');
        expect(reference).not.toContain('Autor desconocido');
    });

    it('should use CrossRef published-print or published-online dates when issued is missing', () => {
        const printReference = buildApaFromCrossRef({
            type: 'journal-article',
            title: ['Print dated article'],
            author: [{ family: 'Smith', given: 'Jane' }],
            'published-print': { 'date-parts': [[2022]] },
            'container-title': ['Journal of Dates'],
        });
        const onlineReference = buildApaFromCrossRef({
            type: 'journal-article',
            title: ['Online dated article'],
            author: [{ family: 'Doe', given: 'Alex' }],
            'published-online': { 'date-parts': [[2021]] },
            'container-title': ['Journal of Dates'],
        });

        expect(printReference).toContain('(2022).');
        expect(onlineReference).toContain('(2021).');
    });

    it('should use n.d. consistently when the year is missing', () => {
        const reference = buildApaFromCrossRef({
            type: 'book',
            title: ['Untitled Draft'],
            author: [{ family: 'Smith', given: 'Jane' }],
            publisher: 'Example Press',
        });

        expect(reference).toContain('(n.d.).');
    });

    it('should parse journal article metadata from free text', () => {
        const parsed = parseReferenceText('Smith, J. (2024). Testing APA output. Journal of Formatting, 12(3), 45-67. https://doi.org/10.1234/example');

        expect(parsed.type).toBe('JournalArticle');
        expect(parsed.author).toBe('Smith, J.');
        expect(parsed.title).toBe('Testing APA output');
        expect(parsed.journal).toBe('Journal of Formatting');
        expect(parsed.volume).toBe('12');
        expect(parsed.issue).toBe('3');
        expect(parsed.pages).toBe('45-67');
        expect(parsed.doi).toBe('10.1234/example');
    });

    it('should parse website metadata from free text', () => {
        const parsed = parseReferenceText('World Health Organization. (2023). Climate change and health. World Health Organization. https://www.who.int/news-room/fact-sheets/detail/climate-change-and-health');

        expect(parsed.type).toBe('InternetSite');
        expect(parsed.author).toBe('World Health Organization.');
        expect(parsed.title).toBe('Climate change and health');
        expect(parsed.publisher).toBe('World Health Organization');
        expect(parsed.url).toContain('who.int');
    });

    it('should parse report metadata from free text', () => {
        const parsed = parseReferenceText('United Nations Environment Programme. (2023). Emissions Gap Report 2023. United Nations Environment Programme. https://www.unep.org/resources/emissions-gap-report-2023');

        expect(parsed.type).toBe('Report');
        expect(parsed.author).toBe('United Nations Environment Programme.');
        expect(parsed.title).toBe('Emissions Gap Report 2023');
        expect(parsed.publisher).toBe('United Nations Environment Programme');
    });

    it('should keep book metadata when free text matches book structure', () => {
        const parsed = parseReferenceText('Smith, J. (2020). Book title. Publisher.');

        expect(parsed.type).toBe('Book');
        expect(parsed.author).toBe('Smith, J.');
        expect(parsed.title).toBe('Book title');
        expect(parsed.publisher).toBe('Publisher');
    });
});
