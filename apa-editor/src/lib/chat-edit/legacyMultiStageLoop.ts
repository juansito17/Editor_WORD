import type { WebSearchBackend } from '@/lib/searchService';
import { addStep, type ThinkingChain } from '@/lib/thinkingChain';
import type { WebSearchModelId } from '@/lib/referenceTools';
import type { EditScope, SectionInfo } from '@/lib/prompts';
import type { ToolCall } from './plannerToolDeclarations';
import { appendLegacySystemContext, buildToolExecutionKey, type ToolExecutionRecord } from './toolExecutionTracker';
import { toToolProviderInput } from './providerGeneration';
import { buildNoToolsRetryHintWithAi } from './plannerRetryHint';
import { reconcileToolPlanWithAi } from './toolPlanReconciliation';
import { planToolCalls } from './toolPlanningOrchestrator';
import { executeTool } from './toolExecutor';
import { logToolCall } from './toolLogger';
import { planLegacyToolCallsForRound } from './legacyToolCallPlanning';
import { resolveLegacyNoToolsRetry } from './legacyNoToolsRetry';
import { evaluateLegacyLoopBeforeExecution } from './legacyLoopGuard';
import { buildLegacyInitialTaskPlanUpdate } from './legacyTaskPlan';
import { emitLegacyPlannedToolSteps } from './legacyPlannedSteps';
import { runLegacyToolExecutionRound } from './legacyToolExecutionRound';
import { runLegacyReferenceBatchContinuation } from './legacyReferenceBatchRunner';
import { resolveLegacyPostExecutionContinuation } from './legacyPostExecutionContinuation';
import { filterAlreadyExecutedLegacyCalls } from './legacyToolPlanningRules';
import { isTerminalLocalEditRound } from './plannerRuntimeUtils';
import { checkNoProgressWarning, recordToolCallResults } from '@/lib/loopDetection';
import { runCitationAuditWithAi, runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import { getSkillComplexity } from '@/lib/taskClassifier';
import type { CitationStyle } from '@/lib/citationStyle';
import type { DocumentFormat } from '@/lib/documentFormat';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

export async function runLegacyMultiStageLoop(params: {
    loopCount: number;
    dynamicMaxLoops: number;
    toolContextStr: string;
    executedToolNames: string[];
    documentReadRanges: Set<string>;
    cumulativePlannerOps: any[];
    recommendedNextReferenceIndex: number;
    providerGenerationConfig: any;
    effectiveApiKey?: string;
    bodyApiKey?: string;
    citationStyle: CitationStyle;
    documentFormat?: DocumentFormat;
    memoryContext: string;
    docHeadings: string[];
    blocks: any[] | null | undefined;
    codexManagedWebSearchEnabled: unknown;
    disableEnrichment: boolean;
    loadedSkills: unknown[];
    sessionId?: string;
    recentHistory: Array<{ role: string; content: string }>;
    intentMessage: string;
    selectedText: string;
    docTitle?: string;
    hasDocument: boolean;
    editScope: EditScope;
    availablePlannerToolNames: Set<string>;
    callModelForSummary: any;
    executedToolKeys: Set<string>;
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    fetchedBlockIndices: Set<number>;
    documentToolKeys: Set<string>;
    auditInTextCitationRequested: boolean;
    citationAuditResult: any;
    referenceCorrectionRequested: boolean;
    referenceCorrectionResult: any;
    inTextCitationValidationRequested: boolean;
    correctInTextCitationRequested: boolean;
    citationCorrectionResult: any;
    longFormToolApplied: boolean;
    aiLongFormPlan: any;
    chain: ThinkingChain;
    send: (data: object) => Promise<void>;
    taskType: string;
    complexity: any;
    toolExecutionRecords: ToolExecutionRecord[];
    toolExecutionByKey: Map<string, ToolExecutionRecord>;
    parentheticalCitationResult: any;
    furSummary: any;
    skillContext: string;
    documentToolContext: string;
    webContext: string;
    verifyContext: string;
    referenceContentContext: string;
    doiContext: string;
    longFormContext: string;
    activatedSkillRole: string | null;
    loopDetectionState: unknown;
    webSearchPrimaryModel?: WebSearchModelId;
    provider: string;
    webSearchBackend: WebSearchBackend;
    solvingComment: unknown;
    compressedComments: unknown;
    consecutiveEmptyRounds: number;
    maxConsecutiveEmptyRounds: number;
    citationCorrectionRetries: number;
    maxCitationCorrectionRetries: number;
    sectionInfo: SectionInfo | null;
    loopExitReason: string | null;
    info: (message: string) => void;
    warn: (...args: unknown[]) => void;
}): Promise<{
    loopCount: number;
    toolContextStr: string;
    referenceCorrectionRequested: boolean;
    inTextCitationValidationRequested: boolean;
    correctInTextCitationRequested: boolean;
    auditInTextCitationRequested: boolean;
    blocks: any[] | null | undefined;
    citationCorrectionResult: any;
    parentheticalCitationResult: any;
    citationAuditResult: any;
    furSummary: any;
    referenceCorrectionResult: any;
    skillContext: string;
    documentToolContext: string;
    webContext: string;
    verifyContext: string;
    referenceContentContext: string;
    doiContext: string;
    longFormContext: string;
    longFormToolApplied: boolean;
    activatedSkillRole: string | null;
    complexity: any;
    recommendedNextReferenceIndex: number;
    fetchedReferenceEndIndex: number;
    consecutiveEmptyRounds: number;
    editScope: EditScope;
    sectionInfo: SectionInfo | null;
    citationCorrectionRetries: number;
    loopExitReason: string | null;
}> {
    let {
        loopCount,
        toolContextStr,
        referenceCorrectionRequested,
        inTextCitationValidationRequested,
        correctInTextCitationRequested,
        auditInTextCitationRequested,
        blocks,
        citationCorrectionResult,
        parentheticalCitationResult,
        citationAuditResult,
        furSummary,
        referenceCorrectionResult,
        skillContext,
        documentToolContext,
        webContext,
        verifyContext,
        referenceContentContext,
        doiContext,
        longFormContext,
        longFormToolApplied,
        activatedSkillRole,
        complexity,
        recommendedNextReferenceIndex,
        fetchedReferenceEndIndex,
        consecutiveEmptyRounds,
        editScope,
        sectionInfo,
        citationCorrectionRetries,
        loopExitReason,
    } = params;

    while (loopCount < params.dynamicMaxLoops) {
        const plannedRound = await planLegacyToolCallsForRound({
            loopCount,
            dynamicMaxLoops: params.dynamicMaxLoops,
            toolContextStr,
            executedToolNames: params.executedToolNames,
            documentReadRanges: params.documentReadRanges,
            cumulativePlannerOps: params.cumulativePlannerOps,
            recommendedNextReferenceIndex,
            providerGenerationConfig: params.providerGenerationConfig,
            effectiveApiKey: params.effectiveApiKey,
            bodyApiKey: params.bodyApiKey,
            citationStyle: params.citationStyle,
            documentFormat: params.documentFormat,
            memoryContext: params.memoryContext,
            docHeadings: params.docHeadings,
            blockCount: blocks?.length,
            codexManagedWebSearchEnabled: Boolean(params.codexManagedWebSearchEnabled),
            disableEnrichment: params.disableEnrichment,
            skills: params.loadedSkills,
            sessionId: params.sessionId,
            history: params.recentHistory.map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
            intentMessage: params.intentMessage,
            selectedText: params.selectedText,
            docTitle: params.docTitle,
            hasReferenceBlocks: Array.isArray(blocks) && blocks.some(isReferenceSemanticBlock),
            hasDocument: params.hasDocument,
            editScope,
            availablePlannerToolNames: params.availablePlannerToolNames,
            callModelForSummary: params.callModelForSummary,
            executedToolKeys: params.executedToolKeys,
            referenceCount: params.referenceCount,
            fetchedReferenceEndIndex,
            fetchedBlockIndices: params.fetchedBlockIndices,
            auditInTextCitationRequested,
            citationAuditResult,
            referenceCorrectionRequested,
            referenceCorrectionResult,
            inTextCitationValidationRequested,
            correctInTextCitationRequested,
            citationCorrectionResult,
            longFormToolApplied,
            aiLongFormPlan: params.aiLongFormPlan,
            topic: params.docTitle || params.intentMessage,
            info: params.info as (...args: unknown[]) => void,
        });
        let callsToRun = plannedRound.callsToRun;
        toolContextStr = plannedRound.toolContextStr;
        referenceCorrectionRequested = plannedRound.referenceCorrectionRequested;
        inTextCitationValidationRequested = plannedRound.inTextCitationValidationRequested;
        correctInTextCitationRequested = plannedRound.correctInTextCitationRequested;
        auditInTextCitationRequested = plannedRound.auditInTextCitationRequested;
        params.info(`[loop] ${loopCount + 1}/${params.dynamicMaxLoops} final tools: [${callsToRun.map(c => c.name).join(', ') || 'none'}]`);

        const noToolsRetry = await resolveLegacyNoToolsRetry({
            callsToRun,
            loopCount,
            intentMessage: params.intentMessage,
            selectedText: params.selectedText,
            docTitle: params.docTitle ?? '',
            plannerOptions: plannedRound.plannerOptions,
            toolContextStr,
            hasDocument: params.hasDocument,
            blockCount: blocks?.length,
            availablePlannerToolNames: params.availablePlannerToolNames,
            callModelForSummary: params.callModelForSummary,
            hasReferenceBlocks: Array.isArray(blocks) && blocks.some(isReferenceSemanticBlock),
            editScope,
            executedToolNames: params.executedToolNames,
            executedToolKeys: params.executedToolKeys,
            buildToolExecutionKey,
            buildNoToolsRetryHintWithAi,
            planToolCalls,
            reconcileToolPlanWithAi,
            filterAlreadyExecutedLegacyCalls,
        });
        callsToRun = noToolsRetry.callsToRun;
        if (noToolsRetry.exitReason) {
            const doneStep = addStep(params.chain, { phase: 'plan', label: 'Contexto listo', detail: '', outcome: 'ok' });
            await params.send({ reasoning_step: doneStep });
            loopExitReason = noToolsRetry.exitReason;
            break;
        }

        const loopCheck = evaluateLegacyLoopBeforeExecution(params.loopDetectionState as any, callsToRun);
        if (loopCheck.shouldStop) {
            const loopWarnStep = addStep(params.chain, { phase: 'plan', label: 'Bucle detectado - generando respuesta', detail: loopCheck.message, outcome: 'partial' });
            await params.send({ thought: loopCheck.message, reasoning_step: loopWarnStep });
            toolContextStr = appendLegacySystemContext({
                toolContextStr,
                message: loopCheck.message,
                guardReason: loopCheck.guardReason ?? 'loop-detected',
            });
            loopExitReason = 'loop_detected';
            break;
        }
        if (loopCheck.shouldWarn) {
            toolContextStr = appendLegacySystemContext({
                toolContextStr,
                message: loopCheck.message,
                guardReason: loopCheck.guardReason ?? 'loop-warning',
            });
        }

        if (loopCount === 0) {
            const updatedPlan = buildLegacyInitialTaskPlanUpdate({
                callsToRun,
                loopCount,
                dynamicMaxLoops: params.dynamicMaxLoops,
                taskType: params.taskType as any,
                complexity,
                editScope,
                hasDocument: params.hasDocument,
            });
            await params.send({ task_plan: updatedPlan });
        }

        const plannedSteps = await emitLegacyPlannedToolSteps({
            callsToRun,
            chain: params.chain,
            loopNumber: loopCount + 1,
            toolExecutionRecords: params.toolExecutionRecords,
            toolExecutionByKey: params.toolExecutionByKey,
            send: params.send,
        });
        const executionRound = await runLegacyToolExecutionRound({
            callsToRun,
            loopNumber: loopCount + 1,
            chain: params.chain,
            plannedSteps,
            toolExecutionRecords: params.toolExecutionRecords,
            toolExecutionByKey: params.toolExecutionByKey,
            cumulativeOpsCount: params.cumulativePlannerOps.length,
            state: {
                blocks,
                toolContextStr,
                citationCorrectionResult,
                parentheticalCitationResult,
                citationAuditResult,
                furSummary,
                referenceCorrectionResult,
                skillContext,
                documentToolContext,
                webContext,
                verifyContext,
                referenceContentContext,
                doiContext,
                longFormContext,
                longFormToolApplied,
                activatedSkillRole,
                complexity,
                recommendedNextReferenceIndex,
                fetchedReferenceEndIndex,
                executedAny: false,
                rawOpsToAppend: [],
            },
            llmToolProviderInput: toToolProviderInput(params.providerGenerationConfig),
            intentMessage: params.intentMessage,
            effectiveApiKey: params.effectiveApiKey,
            disableEnrichment: params.disableEnrichment,
            solvingComment: params.solvingComment,
            compressedComments: params.compressedComments,
            referenceCount: params.referenceCount,
            documentToolKeys: params.documentToolKeys,
            documentReadRanges: params.documentReadRanges,
            fetchedBlockIndices: params.fetchedBlockIndices,
            executedToolNames: params.executedToolNames,
            executedToolKeys: params.executedToolKeys,
            loopDetectionState: params.loopDetectionState,
            webSearchPrimaryModel: params.webSearchPrimaryModel,
            docTitle: params.docTitle,
            provider: params.provider,
            codexManagedWebSearchEnabled: Boolean(params.codexManagedWebSearchEnabled),
            sessionId: params.sessionId,
            webSearchBackend: params.webSearchBackend,
            zaiApiKey: params.providerGenerationConfig.zaiSearchApiKey,
            alternativeSearchApiKey: params.providerGenerationConfig.alternativeSearchApiKey,
            citationStyle: params.citationStyle,
            send: params.send,
            executeTool,
            runCitationCorrectionWithAi,
            runCitationAuditWithAi,
            runReferenceCorrectionWithAi,
            recordToolCallResults,
            getSkillComplexity,
            warn: params.warn,
            info: params.info as (...args: unknown[]) => void,
        });
        blocks = executionRound.blocks;
        toolContextStr = executionRound.toolContextStr;
        citationCorrectionResult = executionRound.citationCorrectionResult;
        parentheticalCitationResult = executionRound.parentheticalCitationResult;
        citationAuditResult = executionRound.citationAuditResult;
        furSummary = executionRound.furSummary;
        referenceCorrectionResult = executionRound.referenceCorrectionResult;
        skillContext = executionRound.skillContext;
        documentToolContext = executionRound.documentToolContext;
        webContext = executionRound.webContext;
        verifyContext = executionRound.verifyContext;
        referenceContentContext = executionRound.referenceContentContext;
        doiContext = executionRound.doiContext;
        longFormContext = executionRound.longFormContext;
        longFormToolApplied = executionRound.longFormToolApplied;
        activatedSkillRole = executionRound.activatedSkillRole ?? null;
        complexity = executionRound.complexity;
        recommendedNextReferenceIndex = executionRound.recommendedNextReferenceIndex;
        fetchedReferenceEndIndex = executionRound.fetchedReferenceEndIndex;
        const executedAny = executionRound.executedAny;
        params.cumulativePlannerOps.push(...executionRound.rawOpsToAppend);

        const referenceBatchContinuation = await runLegacyReferenceBatchContinuation({
            referenceCount: params.referenceCount,
            fetchedReferenceEndIndex,
            loopCount,
            dynamicMaxLoops: params.dynamicMaxLoops,
            availablePlannerToolNames: params.availablePlannerToolNames,
            progress: { recommendedNextReferenceIndex, fetchedReferenceEndIndex },
            referenceContentContext,
            logToolCall,
            info: params.info as (...args: unknown[]) => void,
            execute: call => executeTool(
                call,
                blocks ?? [],
                params.effectiveApiKey,
                params.webSearchPrimaryModel,
                params.send,
                params.intentMessage,
                params.docTitle,
                params.chain,
                params.disableEnrichment,
                {
                    provider: params.provider,
                    codexManagedWebSearchEnabled: Boolean(params.codexManagedWebSearchEnabled),
                    sessionId: params.sessionId,
                    webSearchBackend: params.webSearchBackend,
                    zaiApiKey: params.providerGenerationConfig.zaiSearchApiKey,
                    alternativeSearchApiKey: params.providerGenerationConfig.alternativeSearchApiKey,
                    citationStyle: params.citationStyle,
                    documentFormat: params.documentFormat,
                    providerGenerationConfig: params.providerGenerationConfig,
                },
            ),
        });
        if (referenceBatchContinuation.shouldContinue) {
            referenceContentContext = referenceBatchContinuation.referenceContentContext;
            ({ recommendedNextReferenceIndex, fetchedReferenceEndIndex } = referenceBatchContinuation.progress);
            consecutiveEmptyRounds = 0;
            loopCount++;
            continue;
        }

        const postExecutionContinuation = await resolveLegacyPostExecutionContinuation({
            referenceCorrectionRequested,
            fetchedReferenceEndIndex,
            referenceCount: params.referenceCount,
            referenceCorrectionResult,
            loopCount,
            dynamicMaxLoops: params.dynamicMaxLoops,
            inTextCitationValidationRequested,
            correctInTextCitationRequested,
            citationCorrectionResult,
            auditInTextCitationRequested,
            citationAuditResult,
            consecutiveEmptyRounds,
            maxConsecutiveEmptyRounds: params.maxConsecutiveEmptyRounds,
            checkNoProgressWarning,
            loopDetectionState: params.loopDetectionState,
            toolContextStr,
            send: params.send,
            parentheticalCitationResult,
            citationCorrectionRetries,
            maxCitationCorrectionRetries: params.maxCitationCorrectionRetries,
            sectionInfo,
            editScope,
            executedAny,
            callsToRun,
            cumulativePlannerOps: params.cumulativePlannerOps,
            isTerminalLocalEditRound,
            info: params.info as (...args: unknown[]) => void,
        });
        toolContextStr = postExecutionContinuation.toolContextStr;
        consecutiveEmptyRounds = postExecutionContinuation.consecutiveEmptyRounds;
        loopCount = postExecutionContinuation.loopCount;
        editScope = postExecutionContinuation.editScope;
        sectionInfo = postExecutionContinuation.sectionInfo;
        citationCorrectionRetries = postExecutionContinuation.citationCorrectionRetries;
        citationCorrectionResult = postExecutionContinuation.citationCorrectionResult;
        if (postExecutionContinuation.loopExitReason) loopExitReason = postExecutionContinuation.loopExitReason;
        if (postExecutionContinuation.action === 'continue') continue;
        if (postExecutionContinuation.action === 'break') break;
        loopCount++;
    }

    return {
        loopCount,
        toolContextStr,
        referenceCorrectionRequested,
        inTextCitationValidationRequested,
        correctInTextCitationRequested,
        auditInTextCitationRequested,
        blocks,
        citationCorrectionResult,
        parentheticalCitationResult,
        citationAuditResult,
        furSummary,
        referenceCorrectionResult,
        skillContext,
        documentToolContext,
        webContext,
        verifyContext,
        referenceContentContext,
        doiContext,
        longFormContext,
        longFormToolApplied,
        activatedSkillRole,
        complexity,
        recommendedNextReferenceIndex,
        fetchedReferenceEndIndex,
        consecutiveEmptyRounds,
        editScope,
        sectionInfo,
        citationCorrectionRetries,
        loopExitReason,
    };
}
