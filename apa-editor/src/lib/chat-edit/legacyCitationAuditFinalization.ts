import { addStep } from '@/lib/thinkingChain';
import type { ThinkingChain } from '@/lib/thinkingChain';
import type { EditScope } from '@/lib/prompts';
import {
    buildCitationAuditEditorContext,
    getCitationAuditCounts,
} from './reviewReportUtils';
import { appendLegacySystemContext } from './toolExecutionTracker';

export async function handleLegacyUnresolvedCitationAudit(params: {
    citationAuditResult: unknown;
    toolContextStr: string;
    chain: ThinkingChain;
    send: (data: Record<string, unknown>) => Promise<void>;
    sectionInfo: unknown;
    editScope: EditScope;
    info: (message: string) => void;
}): Promise<{
    hasUnresolvedCitationAudit: boolean;
    toolContextStr: string;
    editScope: EditScope;
    sectionInfo: unknown;
}> {
    const finalCitationAuditCounts = getCitationAuditCounts(params.citationAuditResult as any);
    const hasUnresolvedCitationAudit = finalCitationAuditCounts.unmatched > 0 || finalCitationAuditCounts.issues > 0;
    if (!hasUnresolvedCitationAudit || !params.citationAuditResult) {
        return {
            hasUnresolvedCitationAudit,
            toolContextStr: params.toolContextStr,
            editScope: params.editScope,
            sectionInfo: params.sectionInfo,
        };
    }

    const auditEditorContext = buildCitationAuditEditorContext(params.citationAuditResult as any);
    const toolContextStr = appendLegacySystemContext({
        toolContextStr: params.toolContextStr,
        message: auditEditorContext,
        guardReason: 'citation-audit-pending',
    });
    const pendingAuditStep = addStep(params.chain, {
        phase: 'reflect',
        label: 'Pendientes de citas detectados',
        detail: `${finalCitationAuditCounts.unmatched} cita${finalCitationAuditCounts.unmatched !== 1 ? 's' : ''} sin correspondencia exacta`,
        outcome: 'partial',
    });
    await params.send({ reasoning_step: pendingAuditStep });

    if (params.sectionInfo) {
        params.info(`[scope] Expandiendo editScope de "${params.editScope}" a "full" por ${finalCitationAuditCounts.unmatched} citas huerfanas`);
        return {
            hasUnresolvedCitationAudit,
            toolContextStr,
            editScope: 'full',
            sectionInfo: null,
        };
    }

    return {
        hasUnresolvedCitationAudit,
        toolContextStr,
        editScope: params.editScope,
        sectionInfo: params.sectionInfo,
    };
}
