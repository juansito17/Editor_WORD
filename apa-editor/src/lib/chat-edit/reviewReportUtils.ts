import { normalizeSpacing } from '@/lib/document-ops/applyOps';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';

export function buildVerificationPendingItems(params: {
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    referenceCorrectionRequested: boolean;
    referenceCorrectionDone: boolean;
    correctInTextCitationRequested: boolean;
    citationCorrectionDone: boolean;
    auditInTextCitationRequested: boolean;
    citationAuditDone: boolean;
    citationStyle?: CitationStyle;
}): string[] {
    const pending: string[] = [];
    const styleProfile = getCitationStyleProfile(normalizeCitationStyle(params.citationStyle));
    if (
        params.referenceCount > 0
        && params.fetchedReferenceEndIndex > 0
        && params.fetchedReferenceEndIndex < params.referenceCount
    ) {
        pending.push(`Solo se leyeron ${params.fetchedReferenceEndIndex}/${params.referenceCount} referencias; no afirmes auditoria completa de fuentes.`);
    }
    if (params.referenceCorrectionRequested && !params.referenceCorrectionDone) {
        pending.push(`La correccion final de referencias ${styleProfile.label} quedo pendiente.`);
    }
    if (params.correctInTextCitationRequested && !params.citationCorrectionDone) {
        pending.push('La correccion de citas intratextuales quedo pendiente.');
    }
    if (params.auditInTextCitationRequested && !params.citationAuditDone) {
        pending.push('La auditoria de correspondencia entre citas intratextuales y referencias quedo pendiente.');
    }
    return pending;
}

export function appendVerificationLimitations(explanation: string, pendingItems: string[]): string {
    const result = pendingItems.length === 0
        ? explanation
        : [
            explanation,
            '',
            'Limitaciones de la verificacion:',
            ...pendingItems.map(item => `- ${item}`),
        ].join('\n');
    // Corregir espaciado del LLM (comas pegadas a números, letras+dígitos sin espacio, etc.)
    return normalizeSpacing(result);
}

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

function pluralizeEs(count: number, singular: string, plural: string = `${singular}s`): string {
    return count === 1 ? singular : plural;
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

export function buildCitationAuditEditorContext(audit: CitationAuditSummary): string {
    const { total, unmatched, issues } = getCitationAuditCounts(audit);
    const issueLines = buildCitationAuditIssuePreview(audit);
    return [
        '',
        'PENDIENTES DE AUDITORIA DE CITAS PARA EL EDITOR PRINCIPAL:',
        `Se revisaron ${total} citas. Quedan ${unmatched} citas sin correspondencia exacta y ${issues} problemas por resolver.`,
        'Instrucciones:',
        '- Corrige el texto, la cita intratextual o la referencia afectada cuando la evidencia permita resolverlo.',
        '- Si una afirmacion esta sobreatribuida, elimina o matiza la afirmacion; no inventes respaldo.',
        '- Si falta metadato bibliografico verificable, ajusta la referencia y la cita para que coincidan.',
        '- Si no hay evidencia suficiente para corregir, deja el pendiente visible en la explicacion final.',
        issueLines.length > 0 ? 'Primeros pendientes:' : '',
        ...issueLines,
    ].filter(Boolean).join('\n');
}

function extractChangeDetails(updates: unknown[], maxItems: number): string[] {
    if (!Array.isArray(updates) || updates.length === 0) return [];
    return updates.slice(0, maxItems).map((u: any, i: number) => {
        const idx = typeof u.blockIndex === 'number' ? u.blockIndex : i;
        const reason = typeof u.reason === 'string' && u.reason.trim() ? u.reason.trim() : '';
        const rawPreview = typeof u.newText === 'string'
            ? u.newText.slice(0, 80).replace(/\n/g, ' ')
            : 'texto ajustado';
        const preview = normalizeDisplayText(rawPreview);
        return reason
            ? `  Bloque ${idx}: ${reason} → "${preview}${u.newText?.length > 80 ? '…' : ''}"`
            : `  Bloque ${idx}: → "${preview}${u.newText?.length > 80 ? '…' : ''}"`;
    });
}

export function buildCombinedReviewExplanation(params: {
    referenceCorrection?: ReviewChangeSummary | null;
    citationCorrection?: ReviewChangeSummary | null;
    citationAudit?: CitationAuditSummary | null;
    unusedReferences?: { deletedCount: number; total: number; details: string[] } | null;
    citationStyle?: CitationStyle;
}): string {
    const sections: string[] = [];
    const style = normalizeCitationStyle(params.citationStyle);
    const styleProfile = getCitationStyleProfile(style);

    if (params.unusedReferences && params.unusedReferences.details.length > 0) {
        const { deletedCount, total, details } = params.unusedReferences;
        const preview = details.slice(0, 10).map(d => `  - ${d}`).join('\n');
        const remaining = details.length > 10 ? `\n  ...y ${details.length - 10} mas` : '';
        sections.push([
            deletedCount > 0
                ? `Referencias no citadas: se eliminaron ${deletedCount} de ${total} referencia${deletedCount !== 1 ? 's' : ''} que no aparecian citadas en el texto.`
                : `Referencias no citadas: se detectaron ${details.length} de ${total} referencia${details.length !== 1 ? 's' : ''} sin cita en el texto. No se elimino ninguna.`,
            preview,
            remaining,
        ].filter(Boolean).join('\n'));
    }

    if (params.referenceCorrection) {
        const changed = countStructuredReviewChanges(params.referenceCorrection);
        if (changed > 0) {
            const details = extractChangeDetails(params.referenceCorrection.updates ?? [], 10);
            sections.push([
                `Referencias: se aplicaron ajustes ${styleProfile.label} en ${changed} ${pluralizeEs(changed, 'bloque')}.`,
                ...details,
                changed > 10 ? `  ...y ${changed - 10} ${pluralizeEs(changed - 10, 'bloque')} mas.` : '',
            ].filter(Boolean).join('\n'));
        } else {
            sections.push('Referencias: se reviso la bibliografia con la evidencia recuperada y no se detectaron cambios formales pendientes.');
        }
    }

    if (params.citationCorrection) {
        const changed = countStructuredReviewChanges(params.citationCorrection);
        if (changed > 0) {
            const details = extractChangeDetails(params.citationCorrection.updates ?? [], 10);
            const aiUpdateCount = Array.isArray(params.citationCorrection.updates) ? params.citationCorrection.updates.length : 0;
            const autoCount = changed - aiUpdateCount;
            const note = details.length === 0
                ? `  (Cambios automaticos: normalizacion de puntuacion, espacios y formato ${styleProfile.label} basico)`
                : autoCount > 0
                    ? `  (+ ${autoCount} ${pluralizeEs(autoCount, 'bloque')} con ajustes automaticos de formato)`
                    : '';
            sections.push([
                `Citas intratextuales: se normalizo el formato ${styleProfile.label} en ${changed} ${pluralizeEs(changed, 'bloque')}.`,
                ...details,
                note,
                changed > 10 && details.length > 0 ? `  ...y ${changed - 10} ${pluralizeEs(changed - 10, 'bloque')} mas en total.` : '',
            ].filter(Boolean).join('\n'));
        } else {
            sections.push(`Citas intratextuales: se reviso el formato ${styleProfile.label} y no se requirieron cambios de texto.`);
        }
    }

    if (params.citationAudit) {
        const { total, unmatched, issues } = getCitationAuditCounts(params.citationAudit);
        const totalPrefix = total > 0 ? `se revisaron ${total} ${pluralizeEs(total, 'cita')} y ` : '';
        if (unmatched > 0 || issues > 0) {
            sections.push(`Auditoria final de citas: ${totalPrefix}quedan ${unmatched} ${pluralizeEs(unmatched, 'cita')} sin correspondencia exacta y ${issues} ${pluralizeEs(issues, 'problema')} por revisar. No se debe presentar esta tarea como validacion completa hasta resolver esos pendientes.`);
            const preview = buildCitationAuditIssuePreview(params.citationAudit);
            if (preview.length > 0) {
                sections.push([
                    'Primeros pendientes detectados:',
                    ...preview,
                ].join('\n'));
            }
        } else {
            sections.push(`Auditoria final de citas: ${totalPrefix}no quedaron citas huerfanas ni problemas de correspondencia pendientes.`);
        }
    }

    if (sections.length > 0) {
        sections.push('Estado final: la auditoria mas reciente es la fuente de verdad para decidir si la verificacion quedo completa o parcial.');
        return sections.join('\n\n');
    }

    return [
        params.referenceCorrection?.explanation,
        params.citationCorrection?.explanation,
        params.citationAudit?.explanation,
    ].filter(Boolean).join('\n\n');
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
