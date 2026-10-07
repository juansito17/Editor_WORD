import { normalizeCitationStyle, type CitationStyle } from './citationStyle';
import { getBlockSearchTexts } from './formatValidation';
import { resolveCitationPresentation, resolveDocumentPresentation, resolveReferencePresentationText } from './modelPresentation';
import { isReferenceSemanticBlock } from './semanticBlockType';

const IEEE_PREFIX_RE = /^\s*\[(\d+)\]\s*/;
const IEEE_RANGE_SEPARATOR_RE = /[-\u2013\u2014]/;
const IEEE_CITATION_TOKEN_RE = /\[\s*(\d+)\s*\]\s*[-\u2013\u2014]\s*\[\s*(\d+)\s*\]|\[(\d+(?:\s*[-\u2013\u2014]\s*\d+)?(?:\s*,\s*\d+(?:\s*[-\u2013\u2014]\s*\d+)?)*)\]/g;

// A citation range is untrusted model/user text. Keep expansion bounded so a
// literal such as "[1-999999999]" cannot allocate or loop proportionally to
// its numeric span. Oversized tokens stay literal and are left for review.
const MAX_IEEE_CITATION_NUMBERS_PER_TOKEN = 1_000;

function stripIeeePrefix(text: string): string {
    return text.replace(IEEE_PREFIX_RE, '').trim();
}

/**
 * IEEE decides that references are numbered; it does not give this runtime
 * permission to translate or reconstruct the prose inside a reference. The
 * literal authored by the model can therefore live in the presentation JSON
 * and is treated the same as a literal block text.
 */
function getIeeeReferenceBody(block: unknown): string {
    return stripIeeePrefix(resolveReferencePresentationText(block));
}

function withIeeeReferenceNumber(body: string, number: number): string {
    const prefix = `[${Math.max(1, Math.trunc(number))}]`;
    return body ? `${prefix} ${body}` : prefix;
}

/** Keeps every model-declared literal synchronized when IEEE renumbers it. */
function setIeeeReferenceNumberInMetadata(metadata: any, numberedText: string, number: number): Record<string, any> {
    const next = metadata && typeof metadata === 'object' ? { ...metadata } : {};
    if (typeof next.formattedText === 'string') next.formattedText = numberedText;
    if (next.presentation && typeof next.presentation === 'object' && !Array.isArray(next.presentation)) {
        const presentation = { ...next.presentation };
        if (presentation.reference && typeof presentation.reference === 'object' && !Array.isArray(presentation.reference)) {
            const reference = { ...presentation.reference };
            if (typeof reference.text === 'string') reference.text = numberedText;
            presentation.reference = reference;
        }
        next.presentation = presentation;
    }
    return { ...next, citationStyle: 'ieee', ieeeNumber: number };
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

function parsePositiveCitationNumber(value: unknown): number | null {
    const parsed = Number(String(value ?? '').trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function getBoundedCitationRange(start: unknown, end: unknown, remainingCapacity: number): number[] | null {
    const parsedStart = parsePositiveCitationNumber(start);
    const parsedEnd = parsePositiveCitationNumber(end);
    if (parsedStart == null || parsedEnd == null || remainingCapacity <= 0) return null;
    const low = Math.min(parsedStart, parsedEnd);
    const high = Math.max(parsedStart, parsedEnd);
    const span = high - low + 1;
    if (!Number.isSafeInteger(span) || span > remainingCapacity) return null;

    const numbers: number[] = [];
    for (let value = low; value <= high && numbers.length < remainingCapacity; value += 1) {
        numbers.push(value);
    }
    return numbers.length === span ? numbers : null;
}

function getCitationNumbersFromInner(inner: string): number[] | null {
    const numbers: number[] = [];
    for (const part of String(inner).split(',')) {
        const range = part.split(IEEE_RANGE_SEPARATOR_RE);
        if (range.length === 2) {
            const expanded = getBoundedCitationRange(
                range[0],
                range[1],
                MAX_IEEE_CITATION_NUMBERS_PER_TOKEN - numbers.length,
            );
            if (!expanded) return null;
            numbers.push(...expanded);
        } else {
            const value = parsePositiveCitationNumber(part);
            if (value == null || numbers.length >= MAX_IEEE_CITATION_NUMBERS_PER_TOKEN) return null;
            numbers.push(value);
        }
    }
    return numbers;
}

function getCitationNumbersFromText(text: string): number[] {
    const numbers: number[] = [];
    for (const match of text.matchAll(IEEE_CITATION_TOKEN_RE)) {
        const tokenNumbers = match[1] !== undefined && match[2] !== undefined
            ? getBoundedCitationRange(match[1], match[2], MAX_IEEE_CITATION_NUMBERS_PER_TOKEN)
            : getCitationNumbersFromInner(match[3] ?? '');
        if (tokenNumbers) numbers.push(...tokenNumbers);
    }
    return numbers;
}

/**
 * IEEE style: every number in its own brackets, separated by commas; three or
 * more consecutive numbers become a range with an en dash ("[1]–[3]").
 * Compact forms such as "[1-3]" or "[1, 2]" are not IEEE.
 */
function formatIndividualIeeeCitations(numbers: number[]): string {
    const unique = Array.from(new Set(numbers.filter(value => Number.isFinite(value) && value > 0).map(value => Math.trunc(value)))).sort((a, b) => a - b);
    const parts: string[] = [];
    for (let start = 0; start < unique.length;) {
        let end = start;
        while (end + 1 < unique.length && unique[end + 1] === unique[end] + 1) end += 1;
        if (end - start >= 2) {
            parts.push(`[${unique[start]}]–[${unique[end]}]`);
        } else {
            for (let index = start; index <= end; index += 1) parts.push(`[${unique[index]}]`);
        }
        start = end + 1;
    }
    return parts.join(', ');
}

export function collectIeeeCitationNumbers(blocks: any[]): number[] {
    const seen = new Set<number>();
    const ordered: number[] = [];
    for (const block of Array.isArray(blocks) ? blocks : []) {
        if (isReferenceSemanticBlock(block)) continue;
        const citationPresentation = resolveCitationPresentation(block);
        const searchableTexts = citationPresentation.declared
            ? citationPresentation.citations.map(citation => citation.text)
            : getBlockSearchTexts(block);
        for (const text of searchableTexts) {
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
    return text.replace(IEEE_CITATION_TOKEN_RE, (match, start: string | undefined, end: string | undefined, inner: string | undefined) => {
        const numbers = start !== undefined && end !== undefined
            ? getBoundedCitationRange(start, end, MAX_IEEE_CITATION_NUMBERS_PER_TOKEN)
            : getCitationNumbersFromInner(inner ?? '');
        return numbers ? formatIndividualIeeeCitations(numbers) : match;
    });
}

/**
 * Renumbering is a visible document decision.  IEEE semantics do not grant a
 * renderer permission to rewrite literals unless the model/user explicitly
 * asks for automatic reference numbering in the shared presentation JSON.
 */
function shouldAutoNumberIeeeReferences(blocks: any[]): boolean {
    const numbering = resolveDocumentPresentation(blocks).numbering;
    return numbering.reference === 'auto' || numbering.references === 'auto';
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
        const text = resolveReferencePresentationText(block);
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
    return text.replace(IEEE_CITATION_TOKEN_RE, (match, start: string | undefined, end: string | undefined, inner: string | undefined) => {
        const oldNumbers = start !== undefined && end !== undefined
            ? getBoundedCitationRange(start, end, MAX_IEEE_CITATION_NUMBERS_PER_TOKEN)
            : getCitationNumbersFromInner(inner ?? '');
        if (!oldNumbers) return match;
        return formatIndividualIeeeCitations(oldNumbers.map(number => numberMap.get(number) ?? number));
    });
}

const CITATION_TEXT_METADATA_KEYS = ['note', 'caption', 'title', 'description', 'altText'] as const;

type CitationSurface = {
    kind: 'text' | 'metadata' | 'presentation';
    key?: typeof CITATION_TEXT_METADATA_KEYS[number];
    path?: Array<string | number>;
    value: string;
};

type CitationSurfaceMatch = {
    citationIndex: number;
    surfaceIndex: number;
    start: number;
    end: number;
    originalText: string;
    nextText: string;
    nextStart?: number;
};

function isObjectRecord(value: unknown): value is Record<string, any> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
    return Number.isInteger(value) && Number(value) >= 0;
}

function collectNestedCitationSurfaces(
    value: unknown,
    path: Array<string | number>,
    surfaces: CitationSurface[],
    seen: Set<unknown>,
    depth = 0,
): void {
    if (typeof value === 'string') {
        surfaces.push({ kind: 'presentation', path, value });
        return;
    }
    if (!value || typeof value !== 'object' || depth > 8 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
        value.forEach((item, index) => collectNestedCitationSurfaces(item, [...path, index], surfaces, seen, depth + 1));
        return;
    }
    Object.entries(value as Record<string, unknown>).forEach(([key, child]) => {
        if (path.length === 0 && key === 'citations') return;
        collectNestedCitationSurfaces(child, [...path, key], surfaces, seen, depth + 1);
    });
}

function setNestedValue(root: unknown, path: Array<string | number>, value: string): unknown {
    if (path.length === 0) return value;
    const [head, ...tail] = path;
    const container = Array.isArray(root)
        ? [...root]
        : isObjectRecord(root)
            ? { ...root }
            : typeof head === 'number' ? [] : {};
    (container as any)[head] = setNestedValue((container as any)[head], tail, value);
    return container;
}

function intervalIsAvailable(matches: CitationSurfaceMatch[], start: number, end: number): boolean {
    return matches.every(match => end <= match.start || start >= match.end);
}

function findAvailableLiteral(
    surface: CitationSurface,
    literal: string,
    matches: CitationSurfaceMatch[],
    from: number,
): number {
    let candidate = surface.value.indexOf(literal, Math.max(0, from));
    while (candidate >= 0) {
        if (intervalIsAvailable(matches, candidate, candidate + literal.length)) return candidate;
        candidate = surface.value.indexOf(literal, candidate + Math.max(1, literal.length));
    }
    return -1;
}

function applySurfaceMatches(value: string, matches: CitationSurfaceMatch[]): string {
    if (matches.length === 0 || matches.every(match => match.originalText === match.nextText)) return value;
    const ordered = [...matches].sort((a, b) => a.start - b.start);
    let cursor = 0;
    let result = '';
    for (const match of ordered) {
        result += value.slice(cursor, match.start) + match.nextText;
        cursor = match.end;
    }
    return result + value.slice(cursor);
}

/**
 * Rewrites only citation literals explicitly declared by the model. An empty
 * `citations` array is an opt-out contract: no bracket-looking text elsewhere
 * in the block is guessed or normalized. Source IDs and unknown fields are
 * preserved, while declared UTF-16 offsets move with earlier replacements.
 */
function rewriteDeclaredCitationContract(
    block: any,
    transformLiteral: (literal: string) => string,
): { block: any; declared: boolean; modifiedCitations: number } {
    const metadata = isObjectRecord(block?.metadata) ? block.metadata : null;
    const presentation = metadata && isObjectRecord(metadata.presentation) ? metadata.presentation : null;
    if (!presentation || !Object.prototype.hasOwnProperty.call(presentation, 'citations')) {
        return { block, declared: false, modifiedCitations: 0 };
    }
    if (!Array.isArray(presentation.citations)) {
        return { block, declared: true, modifiedCitations: 0 };
    }

    const surfaces: CitationSurface[] = [];
    if (typeof block?.text === 'string') surfaces.push({ kind: 'text', value: block.text });
    for (const key of CITATION_TEXT_METADATA_KEYS) {
        if (typeof metadata?.[key] === 'string') surfaces.push({ kind: 'metadata', key, value: metadata[key] });
    }
    collectNestedCitationSurfaces(presentation, [], surfaces, new Set());

    const matchesBySurface = surfaces.map(() => [] as CitationSurfaceMatch[]);
    const searchFrom = surfaces.map(() => 0);
    const citationMatches = new Map<number, CitationSurfaceMatch>();

    presentation.citations.forEach((rawCitation: unknown, citationIndex: number) => {
        if (!isObjectRecord(rawCitation) || typeof rawCitation.text !== 'string' || rawCitation.text.length === 0) return;
        const originalText = rawCitation.text;
        const nextText = transformLiteral(originalText);
        let surfaceIndex = -1;
        let start = -1;

        const textSurfaceIndex = surfaces.findIndex(surface => surface.kind === 'text');
        if (textSurfaceIndex >= 0 && isNonNegativeInteger(rawCitation.start)) {
            const textSurface = surfaces[textSurfaceIndex];
            const declaredStart = rawCitation.start;
            if (
                textSurface.value.slice(declaredStart, declaredStart + originalText.length) === originalText
                && intervalIsAvailable(matchesBySurface[textSurfaceIndex], declaredStart, declaredStart + originalText.length)
            ) {
                surfaceIndex = textSurfaceIndex;
                start = declaredStart;
            }
        }

        if (surfaceIndex < 0) {
            for (let candidateSurface = 0; candidateSurface < surfaces.length; candidateSurface += 1) {
                const candidateStart = findAvailableLiteral(
                    surfaces[candidateSurface],
                    originalText,
                    matchesBySurface[candidateSurface],
                    searchFrom[candidateSurface],
                );
                if (candidateStart < 0) continue;
                surfaceIndex = candidateSurface;
                start = candidateStart;
                break;
            }
        }

        // The declared literal is stale or points outside the visible block.
        // Preserve it verbatim instead of inventing a replacement location.
        if (surfaceIndex < 0 || start < 0) return;

        const match: CitationSurfaceMatch = {
            citationIndex,
            surfaceIndex,
            start,
            end: start + originalText.length,
            originalText,
            nextText,
        };
        matchesBySurface[surfaceIndex].push(match);
        searchFrom[surfaceIndex] = match.end;
        citationMatches.set(citationIndex, match);
    });

    for (const surfaceMatches of matchesBySurface) {
        const ordered = [...surfaceMatches].sort((a, b) => a.start - b.start);
        let offsetDelta = 0;
        for (const match of ordered) {
            match.nextStart = match.start + offsetDelta;
            offsetDelta += match.nextText.length - match.originalText.length;
        }
    }

    let modifiedCitations = 0;
    let citationsChanged = false;
    const nextCitations = presentation.citations.map((rawCitation: unknown, citationIndex: number) => {
        const match = citationMatches.get(citationIndex);
        if (!match || !isObjectRecord(rawCitation)) return rawCitation;
        const nextCitation = { ...rawCitation };
        let citationChanged = false;
        if (match.nextText !== match.originalText) {
            nextCitation.text = match.nextText;
            modifiedCitations += 1;
            citationsChanged = true;
            citationChanged = true;
        }
        if (
            surfaces[match.surfaceIndex]?.kind === 'text'
            && isNonNegativeInteger(rawCitation.start)
            && match.nextStart !== undefined
            && match.nextStart !== rawCitation.start
        ) {
            nextCitation.start = match.nextStart;
            citationsChanged = true;
            citationChanged = true;
        }
        return citationChanged ? nextCitation : rawCitation;
    });

    const nextSurfaceValues = surfaces.map((surface, index) => applySurfaceMatches(surface.value, matchesBySurface[index]));
    const surfacesChanged = nextSurfaceValues.some((value, index) => value !== surfaces[index].value);
    if (!citationsChanged && !surfacesChanged) return { block, declared: true, modifiedCitations: 0 };

    const nextMetadata = { ...metadata };
    let nextPresentation: unknown = { ...presentation, citations: nextCitations };
    let nextBlockText = block?.text;
    surfaces.forEach((surface, index) => {
        if (surface.kind === 'text') nextBlockText = nextSurfaceValues[index];
        else if (surface.kind === 'metadata' && surface.key) nextMetadata[surface.key] = nextSurfaceValues[index];
        else if (surface.kind === 'presentation' && surface.path) {
            nextPresentation = setNestedValue(nextPresentation, surface.path, nextSurfaceValues[index]);
        }
    });
    nextMetadata.presentation = nextPresentation;

    return {
        block: { ...block, text: nextBlockText, metadata: nextMetadata },
        declared: true,
        modifiedCitations,
    };
}

function replaceBlockCitationFields(block: any, numberMap: Map<number, number>): any {
    const declaredRewrite = rewriteDeclaredCitationContract(block, literal => replaceIeeeCitations(literal, numberMap));
    if (declaredRewrite.declared) return declaredRewrite.block;

    const nextText = typeof block?.text === 'string' ? replaceIeeeCitations(block.text, numberMap) : block?.text;
    const metadata = block?.metadata && typeof block.metadata === 'object' ? { ...block.metadata } : block?.metadata;
    if (metadata && typeof metadata === 'object') {
        for (const key of CITATION_TEXT_METADATA_KEYS) {
            if (typeof metadata[key] === 'string') metadata[key] = replaceIeeeCitations(metadata[key], numberMap);
        }
    }
    return { ...block, text: nextText, ...(metadata ? { metadata } : {}) };
}

function getReferenceExplicitNumber(block: any): number | null {
    const text = resolveReferencePresentationText(block);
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
        if (isReferenceSemanticBlock(block) || resolveCitationPresentation(block).declared) return block;
        const nextText = typeof block?.text === 'string' ? replace(block.text) : block?.text;
        const metadata = block?.metadata && typeof block.metadata === 'object' ? { ...block.metadata } : block?.metadata;
        if (metadata && typeof metadata === 'object') {
            for (const key of CITATION_TEXT_METADATA_KEYS) {
                if (typeof metadata[key] === 'string') metadata[key] = replace(metadata[key]);
            }
        }
        return { ...block, text: nextText, ...(metadata ? { metadata } : {}) };
    });
}

/** Renumbers references by first citation appearance and rewrites all body citations. */
export function applyIeeeReferenceNumbering(blocks: any[], citationStyle: CitationStyle = 'ieee'): any[] {
    if (
        normalizeCitationStyle(citationStyle) !== 'ieee'
        || !Array.isArray(blocks)
        || !shouldAutoNumberIeeeReferences(blocks)
    ) return blocks;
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
        const body = getIeeeReferenceBody(item.block);
        const numberedText = withIeeeReferenceNumber(body, number);
        const citationUpdatedBlock = replaceBlockCitationFields(item.block, numberMap);
        return {
            ...citationUpdatedBlock,
            text: numberedText,
            metadata: setIeeeReferenceNumberInMetadata(citationUpdatedBlock.metadata, numberedText, number),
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

/**
 * This is deliberately a data-preserving last resort, not an IEEE prose
 * template. The model supplies a literal via `formattedText` or
 * `presentation.reference.text` whenever punctuation, abbreviations,
 * language, script or source-specific conventions matter.
 */
function getUnlocalizedReferenceFacts(metadata: Record<string, any>): string {
    const authors = Array.isArray(metadata.authors)
        ? metadata.authors.map((author: any) => {
            if (author?.corporate) return String(author.corporate).trim();
            return [author?.first, author?.last]
                .map(value => String(value ?? '').trim())
                .filter(Boolean)
                .join(' ');
        }).filter(Boolean).join(', ')
        : String(metadata.author ?? '').trim();
    const url = metadata.doi
        ? `https://doi.org/${String(metadata.doi).replace(/^https?:\/\/doi\.org\//i, '')}`
        : String(metadata.url ?? '').trim();
    const facts = [
        authors,
        metadata.title,
        metadata.journal,
        metadata.conferenceName,
        metadata.publisher,
        metadata.volume,
        metadata.issue,
        metadata.pages,
        metadata.year,
        url,
    ].map(value => removeMarkup(String(value ?? ''))).filter(Boolean);
    return facts.join(' ');
}

/**
 * Applies IEEE's numeric identifier while preserving reference prose chosen
 * by the model. It never emits English or Spanish labels such as "vol.",
 * "Available:" or a fabricated missing-data message.
 */
export function formatIeeeReferenceText(reference: any, number: number): string {
    const metadata = reference?.metadata ?? reference ?? {};
    const body = getIeeeReferenceBody(reference) || getUnlocalizedReferenceFacts(metadata);
    return withIeeeReferenceNumber(body, number);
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
        const declaredRewrite = rewriteDeclaredCitationContract(block, normalizeIeeeCitationText);
        if (declaredRewrite.declared) {
            if (declaredRewrite.block !== block) modifiedBlocks += 1;
            modifiedCitations += declaredRewrite.modifiedCitations;
            return declaredRewrite.block;
        }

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
            for (const key of CITATION_TEXT_METADATA_KEYS) {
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
    if (typeof reference.metadata?.sourceId === 'string' && reference.metadata.sourceId.trim()) return true;
    const textNumber = IEEE_PREFIX_RE.test(resolveReferencePresentationText(reference));
    const metadataNumber = Number(reference.metadata?.ieeeNumber);
    return textNumber || (Number.isFinite(metadataNumber) && metadataNumber > 0);
}
