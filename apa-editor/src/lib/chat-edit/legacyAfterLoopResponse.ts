import { addStep, type ThinkingChain } from '@/lib/thinkingChain';
import type { EditScope, SectionInfo, AgentRole } from '@/lib/prompts';
import type { CitationStyle } from '@/lib/citationStyle';
import { isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';
import { buildCommentResolutionContext } from './routeHttpUtils';
import { buildCumulativePlannerOpsExplanation } from './plannerRuntimeUtils';
import { prepareLegacyPostLoopState } from './legacyPostLoopPreparation';
import { runLegacyFinalGeneration } from './legacyFinalGeneration';
import type { ToolExecutionRecord } from './toolExecutionTracker';

export async function runLegacyAfterLoopResponse(params: {
    disableEnrichment: boolean;
    webContext: string;
    hasDocument: boolean;
    toolContextStr: string;
    intentMessage: string;
    blocks: any[] | null | undefined;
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
    cumulativePlannerOps: any[];
    skillContext: string;
    message: string;
    solvingComment: unknown;
    relatedComments: unknown;
    provider: string;
    complexity: any;
    verifyContext: string;
    doiContext: string;
    longFormContext: string;
    effectiveMessage: string;
    selectionContext?: { blockIndices: number[]; selectedText: string };
    focalIndices: Set<number>;
    documentToolContext: string;
    referenceContentContext: string;
    reviewOnly: boolean;
    planOnly: boolean;
    loopExitReason: string | null;
    executedToolNames: string[];
    getReferenceCorrectionResult?: () => any;
    recentHistory: Array<{ role: string; content: string }>;
    chatImages: any[];
    claudeCodeSessionId?: string;
    codexSessionId?: string;
    codexTextVerbosity?: string;
    taskType: any;
    sessionId?: string;
    callModelForSummary: any;
    streaming: boolean;
    jsonrepair: any;
    citationStyle: CitationStyle;
    documentFormat?: DocumentFormat;
}): Promise<'returned' | 'completed'> {
    const postLoopState = await prepareLegacyPostLoopState({
        disableEnrichment: params.disableEnrichment,
        webContext: params.webContext,
        hasDocument: params.hasDocument,
        toolContextStr: params.toolContextStr,
        intentMessage: params.intentMessage,
        blocks: params.blocks ?? [],
        aiLongFormPlan: params.aiLongFormPlan,
        docTitle: params.docTitle,
        send: params.send,
        providerGenerationConfig: params.providerGenerationConfig,
        longFormDraftContext: params.longFormDraftContext,
        toolExecutionRecords: params.toolExecutionRecords,
        referenceCount: params.referenceCount,
        fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
        referenceCorrectionRequested: params.referenceCorrectionRequested,
        referenceCorrectionResult: params.referenceCorrectionResult,
        correctInTextCitationRequested: params.correctInTextCitationRequested,
        citationCorrectionResult: params.citationCorrectionResult,
        auditInTextCitationRequested: params.auditInTextCitationRequested,
        citationAuditResult: params.citationAuditResult,
        chain: params.chain,
        sectionInfo: params.sectionInfo,
        editScope: params.editScope,
        parentheticalCitationResult: params.parentheticalCitationResult,
        furSummary: params.furSummary,
        citationStyle: params.citationStyle,
        documentFormat: params.documentFormat,
        info: params.info,
        warn: params.warn,
    });
    if (postLoopState.shouldReturn) {
        return 'returned';
    }

    const webContext = postLoopState.webContext;
    const toolContextStr = postLoopState.toolContextStr;
    const longFormDraftContext = postLoopState.longFormDraftContext;
    const editScope = postLoopState.editScope;
    const sectionInfo = postLoopState.sectionInfo;
    const getCurrentPendingItems = postLoopState.getCurrentPendingItems;
    const focusedBlocks: any[] = sectionInfo ? sectionInfo.section : (params.blocks ?? []);
    const blocksJson = params.hasDocument ? JSON.stringify(focusedBlocks) : null;

    if (params.cumulativePlannerOps.length > 0) {
        params.info(`[bypass] cumulativePlannerOps=${params.cumulativePlannerOps.length} - saltando editor principal`);
        await params.send({ status: 'generating' });
        const reflectStep = addStep(params.chain, {
            phase: 'reflect',
            label: 'Finalizando edicion iterativa',
            detail: `Se aplicaron ${params.cumulativePlannerOps.length} operaciones progresivas.`,
            outcome: 'ok',
        });
        await params.send({ reasoning_step: reflectStep });
        await params.send({
            ops: params.cumulativePlannerOps,
            blocks: params.blocks,
            explanation: buildCumulativePlannerOpsExplanation(params.cumulativePlannerOps),
            selected_skill: 'Planificador_Incremental',
            memory_set: [],
            resolved_comment_ids: [],
        });
        return 'returned';
    }

    // The SRS has its own profile; the generic "writer" profile forbids adding structure.
    const agentRole: AgentRole = isSrsFormat(normalizeDocumentFormat(params.documentFormat, params.citationStyle)) ? 'Especialista_IEEE830' : 'writer';
    const commentContext = buildCommentResolutionContext(params.solvingComment as any, (params.relatedComments ?? []) as any);
    const finalGenerationResult = await runLegacyFinalGeneration({
        hasDocument: params.hasDocument,
        provider: params.provider,
        providerGenerationConfig: params.providerGenerationConfig,
        complexity: params.complexity,
        webContext,
        toolContextStr,
        verifyContext: params.verifyContext,
        doiContext: params.doiContext,
        skillContext: params.skillContext,
        longFormContext: params.longFormContext,
        longFormDraftContext,
        intentMessage: params.intentMessage,
        effectiveMessage: params.effectiveMessage,
        sectionInfo,
        editScope,
        blocksJson,
        blocks: params.blocks ?? [],
        agentRole,
        selectionContext: params.selectionContext,
        commentContext,
        focalIndices: params.focalIndices,
        documentToolContext: params.documentToolContext,
        referenceContentContext: params.referenceContentContext,
        reviewOnly: params.reviewOnly,
        planOnly: params.planOnly,
        loopExitReason: params.loopExitReason,
        toolExecutionRecords: params.toolExecutionRecords,
        executedToolNames: params.executedToolNames,
        referenceCorrectionResult: params.referenceCorrectionResult,
        citationCorrectionResult: params.citationCorrectionResult,
        citationAuditResult: params.citationAuditResult,
        referenceCount: params.referenceCount,
        fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
        getCurrentPendingItems,
        recentHistory: params.recentHistory,
        chatImages: params.chatImages,
        claudeCodeSessionId: params.claudeCodeSessionId,
        codexSessionId: params.codexSessionId,
        codexTextVerbosity: params.codexTextVerbosity,
        aiLongFormPlan: params.aiLongFormPlan,
        taskType: params.taskType,
        sessionId: params.sessionId,
        message: params.message,
        callModelForSummary: params.callModelForSummary,
        streaming: params.streaming,
        jsonrepair: params.jsonrepair,
        citationStyle: params.citationStyle,
        documentFormat: params.documentFormat,
        chain: params.chain,
        send: params.send,
        info: params.info,
        warn: params.warn,
    });
    return finalGenerationResult === 'returned' ? 'returned' : 'completed';
}
