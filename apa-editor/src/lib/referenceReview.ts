import { isNoDateValue } from './citationLocale';
import { normalizeCitationStyle, type CitationStyle } from './citationStyle';
import { referenceHasIeeeNumber } from './ieeeReferences';

export type ReferenceReviewInput = {
    type?: string;
    title?: string;
    author?: string;
    year?: string;
    publisher?: string;
    journal?: string;
    url?: string;
    doi?: string;
    volume?: string;
    sourceId?: string;
    text?: string;
};

export type ReferenceReviewFlags = {
    missingAuthor: boolean;
    missingYear: boolean;
    missingSourceContainer: boolean;
    genericFallbackType: boolean;
    missingUrl: boolean;
    suspiciouslyShort: boolean;
    missingTextRender?: boolean;
};

function hasUsableReferenceUrl(url?: string): boolean {
    if (!url) return false;

    const trimmed = url.trim();
    if (!trimmed) return false;
    if (!/(https?:\/\/|www\.)/i.test(trimmed)) return false;
    if (/\[[^\]]+\]/.test(trimmed)) return false;

    return true;
}

export function getReferenceReviewFlags(reference: ReferenceReviewInput): ReferenceReviewFlags {
    const hasLink = hasUsableReferenceUrl(reference.url) || !!reference.doi;
    // Una referencia de revista (tiene volumen o DOI) se considera con fuente aunque no tenga publisher/journal explícito
    const isJournalLike = (!!reference.doi || !!reference.volume) && !!reference.author && !!reference.year && !isNoDateValue(reference.year);
    return {
        missingAuthor: !reference.author,
        missingYear: !reference.year || isNoDateValue(reference.year),
        missingSourceContainer: !isJournalLike && (!reference.publisher && !reference.journal && !reference.url) || /^In\s+/i.test(reference.publisher ?? ''),
        // Misc is the neutral export fallback when no model-selected source
        // type exists. It is reviewable, but never auto-promoted to Book.
        genericFallbackType: (!reference.type || reference.type === 'Misc') && !reference.publisher && !reference.journal,
        missingUrl: !hasLink,
        suspiciouslyShort: hasLink && (reference as any).text && (reference as any).text.length < 150 && !/\(\d{4}[a-z]?\)/.test((reference as any).text),
        missingTextRender: !(reference as any).text || (reference as any).text.trim().length === 0,
    };

}

export function requiresReferenceReview(reference: ReferenceReviewInput): boolean {
    const flags = getReferenceReviewFlags(reference);
    return Object.values(flags).some(Boolean);
}

export function getReferenceCanvasWarnings(reference: ReferenceReviewInput, citationStyle: CitationStyle = 'apa7'): string[] {
    if (normalizeCitationStyle(citationStyle) === 'ieee') {
        const warnings: string[] = [];
        if (!referenceHasIeeeNumber(reference as any)) {
            warnings.push('Revisar referencia IEEE: falta numeración [n].');
        }
        if (!reference.text || reference.text.trim().length < 30) {
            warnings.push('Revisar referencia IEEE: el texto parece incompleto.');
        }
        if (getReferenceReviewFlags(reference).missingUrl) {
            warnings.push('Advertencia: esta referencia no tiene una URL o DOI verificable.');
        }
        return warnings;
    }
    const flags = getReferenceReviewFlags(reference);
    const warnings: string[] = [];

    if (flags.missingUrl) {
        warnings.push('Advertencia: esta referencia no tiene una URL verificable.');
    }

    if (flags.missingAuthor || flags.missingYear || flags.missingSourceContainer || flags.genericFallbackType) {
        warnings.push('Revisar referencia: faltan datos o la clasificación puede ser ambigua.');
    }

    return warnings;
}
