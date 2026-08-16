import { normalizeCitationStyle, type CitationStyle } from './citationStyle';
import { getBlockSearchTexts } from './formatValidation';
import { isReferenceSemanticBlock } from './semanticBlockType';

const IEEE_PREFIX_RE = /^\s*\[(\d+)\]\s*/;
const IEEE_RANGE_SEPARATOR_RE = /[-\u2013\u2014]/;
const IEEE_BRACKET_RANGE_RE = /\[\s*(\d+)\s*\]\s*[-\u2013\u2014]\s*\[\s*(\d+)\s*\]/g;
const IEEE_CITATION_RE = /\[(\d+(?:\s*[-\u2013\u2014]\s*\d+)?(?:\s*,\s*\d+(?:\s*[-\u2013\u2014]\s*\d+)?)*)\]/g;

function stripIeeePrefix(text: string): string {
    return text.replace(IEEE_PREFIX_RE, '').trim();
}

function normalizeReferenceKey(value: unknown): string {
    return String(value ?? '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/^\s*\[\d+\]\s*/, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/doi:\s*\S+/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .split(/\s+/)
        .slice(0, 12)
        .join(' ');
}

function getCitationNumbersFromInner(inner: string): number[] {
    const numbers: number[] = [];
    for (const part of String(inner).split(',')) {
        const range = part.split(IEEE_RANGE_SEPARATOR_RE).map(item => Number(item.trim())).filter(Number.isFinite);
        if (range.length === 2) {
            const low = Math.min(range[0], range[1]);
            const high = Math.max(range[0], range[1]);
            for (let value = low; value <= high; value += 1) numbers.push(Math.trunc(value));
        } else {
            const value = Number(part.trim());
            if (Number.isFinite(value) && value > 0) numbers.push(Math.trunc(value));
        }
    }
    return numbers;
}

function getCitationNumbersFromText(text: string): number[] {
    const expanded = text.replace(IEEE_BRACKET_RANGE_RE, (_match, start: string, end: string) => {
        const low = Math.min(Number(start), Number(end));
        const high = Math.max(Number(start), Number(end));
        return `[${Array.from({ length: high - low + 1 }, (_, index) => low + index).join(', ')}]`;
    });
    return Array.from(expanded.matchAll(IEEE_CITATION_RE)).flatMap(match => getCitationNumbersFromInner(match[1]));
}

function formatIndividualIeeeCitations(numbers: number[]): string {
    const unique = Array.from(new Set(numbers.filter(value => Number.isFinite(value) && value > 0).map(value => Math.trunc(value)))).sort((a, b) => a - b);
    return unique.map(value => `[${value}]`).join(', ');
}

export function collectIeeeCitationNumbers(blocks: any[]): number[] {
    const seen = new Set<number>();
    const ordered: number[] = [];
    for (const block of Array.isArray(blocks) ? blocks : []) {
        if (isReferenceSemanticBlock(block)) continue;
        for (const text of getBlockSearchTexts(block)) {
            for (const value of getCitationNumbersFromText(text)) {
                if (value > 0 && !seen.has(value)) {
                    seen.add(value);
                    ordered.push(value);
                }
            }
        }
    }
    return ordered;
}

export function normalizeIeeeCitationText(text: string): string {
    const expanded = text.replace(IEEE_BRACKET_RANGE_RE, (_match, start: string, end: string) => {
        const low = Math.min(Number(start), Number(end));
        const high = Math.max(Number(start), Number(end));
        return `[${Array.from({ length: high - low + 1 }, (_, index) => low + index).join(', ')}]`;
    });
    return expanded.replace(IEEE_CITATION_RE, (_match, inner: string) => formatIndividualIeeeCitations(getCitationNumbersFromInner(inner)));
}

export function auditIeeeReferenceConsistency(blocks: any[]): {
    citedNumbers: number[];
    referenceNumbers: number[];
    missingReferences: number[];
    uncitedReferences: number[];
    duplicateReferenceNumbers: number[];
    referencesInNumericOrder: boolean;
} {
    const citedNumbers = collectIeeeCitationNumbers(blocks);
    const referenceNumbers: number[] = [];
    const duplicateReferenceNumbers: number[] = [];
    const seen = new Set<number>();

    for (const block of Array.isArray(blocks) ? blocks : []) {
        if (!isReferenceSemanticBlock(block)) continue;
        const text = typeof block.text === 'string' ? block.text : '';
        const number = Number(text.match(IEEE_PREFIX_RE)?.[1] ?? block?.metadata?.ieeeNumber);
        if (!Number.isFinite(number) || number <= 0) continue;
        const normalized = Math.trunc(number);
        if (seen.has(normalized) && !duplicateReferenceNumbers.includes(normalized)) duplicateReferenceNumbers.push(normalized);
        seen.add(normalized);
        referenceNumbers.push(normalized);
    }

    const referenceSet = new Set(referenceNumbers);
    const citedSet = new Set(citedNumbers);
    return {
        citedNumbers,
        referenceNumbers,
        missingReferences: citedNumbers.filter(number => !referenceSet.has(number)),
        uncitedReferences: referenceNumbers.filter(number => !citedSet.has(number)),
        duplicateReferenceNumbers,
        referencesInNumericOrder: referenceNumbers.every((number, index) => index === 0 || number >= referenceNumbers[index - 1]),
    };
}

function replaceIeeeCitations(text: string, numberMap: Map<number, number>): string {
    const expanded = text.replace(IEEE_BRACKET_RANGE_RE, (_match, start: string, end: string) => {
        const low = Math.min(Number(start), Number(end));
        const high = Math.max(Number(start), Number(end));
        return `[${Array.from({ length: high - low + 1 }, (_, index) => low + index).join(', ')}]`;
    });
    return expanded.replace(IEEE_CITATION_RE, (_match, inner: string) => {
        const oldNumbers = getCitationNumbersFromInner(inner);
        return formatIndividualIeeeCitations(oldNumbers.map(number => numberMap.get(number) ?? number));
    });
}

function replaceBlockCitationFields(block: any, numberMap: Map<number, number>): any {
    const nextText = typeof block?.text === 'string' ? replaceIeeeCitations(block.text, numberMap) : block?.text;
    const metadata = block?.metadata && typeof block.metadata === 'object' ? { ...block.metadata } : block?.metadata;
    if (metadata && typeof metadata === 'object') {
        for (const key of ['note', 'caption', 'title', 'description', 'altText']) {
            if (typeof metadata[key] === 'string') metadata[key] = replaceIeeeCitations(metadata[key], numberMap);
        }
    }
    return { ...block, text: nextText, ...(metadata ? { metadata } : {}) };
}

function getReferenceExplicitNumber(block: any): number | null {
    const text = typeof block?.text === 'string' ? block.text : '';
    const value = Number(text.match(IEEE_PREFIX_RE)?.[1] ?? block?.metadata?.ieeeNumber);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : null;
}

function getAuthorDateKey(value: unknown): string {
    const normalized = normalizeReferenceKey(value);
    return normalized.split(' ').slice(0, 2).join(' ');
}

/** Converts only unambiguous APA author-date citations into IEEE numbers. */
export function convertUnambiguousAuthorDateCitations(blocks: any[]): any[] {
    const candidates = new Map<string, number[]>();
    for (const block of Array.isArray(blocks) ? blocks : []) {
        if (!isReferenceSemanticBlock(block)) continue;
        const number = getReferenceExplicitNumber(block);
        const year = String(block?.metadata?.year ?? '').match(/\d{4}/)?.[0];
        const author = block?.metadata?.author ?? block?.metadata?.authors?.[0]?.last ?? '';
        if (!number || !year || !author) continue;
        for (const key of [getAuthorDateKey(author), getAuthorDateKey(String(author).split(',')[0])]) {
            if (!key) continue;
            const list = candidates.get(`${key}|${year}`) ?? [];
            list.push(number);
            candidates.set(`${key}|${year}`, list);
        }
    }

    const replace = (text: string): string => {
        const parenthetical = text.replace(/\(([A-ZÁÉÍÓÚÜÑ][^()\n]{0,100}?),\s*(\d{4})\)/g, (match, authorCue: string, year: string) => {
            const numbers = candidates.get(`${getAuthorDateKey(authorCue)}|${year}`) ?? [];
            return numbers.length === 1 ? `[${numbers[0]}]` : match;
        });
        return parenthetical.replace(/\b([A-ZÁÉÍÓÚÜÑ][A-Za-zÁÉÍÓÚÜÑáéíóúüñ.'-]{1,60})\s*\((\d{4})\)/g, (match, authorCue: string, year: string) => {
            const numbers = candidates.get(`${getAuthorDateKey(authorCue)}|${year}`) ?? [];
            return numbers.length === 1 ? `[${numbers[0]}]` : match;
        });
    };

    return blocks.map(block => {
        if (isReferenceSemanticBlock(block)) return block;
        const nextText = typeof block?.text === 'string' ? replace(block.text) : block?.text;
        const metadata = block?.metadata && typeof block.metadata === 'object' ? { ...block.metadata } : block?.metadata;
        if (metadata && typeof metadata === 'object') {
            for (const key of ['note', 'caption', 'title', 'description', 'altText']) {
                if (typeof metadata[key] === 'string') metadata[key] = replace(metadata[key]);
            }
        }
        return { ...block, text: nextText, ...(metadata ? { metadata } : {}) };
    });
}

/** Renumbers references by first citation appearance and rewrites all body citations. */
export function applyIeeeReferenceNumbering(blocks: any[], citationStyle: CitationStyle = 'ieee'): any[] {
    if (normalizeCitationStyle(citationStyle) !== 'ieee' || !Array.isArray(blocks)) return blocks;
    const references = blocks.map((block, index) => ({ block, index })).filter(item => isReferenceSemanticBlock(item.block));
    if (references.length === 0) return blocks.map(block => replaceBlockCitationFields(block, new Map()));

    const citedNumbers = collectIeeeCitationNumbers(blocks);
    const used = new Set<number>();
    const ordered: Array<{ block: any; index: number; oldNumber: number | null }> = [];
    for (const citedNumber of citedNumbers) {
        const match = references.find(item => !used.has(item.index) && getReferenceExplicitNumber(item.block) === citedNumber);
        if (match) {
            ordered.push({ ...match, oldNumber: citedNumber });
            used.add(match.index);
        }
    }
    for (const item of references) {
        if (!used.has(item.index)) ordered.push({ ...item, oldNumber: getReferenceExplicitNumber(item.block) });
    }

    const numberMap = new Map<number, number>();
    ordered.forEach((item, index) => {
        if (item.oldNumber != null && !numberMap.has(item.oldNumber)) numberMap.set(item.oldNumber, index + 1);
    });

    const numberedReferences = ordered.map((item, index) => {
        const number = index + 1;
        const rawText = typeof item.block?.text === 'string' ? item.block.text : '';
        const body = stripIeeePrefix(rawText);
        return {
            ...replaceBlockCitationFields(item.block, numberMap),
            text: `[${number}] ${body}`.trim(),
            metadata: { ...(item.block?.metadata ?? {}), citationStyle: 'ieee', ieeeNumber: number },
        };
    });

    let referenceCursor = 0;
    const renumbered = blocks.map((block) => {
        if (isReferenceSemanticBlock(block)) return numberedReferences[referenceCursor++];
        return replaceBlockCitationFields(block, numberMap);
    });
    return convertUnambiguousAuthorDateCitations(renumbered);
}

function removeMarkup(value: string): string {
    return value.replace(/\*+/g, '').replace(/<[^>]+>/g, '').trim();
}

function normalizeIeeeAuthor(author: any): string {
    if (author?.corporate) return String(author.corporate).trim();
    const last = String(author?.last ?? '').trim();
    const first = String(author?.first ?? '').trim();
    if (!last) return first;
    const initials = first.split(/\s+/).filter(Boolean).map(part => {
        const initial = part.replace(/[^A-Za-zÁÉÍÓÚÜÑ]/g, '').charAt(0);
        return initial ? `${initial.toUpperCase()}.` : '';
    }).filter(Boolean).join(' ');
    return `${initials} ${last}`.trim();
}

function getIeeeAuthors(reference: any): string {
    const metadata = reference?.metadata ?? reference ?? {};
    if (Array.isArray(metadata.authors) && metadata.authors.length > 0) return metadata.authors.map(normalizeIeeeAuthor).filter(Boolean).join(', ');
    const raw = String(metadata.author ?? '').trim();
    if (!raw) return '';
    return raw.split(/\s*;\s*|\s+&\s+|\s+and\s+/i).map(part => {
        const match = part.match(/^(.+?),\s*((?:[A-ZÁÉÍÓÚÜÑ]\.?\s*)+)$/);
        return match ? `${match[2].replace(/\s+/g, ' ').trim()} ${match[1].trim()}` : part.trim();
    }).filter(Boolean).join(', ');
}

/** Formats structured reference metadata using the generic IEEE reference-guide shape. */
export function formatIeeeReferenceText(reference: any, number: number): string {
    const metadata = reference?.metadata ?? reference ?? {};
    const rawText = typeof reference?.text === 'string' ? stripIeeePrefix(reference.text) : '';
    const authors = getIeeeAuthors(reference);
    const title = removeMarkup(String(metadata.title ?? ''));
    const year = String(metadata.year ?? '').trim();
    const url = String(metadata.doi ? `https://doi.org/${String(metadata.doi).replace(/^https?:\/\/doi\.org\//i, '')}` : (metadata.url ?? '')).trim();
    const type = String(metadata.type ?? '').toLowerCase();
    let body = rawText;

    if (title && (authors || metadata.journal || metadata.publisher || metadata.conferenceName || url)) {
        const quotedTitle = `"${title.replace(/^['"]|['"]$/g, '')},"`;
        if (type.includes('journal') || metadata.journal || metadata.volume || metadata.issue) {
            const journal = String(metadata.journal ?? metadata.publisher ?? '').trim();
            const volume = metadata.volume ? `vol. ${metadata.volume}` : '';
            const issue = metadata.issue ? `no. ${metadata.issue}` : '';
            const pages = metadata.pages ? `pp. ${String(metadata.pages).replace(/\s*-\s*/g, '-')}` : '';
            body = [authors, quotedTitle, journal, volume, issue, pages, year].filter(Boolean).join(', ') + '.';
        } else if (type.includes('conference') || metadata.conferenceName) {
            body = [authors, quotedTitle, metadata.conferenceName ? `in ${metadata.conferenceName}` : String(metadata.publisher ?? '').trim(), year].filter(Boolean).join(', ') + '.';
        } else if (type.includes('book') || metadata.publisher) {
            const edition = metadata.edition ? `, ${metadata.edition} ed.` : '';
            body = [authors, title + edition, metadata.publisher, year].filter(Boolean).join(', ') + '.';
        } else if (url) {
            body = [authors, quotedTitle, '[Online].', `Available: ${url}`, year].filter(Boolean).join(' ') + '.';
        } else {
            body = [authors, quotedTitle, year].filter(Boolean).join(' ') + '.';
        }
    }

    return `[${Math.max(1, Math.trunc(number))}] ${body || 'Referencia sin datos.'}`.trim();
}

const TEXT_BLOCK_TYPES = new Set([
    'Paragraph', 'Abstract', 'BlockQuote', 'ListItem', 'Heading1', 'Heading2', 'Heading3',
    'Heading4', 'Heading5', 'Heading6', 'Title', 'Heading', 'SectionHeader', 'Caption',
    'Header', 'Subheading', 'TableCaption', 'FigureCaption', 'Note', 'AuthorNote',
    'Appendix', 'Footnote', 'Endnote', 'Keywords',
]);

export function correctIeeeInTextCitations(blocks: any[]): { blocks: any[]; modifiedBlocks: number; modifiedCitations: number } {
    if (!Array.isArray(blocks)) return { blocks: [], modifiedBlocks: 0, modifiedCitations: 0 };
    let modifiedBlocks = 0;
    let modifiedCitations = 0;
    const updatedBlocks = blocks.map(block => {
        let currentText = typeof block?.text === 'string' ? block.text : '';
        const metadata = block?.metadata && typeof block.metadata === 'object' ? { ...block.metadata } : block?.metadata;
        let hasChanges = false;
        if (TEXT_BLOCK_TYPES.has(block?.type) && currentText) {
            const normalized = normalizeIeeeCitationText(currentText);
            if (normalized !== currentText) {
                modifiedCitations += Math.max(1, (currentText.match(/\[\s*\d+/g) ?? []).length);
                currentText = normalized;
                hasChanges = true;
            }
        }
        if (metadata && typeof metadata === 'object') {
            for (const key of ['note', 'caption', 'title', 'description', 'altText']) {
                if (typeof metadata[key] !== 'string') continue;
                const normalized = normalizeIeeeCitationText(metadata[key]);
                if (normalized !== metadata[key]) {
                    metadata[key] = normalized;
                    modifiedCitations += 1;
                    hasChanges = true;
                }
            }
        }
        if (!hasChanges) return block;
        modifiedBlocks += 1;
        return { ...block, text: currentText, ...(metadata ? { metadata } : {}) };
    });
    return { blocks: updatedBlocks, modifiedBlocks, modifiedCitations };
}

export function referenceHasIeeeNumber(reference: { text?: string; metadata?: Record<string, unknown> }): boolean {
    const textNumber = typeof reference.text === 'string' && IEEE_PREFIX_RE.test(reference.text);
    const metadataNumber = Number(reference.metadata?.ieeeNumber);
    return textNumber || (Number.isFinite(metadataNumber) && metadataNumber > 0);
}
