export type ReferenceReviewInput = {
    type?: string;
    author?: string;
    year?: string;
    publisher?: string;
    journal?: string;
    url?: string;
};

export type ReferenceReviewFlags = {
    missingAuthor: boolean;
    missingYear: boolean;
    missingSourceContainer: boolean;
    genericFallbackType: boolean;
};

export function getReferenceReviewFlags(reference: ReferenceReviewInput): ReferenceReviewFlags {
    return {
        missingAuthor: !reference.author,
        missingYear: !reference.year || reference.year === 'n.d.',
        missingSourceContainer: (!reference.publisher && !reference.journal && !reference.url) || /^In\s+/i.test(reference.publisher ?? ''),
        genericFallbackType: reference.type === 'Book' && !reference.publisher && !reference.journal,
    };
}

export function requiresReferenceReview(reference: ReferenceReviewInput): boolean {
    const flags = getReferenceReviewFlags(reference);
    return Object.values(flags).some(Boolean);
}