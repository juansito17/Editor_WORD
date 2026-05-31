import { buildVerificationPendingItems } from '@/lib/chat-edit/reviewReportUtils';
import type { CitationStyle } from '@/lib/citationStyle';
import {
    buildToolExecutionPendingItems,
    type ToolExecutionRecord,
} from '@/lib/chat-edit/toolExecutionTracker';

export function buildCurrentPendingItems(params: {
    toolExecutionRecords: ToolExecutionRecord[];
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
    return [
        ...buildToolExecutionPendingItems(params.toolExecutionRecords),
        ...buildVerificationPendingItems({
            referenceCount: params.referenceCount,
            fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
            referenceCorrectionRequested: params.referenceCorrectionRequested,
            referenceCorrectionDone: params.referenceCorrectionDone,
            correctInTextCitationRequested: params.correctInTextCitationRequested,
            citationCorrectionDone: params.citationCorrectionDone,
            auditInTextCitationRequested: params.auditInTextCitationRequested,
            citationAuditDone: params.citationAuditDone,
            citationStyle: params.citationStyle,
        }),
    ];
}
