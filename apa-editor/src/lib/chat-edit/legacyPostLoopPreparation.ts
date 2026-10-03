import type { ThinkingChain } from '@/lib/thinkingChain';
import type { EditScope, SectionInfo } from '@/lib/prompts';
import type { CitationStyle } from '@/lib/citationStyle';
import type { DocumentFormat } from '@/lib/documentFormat';
import { buildPublicReferenceLookupContext } from './referenceLookupContext';
import { buildLongFormDraftContext, runLongFormSubagents } from './longFormRunner';
import { buildCurrentPendingItems } from './pendingItems';
import { handleLegacyUnresolvedCitationAudit } from './legacyCitationAuditFinalization';
import { sendReviewShortcutResponse } from './reviewShortcutResponses';
import type { ToolExecutionRecord } from './toolExecutionTracker';

export async function prepareLegacyPostLoopState(params: {
    disableEnrichment: boolean;
    webContext: string;
    hasDocument: boolean;
    toolContextStr: string;
    intentMessage: string;
    blocks: any[];
    aiLongFormPlan: any;
    docTitle?: string;
    send: (data: object) => Promise<void>;
    providerGenerationConfig: any;
    longFormDraftContext: string;
    toolExecutionRecords: ToolExecutionRecord[];
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    referenceCorrectionRequested: boolean;
    referenceCorrectionResult: any;
    correctInTextCitationRequested: boolean;
    citationCorrectionResult: any;
    auditInTextCitationRequested: boolean;
    citationAuditResult: any;
    chain: ThinkingChain;
    sectionInfo: SectionInfo | null;
    editScope: EditScope;
    parentheticalCitationResult: any;
    furSummary: any;
    info: (message: string) => void;
    warn: (...args: unknown[]) => void;
    citationStyle: CitationStyle;
    documentFormat?: DocumentFormat;
}): Promise<{
    shouldReturn: boolean;
    webContext: string;
    toolContextStr: string;
    longFormDraftContext: string;
    editScope: EditScope;
    sectionInfo: SectionInfo | null;
    getCurrentPendingItems: () => any[];
}> {
    let webContext = params.webContext;
    let toolContextStr = params.toolContextStr;
    let longFormDraftContext = params.longFormDraftContext;
    let editScope = params.editScope;
    let sectionInfo = params.sectionInfo;

    if (!params.disableEnrichment && !webContext && params.hasDocument && toolContextStr.includes('correct_references')) {
        try {
            const publicLookupContext = await buildPublicReferenceLookupContext(params.intentMessage, params.blocks ?? []);
            if (publicLookupContext) {
                webContext = publicLookupContext;
            }
        } catch (publicLookupErr) {
            params.warn('public reference lookup failed, continuing without:', publicLookupErr);
        }
    }

    if (params.aiLongFormPlan) {
        const longFormSubagentResult = await runLongFormSubagents({
            plan: params.aiLongFormPlan,
            userMessage: params.intentMessage,
            docTitle: params.docTitle,
            toolContextStr,
            citationStyle: params.citationStyle,
            documentFormat: params.documentFormat,
            send: params.send,
            ...params.providerGenerationConfig,
        });

        longFormDraftContext = buildLongFormDraftContext(longFormSubagentResult, params.documentFormat);
    }

    const getCurrentPendingItems = () => buildCurrentPendingItems({
        toolExecutionRecords: params.toolExecutionRecords,
        referenceCount: params.referenceCount,
        fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
        referenceCorrectionRequested: params.referenceCorrectionRequested,
        referenceCorrectionDone: Boolean(params.referenceCorrectionResult),
        correctInTextCitationRequested: params.correctInTextCitationRequested,
        citationCorrectionDone: Boolean(params.citationCorrectionResult),
        auditInTextCitationRequested: params.auditInTextCitationRequested,
        citationAuditDone: Boolean(params.citationAuditResult),
        citationStyle: params.citationStyle,
    });

    const unresolvedCitationAudit = await handleLegacyUnresolvedCitationAudit({
        citationAuditResult: params.citationAuditResult,
        toolContextStr,
        chain: params.chain,
        send: params.send,
        sectionInfo,
        editScope,
        info: params.info,
    });
    const hasUnresolvedCitationAudit = unresolvedCitationAudit.hasUnresolvedCitationAudit;
    toolContextStr = unresolvedCitationAudit.toolContextStr;
    editScope = unresolvedCitationAudit.editScope;
    sectionInfo = unresolvedCitationAudit.sectionInfo as SectionInfo | null;

    const shouldReturn = await sendReviewShortcutResponse({
        parentheticalCitationResult: params.parentheticalCitationResult,
        citationCorrectionResult: params.citationCorrectionResult,
        citationAuditResult: params.citationAuditResult,
        hasUnresolvedCitationAudit,
        referenceCorrectionResult: params.referenceCorrectionResult,
        furSummary: params.furSummary,
        blocks: params.blocks,
        chain: params.chain,
        send: params.send,
        getCurrentPendingItems,
        citationStyle: params.citationStyle,
    });

    return {
        shouldReturn,
        webContext,
        toolContextStr,
        longFormDraftContext,
        editScope,
        sectionInfo,
        getCurrentPendingItems,
    };
}
