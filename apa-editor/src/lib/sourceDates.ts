/**
 * Dates a page or PDF declares about itself. They are evidence for the model,
 * which decides whether one is the publication date; nothing here writes a
 * reference year.
 */
export interface SourceDates {
    published?: string;
    modified?: string;
}

const PUBLISHED_META = [
    'article:published_time', 'citation_publication_date', 'citation_date', 'citation_online_date',
    'dc.date.issued', 'dcterms.issued', 'dc.date', 'dcterms.date', 'dc.date.created', 'dcterms.created',
    'datepublished', 'date', 'pubdate', 'publish_date', 'publication_date', 'sailthru.date', 'parsely-pub-date',
];
const MODIFIED_META = [
    'article:modified_time', 'og:updated_time', 'datemodified', 'dcterms.modified', 'dc.date.modified',
    'last-modified', 'revised',
];

function attribute(tag: string, name: string): string | undefined {
    const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
    const value = match?.[1] ?? match?.[2] ?? match?.[3];
    return value?.trim() || undefined;
}

/** A value that names a year between 1900 and next year; free text is not a date. */
function plausibleDate(value: string | undefined): string | undefined {
    if (!value) return undefined;
    const trimmed = value.trim();
    const year = Number(trimmed.match(/\b(19\d{2}|20\d{2})\b/)?.[1]);
    if (!year || year > new Date().getFullYear() + 1) return undefined;
    return trimmed.length <= 40 ? trimmed : undefined;
}

function jsonLdDates(html: string): SourceDates {
    const dates: SourceDates = {};
    const scripts = html.matchAll(/<script[^>]+type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi);
    const visit = (node: unknown) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach(visit); return; }
        const record = node as Record<string, unknown>;
        dates.published ??= plausibleDate(typeof record.datePublished === 'string' ? record.datePublished : undefined)
            ?? plausibleDate(typeof record.dateCreated === 'string' ? record.dateCreated : undefined);
        dates.modified ??= plausibleDate(typeof record.dateModified === 'string' ? record.dateModified : undefined);
        if (record['@graph']) visit(record['@graph']);
    };
    for (const script of scripts) {
        try { visit(JSON.parse(script[1])); } catch { /* malformed JSON-LD */ }
    }
    return dates;
}

/** Publication and modification dates declared in meta tags, JSON-LD or `<time>`. */
export function extractHtmlDates(html: string): SourceDates {
    const meta = new Map<string, string>();
    for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
        const key = (attribute(tag, 'property') ?? attribute(tag, 'name') ?? attribute(tag, 'itemprop') ?? attribute(tag, 'http-equiv'))?.toLowerCase();
        const content = attribute(tag, 'content');
        if (key && content && !meta.has(key)) meta.set(key, content);
    }
    const first = (keys: string[]) => keys.map(key => plausibleDate(meta.get(key))).find(Boolean);
    const ld = jsonLdDates(html);
    const time = plausibleDate(html.match(/<time\b[^>]*\sdatetime\s*=\s*["']([^"']+)["']/i)?.[1]);
    return {
        published: first(PUBLISHED_META) ?? ld.published ?? time,
        modified: first(MODIFIED_META) ?? ld.modified,
    };
}

/** `D:20231015120000-05'00'` (PDF date string) → `2023-10-15`. */
export function parsePdfDate(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const match = raw.match(/^(?:D:)?(\d{4})(\d{2})?(\d{2})?/);
    if (!match) return undefined;
    const date = [match[1], match[2], match[3]].filter(Boolean).join('-');
    return plausibleDate(date);
}
