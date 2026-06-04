import { normalizeCitationStyle, type CitationStyle } from './citationStyle';

const IEEE_PREFIX_RE = /^\s*\[(\d+)\]\s*/;
const IEEE_RANGE_SEPARATOR_RE = /[-\u2013\u2014]/;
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
        .slice(0, 10)
        .join(' ');
}

function collectExistingNumbers(blocks: any[]): Map<string, number> {
    const numbers = new Map<string, number>();
    for (const block of blocks) {
        if (block?.type !== 'Reference') continue;
        const text = typeof block.text === 'string' ? block.text : '';
        const match = text.match(IEEE_PREFIX_RE);
        const parsed = match ? Number(match[1]) : Number(block?.metadata?.ieeeNumber);
        if (!Number.isFinite(parsed) || parsed <= 0) continue;
        const key = normalizeReferenceKey(text || block?.metadata?.title || block?.metadata?.doi || block?.metadata?.url);
        if (key && !numbers.has(key)) numbers.set(key, Math.trunc(parsed));
    }
    return numbers;
}

export function collectIeeeCitationNumbers(blocks: any[]): number[] {
    const seen = new Set<number>();
    const ordered: number[] = [];
    for (const block of blocks) {
        if (block?.type === 'Reference') continue;
        const text = typeof block?.text === 'string' ? block.text : '';
        for (const match of text.matchAll(IEEE_CITATION_RE)) {
            const parts = match[1].split(',');
            for (const part of parts) {
                const range = part.split(IEEE_RANGE_SEPARATOR_RE).map((item: string) => Number(item.trim())).filter(Number.isFinite);
                if (range.length === 2) {
                    const [start, end] = range;
                    const low = Math.min(start, end);
                    const high = Math.max(start, end);
                    for (let value = low; value <= high; value++) {
                        if (!seen.has(value)) {
                            seen.add(value);
                            ordered.push(value);
                        }
                    }
                    continue;
                }
                const value = Number(part.trim());
                if (Number.isFinite(value) && value > 0 && !seen.has(value)) {
                    seen.add(value);
                    ordered.push(Math.trunc(value));
                }
            }
        }
    }
    return ordered;
}

function compressConsecutiveNumbers(numbers: number[]): string {
    const unique = Array.from(new Set(numbers.filter(value => Number.isFinite(value) && value > 0).map(value => Math.trunc(value)))).sort((a, b) => a - b);
    const parts: string[] = [];
    for (let i = 0; i < unique.length; i++) {
        const start = unique[i];
        let end = start;
        while (i + 1 < unique.length && unique[i + 1] === end + 1) {
            i++;
            end = unique[i];
        }
        parts.push(start === end ? `[${start}]` : `[${start}]-[${end}]`);
    }
    return parts.join(', ');
}

export function normalizeIeeeCitationText(text: string): string {
    return text.replace(IEEE_CITATION_RE, (_match, inner: string) => {
        const numbers: number[] = [];
        for (const part of String(inner).split(',')) {
            const range = part.split(IEEE_RANGE_SEPARATOR_RE).map(item => Number(item.trim())).filter(Number.isFinite);
            if (range.length === 2) {
                const low = Math.min(range[0], range[1]);
                const high = Math.max(range[0], range[1]);
                for (let value = low; value <= high; value++) numbers.push(value);
            } else {
                const value = Number(part.trim());
                if (Number.isFinite(value) && value > 0) numbers.push(value);
            }
        }
        return compressConsecutiveNumbers(numbers);
    });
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
        if (block?.type !== 'Reference') continue;
        const text = typeof block.text === 'string' ? block.text : '';
        const number = Number(text.match(IEEE_PREFIX_RE)?.[1] ?? block?.metadata?.ieeeNumber);
        if (!Number.isFinite(number) || number <= 0) continue;
        const normalized = Math.trunc(number);
        if (seen.has(normalized) && !duplicateReferenceNumbers.includes(normalized)) {
            duplicateReferenceNumbers.push(normalized);
        }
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

export function applyIeeeReferenceNumbering(blocks: any[], citationStyle: CitationStyle = 'ieee'): any[] {
    if (normalizeCitationStyle(citationStyle) !== 'ieee' || !Array.isArray(blocks)) return blocks;

    const references = blocks
        .map((block, index) => ({ block, index }))
        .filter(item => item.block?.type === 'Reference');
    if (references.length === 0) return blocks;

    const existingByKey = collectExistingNumbers(blocks);
    const citedNumbers = collectIeeeCitationNumbers(blocks);
    const usedRefIndexes = new Set<number>();
    const ordered: Array<{ block: any; index: number }> = [];

    for (const number of citedNumbers) {
        const exact = references.find((item: { block: any; index: number }) => {
            if (usedRefIndexes.has(item.index)) return false;
            const text = typeof item.block?.text === 'string' ? item.block.text : '';
            const explicit = text.match(IEEE_PREFIX_RE)?.[1] ?? item.block?.metadata?.ieeeNumber;
            return Number(explicit) === number;
        });
        if (exact) {
            usedRefIndexes.add(exact.index);
            ordered.push(exact);
        }
    }

    for (const item of references) {
        if (usedRefIndexes.has(item.index)) continue;
        ordered.push(item);
        usedRefIndexes.add(item.index);
    }

    const numberedByOriginalIndex = new Map<number, any>();
    ordered.forEach((item, position) => {
        const number = position + 1;
        const rawText = typeof item.block?.text === 'string' ? item.block.text : '';
        const body = stripIeeePrefix(rawText);
        const key = normalizeReferenceKey(rawText || item.block?.metadata?.title || item.block?.metadata?.doi || item.block?.metadata?.url);
        const preferredNumber = existingByKey.get(key) ?? number;
        const finalNumber = citedNumbers.length > 0 ? number : preferredNumber;
        numberedByOriginalIndex.set(item.index, {
            ...item.block,
            text: `[${finalNumber}] ${body}`.trim(),
            metadata: {
                ...(item.block?.metadata ?? {}),
                citationStyle: 'ieee',
                ieeeNumber: finalNumber,
            },
        });
    });

    return blocks.map((block, index) => numberedByOriginalIndex.get(index) ?? block);
}

export function referenceHasIeeeNumber(reference: { text?: string; metadata?: Record<string, unknown> }): boolean {
    const textNumber = typeof reference.text === 'string' && IEEE_PREFIX_RE.test(reference.text);
    const metadataNumber = Number(reference.metadata?.ieeeNumber);
    return textNumber || (Number.isFinite(metadataNumber) && metadataNumber > 0);
}

const TEXT_BLOCK_TYPES = new Set([
    'Paragraph', 'Abstract', 'BlockQuote', 'ListItem',
    'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6', 'Title',
    'Heading', 'SectionHeader', 'Caption', 'Header', 'Subheading',
    'TableCaption', 'FigureCaption', 'Note'
]);
const METADATA_NOTE_BLOCK_TYPES = new Set(['Figure', 'Table', 'Paragraph']);

export function correctIeeeInTextCitations(blocks: any[]): {
    blocks: any[];
    modifiedBlocks: number;
    modifiedCitations: number;
} {
    if (!Array.isArray(blocks)) return { blocks: [], modifiedBlocks: 0, modifiedCitations: 0 };

    let modifiedBlocks = 0;
    let modifiedCitations = 0;

    const updatedBlocks = blocks.map(block => {
        let currentText = typeof block?.text === 'string' ? block.text : '';
        let currentNote = typeof block?.metadata?.note === 'string' ? block.metadata.note : '';
        let hasChanges = false;

        if (TEXT_BLOCK_TYPES.has(block?.type) && currentText) {
            const normalized = normalizeIeeeCitationText(currentText);
            if (normalized !== currentText) {
                const matchCount = (currentText.match(IEEE_CITATION_RE) ?? []).length;
                currentText = normalized;
                modifiedCitations += matchCount || 1;
                hasChanges = true;
            }
        }

        if (METADATA_NOTE_BLOCK_TYPES.has(block?.type) && currentNote) {
            const normalized = normalizeIeeeCitationText(currentNote);
            if (normalized !== currentNote) {
                const matchCount = (currentNote.match(IEEE_CITATION_RE) ?? []).length;
                currentNote = normalized;
                modifiedCitations += matchCount || 1;
                hasChanges = true;
            }
        }

        if (hasChanges) {
            modifiedBlocks += 1;
            return {
                ...block,
                text: currentText,
                metadata: {
                    ...(block?.metadata ?? {}),
                    note: currentNote
                }
            };
        }

        return block;
    });

    return { blocks: updatedBlocks, modifiedBlocks, modifiedCitations };
}
