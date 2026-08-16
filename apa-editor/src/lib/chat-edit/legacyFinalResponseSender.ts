import { appendVerificationLimitations } from './reviewReportUtils';
import { formatReviewReportForChat } from './responseFormatting';
import { normalizeBlocksSpacing, normalizeSpacing } from '@/lib/document-ops/applyOps';

export async function sendLegacyFinalResponse(params: {
    provider: string;
    parsed: Record<string, any>;
    finalBlocks: any[] | null;
    explanation: string;
    pendingVerificationItems: string[];
    reviewOnly: boolean;
    opsWarnings: string[];
    send: (data: object) => Promise<void>;
}): Promise<void> {
    const resolvedCommentIds: string[] = Array.isArray(params.parsed.resolved_comment_ids)
        ? params.parsed.resolved_comment_ids.filter((value: unknown) => typeof value === 'string')
        : [];

    const newComments: Array<{ text: string; blockIndices: number[]; selection: string }> =
        Array.isArray(params.parsed.new_comments)
            ? params.parsed.new_comments.filter((comment: unknown) => comment && typeof comment === 'object')
            : [];

    const editedComments: Array<{ id: string; text: string }> =
        Array.isArray(params.parsed.edited_comments)
            ? params.parsed.edited_comments.filter((comment: any) =>
                comment
                && typeof comment === 'object'
                && typeof comment.id === 'string'
                && typeof comment.text === 'string',
            )
            : [];

    const warningsSuffix = params.opsWarnings.length > 0
        ? `\n\n⚠️ Ops no aplicadas. Si son correcciones de citas, referencias o palabras pegadas, usa las herramientas especializadas (correct_in_text_citations, correct_references, fix_merged_words) en lugar de ops manuales. Si es otro tipo de cambio, usa search_document para localizar los bloques correctos:\n${params.opsWarnings.map(warning => `- ${warning}`).join('\n')}`
        : '';
    const finalExplanation = params.reviewOnly
        ? formatReviewReportForChat(normalizeSpacing(appendVerificationLimitations(params.explanation, params.pendingVerificationItems)))
        : normalizeSpacing(appendVerificationLimitations(params.explanation, params.pendingVerificationItems));

    await params.send({
        blocks: params.finalBlocks ? normalizeBlocksSpacing(params.finalBlocks, params.provider) : null,
        explanation: finalExplanation + warningsSuffix,
        ...(resolvedCommentIds.length > 0 ? { resolvedCommentIds } : {}),
        ...(newComments.length > 0 ? { newComments } : {}),
        ...(editedComments.length > 0 ? { editedComments } : {}),
        ...(params.opsWarnings.length > 0 ? { opsWarnings: params.opsWarnings } : {}),
    });
}
