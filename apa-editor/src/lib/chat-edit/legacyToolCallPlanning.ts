import { guardAggregateToolContext } from './toolResultGuards';
import { buildPlannerLoopProgressNote } from './documentContextUtils';
import { buildToolPlanOptions, planToolCalls } from './toolPlanningOrchestrator';
import { reconcileToolPlanWithAi } from './toolPlanReconciliation';
import { trimCoveredReferenceRangeCallsForTest, dedupeSameRoundToolCallsForTest } from './referenceToolCallFilters';
import {
    addNextReferenceBatchIfNeeded,
    deferReferenceVerificationDuringGrepSearch,
    deferFinalCorrectionsUntilReferenceBatchesComplete,
    dropCoveredReadBlocks,
    dropReadBlocksWhenSearchDocumentPlanned,
    filterAlreadyExecutedLegacyCalls,
    reconcileInTextCitationToolCalls,
    reconcileLongFormPlanningToolCall,
    sortLegacyToolCalls,
} from './legacyToolPlanningRules';
import { appendLegacySystemContext, buildToolExecutionKey, hasRunnableEditOps } from './toolExecutionTracker';
import type { ToolCall } from './plannerToolDeclarations';
import type { ProviderGenerationConfig } from './providerGeneration';
import type { EditScope } from '@/lib/prompts';
import type { CitationStyle } from '@/lib/citationStyle';

export async function planLegacyToolCallsForRound(params: {
    loopCount: number;
    dynamicMaxLoops: number;
    toolContextStr: string;
    executedToolNames: string[];
    documentReadRanges: Set<string>;
    cumulativePlannerOps: unknown[];
    recommendedNextReferenceIndex: number;
    providerGenerationConfig: ProviderGenerationConfig;
    effectiveApiKey?: string;
    bodyApiKey?: string;
    citationStyle: CitationStyle;
    memoryContext: string;
    docHeadings: string[];
    blockCount?: number;
    codexManagedWebSearchEnabled: boolean;
    disableEnrichment: boolean;
    skills: unknown[];
    sessionId?: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    intentMessage: string;
    selectedText: string;
    docTitle?: string;
    hasReferenceBlocks: boolean;
    hasDocument: boolean;
    editScope: EditScope;
    availablePlannerToolNames: Set<string>;
    callModelForSummary: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>;
    executedToolKeys: Set<string>;
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    fetchedBlockIndices: Set<number>;
    auditInTextCitationRequested: boolean;
    citationAuditResult: unknown;
    referenceCorrectionRequested: boolean;
    referenceCorrectionResult: unknown;
    inTextCitationValidationRequested: boolean;
    correctInTextCitationRequested: boolean;
    citationCorrectionResult: unknown;
    longFormToolApplied: boolean;
    aiLongFormPlan: unknown;
    topic: string;
    info: (...args: unknown[]) => void;
}): Promise<{
    callsToRun: ToolCall[];
    toolContextStr: string;
    plannerOptions: ReturnType<typeof buildToolPlanOptions>;
    referenceCorrectionRequested: boolean;
    inTextCitationValidationRequested: boolean;
    correctInTextCitationRequested: boolean;
    auditInTextCitationRequested: boolean;
}> {
    let toolContextStr = params.toolContextStr;
    let referenceCorrectionRequested = params.referenceCorrectionRequested;
    let inTextCitationValidationRequested = params.inTextCitationValidationRequested;
    let correctInTextCitationRequested = params.correctInTextCitationRequested;
    let auditInTextCitationRequested = params.auditInTextCitationRequested;

    const loopProgressNote = buildPlannerLoopProgressNote({
        loopCount: params.loopCount,
        dynamicMaxLoops: params.dynamicMaxLoops,
        toolContextLength: toolContextStr.length,
        executedToolNames: params.executedToolNames,
        documentReadRanges: params.documentReadRanges,
        hasPendingEditAfterResearch: params.cumulativePlannerOps.length === 0
            && !params.executedToolNames.includes('edit_document')
            && params.executedToolNames.some(name => ['verify_reference_content_APA7', 'fetch_batch_references', 'web_fetch'].includes(name)),
        recommendedNextReferenceIndex: params.recommendedNextReferenceIndex,
    });
    const plannerToolContext = guardAggregateToolContext(toolContextStr + loopProgressNote, 'planner');
    const plannerOptions = buildToolPlanOptions({
        providerGenerationConfig: params.providerGenerationConfig,
        effectiveApiKey: params.effectiveApiKey,
        bodyApiKey: params.bodyApiKey,
        citationStyle: params.citationStyle,
        memoryContext: params.memoryContext,
        executedToolNames: params.executedToolNames,
        docHeadings: params.docHeadings,
        blockCount: params.blockCount,
        codexManagedWebSearchEnabled: params.codexManagedWebSearchEnabled,
        disableEnrichment: params.disableEnrichment,
        skills: params.skills as any,
        sessionId: params.sessionId,
        history: params.history,
    });
    const plannedToolCalls = await planToolCalls(
        params.intentMessage,
        params.selectedText,
        params.docTitle ?? '',
        plannerOptions,
        plannerToolContext,
    );

    const currentToolCalls = await reconcileToolPlanWithAi({
        message: params.intentMessage,
        plannedCalls: plannedToolCalls,
        hasReferenceBlocks: params.hasReferenceBlocks,
        hasDocument: params.hasDocument,
        editScope: params.editScope,
        citationStyle: params.citationStyle,
        availableToolNames: params.availablePlannerToolNames,
        callModel: params.callModelForSummary,
    });

    let callsToRun = filterAlreadyExecutedLegacyCalls(
        currentToolCalls,
        params.executedToolNames,
        params.executedToolKeys,
        buildToolExecutionKey,
    );
    callsToRun = trimCoveredReferenceRangeCallsForTest(callsToRun, params.referenceCount, params.fetchedReferenceEndIndex);
    callsToRun = dedupeSameRoundToolCallsForTest(callsToRun);

    const hasAuditThisRound = callsToRun.some(call => call.name === 'audit_in_text_citations')
        || (currentToolCalls ?? []).some(call => call.name === 'audit_in_text_citations');
    const auditAlreadyRan = auditInTextCitationRequested && params.citationAuditResult;
    if (!hasAuditThisRound && !auditAlreadyRan) {
        callsToRun = callsToRun.filter(call => call.name !== 'correct_references' && call.name !== 'correct_in_text_citations');
    }

    if (callsToRun.some(call => call.name === 'correct_references')) {
        referenceCorrectionRequested = true;
    }
    if (callsToRun.some(call => call.name === 'correct_in_text_citations' || call.name === 'audit_in_text_citations')) {
        inTextCitationValidationRequested = true;
    }
    if (callsToRun.some(call => call.name === 'correct_in_text_citations')) {
        correctInTextCitationRequested = true;
    }
    if ((currentToolCalls ?? []).some(call => call.name === 'audit_in_text_citations')) {
        auditInTextCitationRequested = true;
    }

    const searchDocumentReadBlocksFilter = dropReadBlocksWhenSearchDocumentPlanned(callsToRun);
    if (searchDocumentReadBlocksFilter.dropped) {
        callsToRun = searchDocumentReadBlocksFilter.calls;
        params.info('[loop] Descartando read_blocks de la misma ronda que search_document - se re-planificaran con el indice exacto');
    }

    const deferredReferenceVerification = deferReferenceVerificationDuringGrepSearch(callsToRun);
    if (deferredReferenceVerification.deferred) {
        callsToRun = deferredReferenceVerification.calls;
        params.info('[loop] Pospuesto verify_reference_content_APA7 para evitar adivinanza de indices');
        toolContextStr = appendLegacySystemContext({
            toolContextStr,
            message: '[SISTEMA]: Se ejecuto grep_search pero se descarto tu llamada a verify_reference_content_APA7 en esta ronda. Debes analizar primero los resultados de la busqueda para obtener el numero de indice y luego llamarlo.',
            guardReason: 'planner-filter',
        });
    }

    const coveredReadBlocksFilter = dropCoveredReadBlocks(callsToRun, params.fetchedBlockIndices);
    callsToRun = coveredReadBlocksFilter.calls;
    for (const range of coveredReadBlocksFilter.droppedRanges) {
        params.info(`[loop] Descartando read_blocks(${range}) - todos los indices ya leidos`);
    }

    const nextReferenceBatch = addNextReferenceBatchIfNeeded({
        calls: callsToRun,
        referenceCount: params.referenceCount,
        fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
        availableToolNames: params.availablePlannerToolNames,
    });
    callsToRun = nextReferenceBatch.calls;

    const referenceBatchDeferral = deferFinalCorrectionsUntilReferenceBatchesComplete({
        calls: callsToRun,
        referenceCount: params.referenceCount,
        fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
    });
    callsToRun = referenceBatchDeferral.calls;
    if (referenceBatchDeferral.deferredCorrections) {
        params.info(`[loop] Posponiendo correcciones finales hasta completar lotes de referencias (${referenceBatchDeferral.plannedReferenceFetchEnd}/${params.referenceCount})`);
    }

    if (
        referenceCorrectionRequested
        && referenceBatchDeferral.referenceBatchWorkActive
        && params.fetchedReferenceEndIndex >= params.referenceCount
        && !params.referenceCorrectionResult
        && params.availablePlannerToolNames.has('correct_references')
        && !callsToRun.some(call => call.name === 'correct_references')
        && !params.executedToolNames.includes('correct_references')
    ) {
        callsToRun.push({ name: 'correct_references', args: {} });
    }

    const inTextCitationCalls = reconcileInTextCitationToolCalls({
        calls: callsToRun,
        inTextCitationValidationRequested,
        referenceCorrectionRequested,
        referenceCorrectionDone: Boolean(params.referenceCorrectionResult),
        correctInTextCitationRequested,
        auditInTextCitationRequested,
        citationCorrectionDone: Boolean(params.citationCorrectionResult),
        citationAuditResult: params.citationAuditResult as any,
        availableToolNames: params.availablePlannerToolNames,
        executedToolNames: params.executedToolNames,
    });
    callsToRun = inTextCitationCalls.calls;
    correctInTextCitationRequested = inTextCitationCalls.correctInTextCitationRequested;
    if (inTextCitationCalls.forcedCorrection) {
        params.info('[loop] Auditoria encontro issues - agregando correct_in_text_citations');
    }

    callsToRun = sortLegacyToolCalls(callsToRun);
    const beforeDroppingEmptyEdits = callsToRun.length;
    callsToRun = callsToRun.filter(hasRunnableEditOps);
    if (callsToRun.length !== beforeDroppingEmptyEdits) {
        params.info('[loop] Descartando edit_document sin ops ejecutables');
    }

    const longFormPlanning = reconcileLongFormPlanningToolCall({
        calls: callsToRun,
        longFormToolApplied: params.longFormToolApplied,
        aiLongFormPlan: params.aiLongFormPlan as any,
        topic: params.topic,
    });
    callsToRun = longFormPlanning.calls;
    if (longFormPlanning.blocked) {
        params.info('[longform] Removiendo plan_long_form_writing del turno actual porque hay recopilacion de datos activa.');
        toolContextStr = appendLegacySystemContext({
            toolContextStr,
            message: '[SISTEMA]: La herramienta plan_long_form_writing fue bloqueada temporalmente en este turno para asegurar que termines la investigacion primero. Continua con web_search o read_blocks.',
            guardReason: 'longform-blocked',
        });
    }

    return {
        callsToRun,
        toolContextStr,
        plannerOptions,
        referenceCorrectionRequested,
        inTextCitationValidationRequested,
        correctInTextCitationRequested,
        auditInTextCitationRequested,
    };
}
