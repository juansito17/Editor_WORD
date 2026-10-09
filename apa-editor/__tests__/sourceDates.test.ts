import { describe, expect, it } from 'vitest';
import { extractHtmlDates, parsePdfDate } from '@/lib/sourceDates';

describe('extractHtmlDates', () => {
    it('reads publication and modification dates from meta tags in any attribute order', () => {
        const html = `<head>
            <meta content="2023-04-12T10:00:00Z" property="article:published_time">
            <meta name="DC.date.modified" content="2024-01-05">
        </head>`;
        expect(extractHtmlDates(html)).toEqual({ published: '2023-04-12T10:00:00Z', modified: '2024-01-05' });
    });

    it('reads JSON-LD dates, including inside @graph', () => {
        const html = `<script type="application/ld+json">{"@graph":[{"@type":"WebPage","datePublished":"2019-09-25","dateModified":"2022-03-01"}]}</script>`;
        expect(extractHtmlDates(html)).toEqual({ published: '2019-09-25', modified: '2022-03-01' });
    });

    it('ignores values that are not dates and pages without dates', () => {
        expect(extractHtmlDates('<meta name="date" content="ver más">')).toEqual({ published: undefined, modified: undefined });
        expect(extractHtmlDates('<p>Sin fecha</p>')).toEqual({ published: undefined, modified: undefined });
    });

    it('falls back to a <time datetime> element', () => {
        expect(extractHtmlDates('<time datetime="2021-06-30">30 de junio</time>').published).toBe('2021-06-30');
    });
});

describe('parsePdfDate', () => {
    it('converts PDF date strings to ISO dates', () => {
        expect(parsePdfDate("D:20231015120000-05'00'")).toBe('2023-10-15');
        expect(parsePdfDate('D:2020')).toBe('2020');
    });

    it('rejects missing or malformed values', () => {
        expect(parsePdfDate(undefined)).toBeUndefined();
        expect(parsePdfDate('sin fecha')).toBeUndefined();
    });
});
