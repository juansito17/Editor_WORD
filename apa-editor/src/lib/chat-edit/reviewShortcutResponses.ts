import {
    appendVerificationLimitations,
    buildCombinedReviewExplanation,
    countStructuredReviewChanges,
    getCitationAuditCounts,
} from '@/lib/chat-edit/reviewReportUtils';
import { addStep } from '@/lib/thinkingChain';
import type { ThinkingChain } from '@/lib/thinkingChain';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

export async function sendReviewShortcutResponse(params: {
    parentheticalCitationResult: any;
    citationCorrectionResult: any;
    citationAuditResult: any;
    hasUnresolvedCitationAudit: boolean;
    referenceCorrectionResult: any;
    furSummary: any;
    blocks: any[] | null | undefined;
    chain: ThinkingChain;
    send: (data: object) => Promise<void>;
    getCurrentPendingItems: () => string[];
    citationStyle?: CitationStyle;
}): Promise<boolean> {
    const {
        parentheticalCitationResult,
        citationCorrectionResult,
        citationAuditResult,
        hasUnresolvedCitationAudit,
        referenceCorrectionResult,
        furSummary,
        blocks,
        chain,
        send,
        getCurrentPendingItems,
    } = params;
    const style = normalizeCitationStyle(params.citationStyle);
    const styleProfile = getCitationStyleProfile(style);

    if (style === 'apa7' && parentheticalCitationResult && !hasUnresolvedCitationAudit) {
        const modCount = parentheticalCitationResult.modifiedBlocks ?? 0;
        const explanation = modCount > 0
            ? `Converti las citas intratextuales al formato parentetico APA 7 (Autor, Año). Bloques modificados: ${modCount}.`
            : 'Revise las citas intratextuales y ya estaban en formato parentetico APA 7.';
        const parReflect = addStep(chain, {
            phase: 'reflect',
            label: 'Citas parenteticas revisadas',
            detail: modCount > 0 ? `${modCount} bloque${modCount !== 1 ? 's' : ''} con citas corregido${modCount !== 1 ? 's' : ''}` : 'Citas ya en formato correcto',
            outcome: 'ok',
        });
        await send({
            reasoning_step: parReflect,
            blocks: parentheticalCitationResult.blocks,
            explanation: appendVerificationLimitations(explanation, getCurrentPendingItems()),
            citationReview: parentheticalCitationResult,
            ...(referenceCorrectionResult ? { referenceReview: referenceCorrectionResult } : {}),
        });
        return true;
    }

    if (citationCorrectionResult) {
        const citModifiedCount = countStructuredReviewChanges(citationCorrectionResult);
        const auditCounts = getCitationAuditCounts(citationAuditResult);
        const citationOutcome = auditCounts.unmatched > 0 || auditCounts.issues > 0 ? 'partial' : 'ok';
        const citReflect = addStep(chain, {
            phase: 'reflect',
            label: citationOutcome === 'partial' ? 'Citas revisadas con pendientes' : 'Citas en el texto revisadas',
            detail: citModifiedCount > 0
                ? `${citModifiedCount} bloque${citModifiedCount !== 1 ? 's' : ''} con citas ajustado${citModifiedCount !== 1 ? 's' : ''}${citationOutcome === 'partial' ? `; ${auditCounts.unmatched} cita${auditCounts.unmatched !== 1 ? 's' : ''} pendiente${auditCounts.unmatched !== 1 ? 's' : ''}` : ''}`
                : 'Sin cambios pendientes en citas intratextuales',
            outcome: citationOutcome,
        });
        const combinedExplanation = buildCombinedReviewExplanation({
            referenceCorrection: referenceCorrectionResult,
            citationCorrection: citationCorrectionResult,
            citationAudit: citationAuditResult,
            unusedReferences: furSummary,
            citationStyle: style,
        });
        await send({
            reasoning_step: citReflect,
            blocks: citationCorrectionResult.blocks,
            explanation: appendVerificationLimitations(combinedExplanation, getCurrentPendingItems()),
            citationReview: citationCorrectionResult,
            ...(citationAuditResult ? { citationAudit: citationAuditResult } : {}),
            ...(referenceCorrectionResult ? { referenceReview: referenceCorrectionResult } : {}),
        });
        return true;
    }

    if (citationAuditResult && !hasUnresolvedCitationAudit) {
        const auditCounts = getCitationAuditCounts(citationAuditResult);
        const auditOutcome = auditCounts.unmatched > 0 || auditCounts.issues > 0 ? 'partial' : 'ok';
        const auditReflect = addStep(chain, {
            phase: 'reflect',
            label: auditOutcome === 'partial' ? 'Auditoria con pendientes' : 'Auditoria completada',
            detail: `${auditCounts.issues} problema${auditCounts.issues !== 1 ? 's' : ''} encontrado${auditCounts.issues !== 1 ? 's' : ''}`,
            outcome: auditOutcome,
        });
        const combinedExplanation = buildCombinedReviewExplanation({
            referenceCorrection: referenceCorrectionResult,
            citationAudit: citationAuditResult,
            unusedReferences: furSummary,
            citationStyle: style,
        });
        const auditFinalBlocks = (citationCorrectionResult as any)?.blocks ?? (referenceCorrectionResult as any)?.blocks ?? blocks;
        await send({
            reasoning_step: auditReflect,
            ...(referenceCorrectionResult || citationCorrectionResult ? { blocks: auditFinalBlocks } : {}),
            explanation: appendVerificationLimitations(combinedExplanation, getCurrentPendingItems()),
            citationAudit: citationAuditResult,
            ...(referenceCorrectionResult ? { referenceReview: referenceCorrectionResult } : {}),
            ...(citationCorrectionResult ? { citationReview: citationCorrectionResult } : {}),
        });
        return true;
    }

    if (referenceCorrectionResult) {
        const refCount = referenceCorrectionResult.blocks?.filter(isReferenceSemanticBlock).length ?? 0;
        const refModifiedCount = countStructuredReviewChanges(referenceCorrectionResult);
        const refReflect = addStep(chain, {
            phase: 'reflect',
            label: 'Referencias revisadas',
            detail: refModifiedCount > 0
                ? `${refModifiedCount} bloque${refModifiedCount !== 1 ? 's' : ''} de referencia ajustado${refModifiedCount !== 1 ? 's' : ''}`
                : `${refCount} referencia${refCount !== 1 ? 's' : ''} revisada${refCount !== 1 ? 's' : ''} sin cambios pendientes`,
            outcome: 'ok',
        });
        await send({
            reasoning_step: refReflect,
            blocks: referenceCorrectionResult.blocks,
            explanation: appendVerificationLimitations(
                referenceCorrectionResult.explanation || `Referencias revisadas en formato ${styleProfile.label}.`,
                getCurrentPendingItems(),
            ),
            referenceReview: referenceCorrectionResult,
        });
        return true;
    }

    return false;
}
