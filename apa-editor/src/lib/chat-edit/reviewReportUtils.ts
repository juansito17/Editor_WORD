
export type ReviewChangeSummary = {
    explanation?: string;
    modifiedBlocks?: number;
    updates?: unknown[];
};

export type CitationAuditSummary = {
    explanation?: string;
    totalCitationsReviewed?: number;
    unmatchedCitations?: number;
    issues?: unknown[];
};

export function countStructuredReviewChanges(review: ReviewChangeSummary | null | undefined): number {
    if (!review) return 0;
    if (Number.isFinite(review.modifiedBlocks)) return Math.max(0, Number(review.modifiedBlocks));
    return Array.isArray(review.updates) ? review.updates.length : 0;
}


export function getCitationAuditCounts(audit: CitationAuditSummary | null | undefined): { total: number; unmatched: number; issues: number } {
    if (!audit) return { total: 0, unmatched: 0, issues: 0 };
    const totalRaw = Number(audit.totalCitationsReviewed ?? 0);
    const unmatchedRaw = Number(audit.unmatchedCitations ?? 0);
    return {
        total: Number.isFinite(totalRaw) ? Math.max(0, totalRaw) : 0,
        unmatched: Number.isFinite(unmatchedRaw) ? Math.max(0, unmatchedRaw) : 0,
        issues: Array.isArray(audit.issues) ? audit.issues.length : 0,
    };
}

function normalizeDisplayText(text: string): string {
    return text
        .replace(/,(\S)/g, ', $1')
        .replace(/;(\S)/g, '; $1')
        .replace(/\.(\S)/g, '. $1')
        .replace(/\)(\S)/g, ') $1')
        .replace(/\s+/g, ' ')
        .trim();
}

export function buildCitationAuditIssuePreview(audit: CitationAuditSummary | null | undefined): string[] {
    if (!audit || !Array.isArray(audit.issues)) return [];
    return audit.issues.slice(0, 20).map((issue, index) => {
        const item = issue && typeof issue === 'object' ? issue as Record<string, unknown> : {};
        const rawCitationText = typeof item.citationText === 'string' ? item.citationText : `cita ${index + 1}`;
        const citationText = normalizeDisplayText(rawCitationText);
        const blockIndex = typeof item.blockIndex === 'number' ? `bloque ${item.blockIndex}` : 'bloque sin indice';
        const reason = typeof item.reason === 'string' ? item.reason : 'sin detalle adicional';
        return `- ${blockIndex}: ${citationText} (${reason})`;
    });
}


export function appendUnusedReferencesDetails(explanation: string, unusedReferences?: { deletedCount: number; total: number; details: string[] } | null): string {
    if (!unusedReferences || unusedReferences.details.length === 0) return explanation;
    const alreadyDetailed = unusedReferences.details.some(detail => {
        const author = detail.match(/: ([^(]+)\s+\(/)?.[1]?.trim();
        return author ? explanation.includes(author) : explanation.includes(detail.slice(0, 40));
    });
    if (alreadyDetailed) return explanation;

    const header = unusedReferences.deletedCount > 0
        ? `Referencias huerfanas eliminadas (${unusedReferences.deletedCount}/${unusedReferences.total}):`
        : `Referencias huerfanas detectadas (${unusedReferences.details.length}/${unusedReferences.total}); no se elimino ninguna:`;
    const list = unusedReferences.details.map(detail => `- ${detail}`).join('\n');
    return [explanation.trim(), '', header, list].filter(Boolean).join('\n');
}
