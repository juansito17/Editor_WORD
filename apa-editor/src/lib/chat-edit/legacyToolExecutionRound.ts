import { addStep, type ReasoningStep, type ThinkingChain } from '@/lib/thinkingChain';
import type { WebSearchModelId } from '@/lib/referenceTools';
import type { TaskComplexity } from '@/lib/taskClassifier';
import type { ToolCall } from './plannerToolDeclarations';
import { handleLegacyResolveCommentsTool } from './legacyCommentResolution';
import { handleLegacyEditDocumentTool } from './legacyEditDocumentHandler';
import {
    handleLegacyAuditInTextCitationsTool,
    handleLegacyCorrectInTextCitationsTool,
    handleLegacyCorrectReferencesTool,
    handleLegacyFindUnusedReferencesTool,
    handleLegacyParentheticalCitationTool,
} from './legacyCitationToolHandlers';
import {
    handleLegacyEmptyToolResult,
    handleLegacyGenericToolError,
    handleLegacyGenericToolResult,
    type LegacyGenericToolContexts,
    type LegacyReferenceProgress,
} from './legacyGenericToolResult';
import { markLegacyPlannedStepRunning } from './legacyPlannedStep';
import { markLegacyPlannedToolStep } from './legacyPlannedSteps';
import type { ToolExecutionRecord } from './toolExecutionTracker';
import { getCitationStyleProfile, type CitationStyle } from '@/lib/citationStyle';

type LegacyToolExecutionRoundState = {
    blocks: any[] | null | undefined;
    toolContextStr: string;
    citationCorrectionResult: any;
    parentheticalCitationResult: any;
    citationAuditResult: any;
    furSummary: { deletedCount: number; total: number; details: string[] } | null;
    referenceCorrectionResult: any;
    skillContext: string;
    documentToolContext: string;
    webContext: string;
    verifyContext: string;
    referenceContentContext: string;
    doiContext: string;
    longFormContext: string;
    longFormToolApplied: boolean;
    activatedSkillRole: string | null | undefined;
    complexity: TaskComplexity;
    recommendedNextReferenceIndex: number;
    fetchedReferenceEndIndex: number;
    executedAny: boolean;
    rawOpsToAppend: any[];
};

export async function runLegacyToolExecutionRound(params: {
    callsToRun: ToolCall[];
    loopNumber: number;
    chain: ThinkingChain;
    plannedSteps: Map<object, ReasoningStep>;
    toolExecutionRecords: ToolExecutionRecord[];
    toolExecutionByKey: Map<string, ToolExecutionRecord>;
    state: LegacyToolExecutionRoundState;
    cumulativeOpsCount: number;
    llmToolProviderInput: Record<string, unknown>;
    intentMessage: string;
    effectiveApiKey?: string;
    disableEnrichment: boolean;
    solvingComment: unknown;
    compressedComments: unknown;
    referenceCount: number;
    documentToolKeys: Set<string>;
    documentReadRanges: Set<string>;
    fetchedBlockIndices: Set<number>;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    loopDetectionState: unknown;
    webSearchPrimaryModel?: WebSearchModelId;
    docTitle?: string;
    provider: string;
    codexManagedWebSearchEnabled: boolean;
    sessionId?: string;
    webSearchBackend: 'zai' | 'auto';
    zaiApiKey?: string;
    citationStyle: CitationStyle;
    send: (data: object) => Promise<void>;
    executeTool: (
        call: ToolCall,
        blocks: any[],
        apiKey: string | undefined,
        webSearchPrimaryModel: WebSearchModelId | undefined,
        send: (data: object) => Promise<void>,
        userMessage?: string,
        docTitle?: string,
        chain?: ThinkingChain,
        disableEnrichment?: boolean,
        options?: Record<string, unknown>,
    ) => Promise<string | null | undefined>;
    runCitationCorrectionWithAi: (params: any) => Promise<any>;
    runCitationAuditWithAi: (params: any) => Promise<any>;
    runReferenceCorrectionWithAi: (params: any) => Promise<any>;
    recordToolCallResults: (state: any, calls: ToolCall[], results: string[]) => void;
    getSkillComplexity: (role: string) => TaskComplexity | undefined;
    warn: (message: string) => void;
    info: (message: string) => void;
}): Promise<LegacyToolExecutionRoundState> {
    const state: LegacyToolExecutionRoundState = {
        ...params.state,
        rawOpsToAppend: [],
        executedAny: false,
    };

    const markStep = async (callRef: object, status: 'running' | 'completed') => {
        await markLegacyPlannedToolStep({
            callRef,
            status,
            loopNumber: params.loopNumber,
            plannedSteps: params.plannedSteps,
            toolExecutionRecords: params.toolExecutionRecords,
            toolExecutionByKey: params.toolExecutionByKey,
            send: params.send,
        });
    };
    const styleProfile = getCitationStyleProfile(params.citationStyle);

    for (const call of params.callsToRun) {
        try {
            if (call.name === 'correct_in_text_citations') {
                await markStep(call, 'running');
                const citStep = addStep(params.chain, { phase: 'execute', label: 'Corrigiendo citas en el texto', detail: `Revisando el formato ${styleProfile.label} de las citas intratextuales`, toolName: call.name });
                await params.send({ status: 'reviewing_citations', reasoning_step: citStep });
                const result = await handleLegacyCorrectInTextCitationsTool({
                    call,
                    blocks: state.blocks,
                    llmToolProviderInput: params.llmToolProviderInput,
                    userMessage: params.intentMessage,
                    toolContextStr: state.toolContextStr,
                    executedToolNames: params.executedToolNames,
                    executedToolKeys: params.executedToolKeys,
                    runCitationCorrectionWithAi: params.runCitationCorrectionWithAi,
                    citationStyle: params.citationStyle,
                });
                state.blocks = result.blocks;
                state.citationCorrectionResult = result.citationCorrectionResult;
                state.toolContextStr = result.toolContextStr;
                state.executedAny = true;
                await markStep(call, 'completed');
                continue;
            }

            if (call.name === 'enforce_parenthetical_citations') {
                await markStep(call, 'running');
                const isApaStyle = params.citationStyle === 'apa7';
                const parStep = addStep(params.chain, {
                    phase: 'execute',
                    label: isApaStyle ? 'Ajustando citas parenteticas' : 'Omitiendo herramienta APA',
                    detail: isApaStyle
                        ? 'Aplicando el formato (Autor, Ano) segun APA 7'
                        : 'La herramienta de citas parenteticas no aplica al estilo IEEE',
                    toolName: call.name,
                });
                await params.send({
                    status: 'reviewing_citations',
                    thought: isApaStyle
                        ? 'Ajustando las citas intratextuales al formato parentetico (Autor, Ano)...'
                        : 'Omitiendo herramienta APA-only en documento IEEE.',
                    reasoning_step: parStep,
                });
                const result = handleLegacyParentheticalCitationTool({
                    call,
                    blocks: state.blocks,
                    toolContextStr: state.toolContextStr,
                    executedToolNames: params.executedToolNames,
                    executedToolKeys: params.executedToolKeys,
                    citationStyle: params.citationStyle,
                });
                state.blocks = result.blocks;
                state.parentheticalCitationResult = result.parentheticalCitationResult;
                state.toolContextStr = result.toolContextStr;
                state.executedAny = true;
                await markStep(call, 'completed');
                continue;
            }

            if (call.name === 'audit_in_text_citations') {
                await markStep(call, 'running');
                const auditStep = addStep(params.chain, { phase: 'execute', label: 'Auditando consistencia de citas', detail: 'Revisando coherencia de todas las citas intratextuales', toolName: call.name });
                await params.send({ status: 'auditing_citations', reasoning_step: auditStep });
                const result = await handleLegacyAuditInTextCitationsTool({
                    call,
                    blocks: state.blocks,
                    llmToolProviderInput: params.llmToolProviderInput,
                    userMessage: params.intentMessage,
                    toolContextStr: state.toolContextStr,
                    executedToolNames: params.executedToolNames,
                    executedToolKeys: params.executedToolKeys,
                    runCitationAuditWithAi: params.runCitationAuditWithAi,
                    citationStyle: params.citationStyle,
                });
                state.citationAuditResult = result.citationAuditResult;
                state.toolContextStr = result.toolContextStr;
                state.executedAny = true;
                await markStep(call, 'completed');
                continue;
            }

            if (call.name === 'find_unused_references') {
                await markStep(call, 'running');
                const furStep = addStep(params.chain, { phase: 'execute', label: 'Buscando referencias no citadas', detail: 'Detectando referencias sin uso en el texto', toolName: call.name });
                await params.send({ status: 'auditing_citations', reasoning_step: furStep });
                const result = handleLegacyFindUnusedReferencesTool({
                    call,
                    blocks: state.blocks,
                    toolContextStr: state.toolContextStr,
                    executedToolNames: params.executedToolNames,
                    executedToolKeys: params.executedToolKeys,
                });
                state.blocks = result.blocks;
                state.toolContextStr = result.toolContextStr;
                state.furSummary = result.furSummary;
                state.executedAny = true;
                await markStep(call, 'completed');
                continue;
            }

            if (call.name === 'correct_references') {
                const result = await handleLegacyCorrectReferencesTool({
                    call,
                    blocks: state.blocks,
                    llmToolProviderInput: params.llmToolProviderInput,
                    userMessage: params.intentMessage,
                    effectiveApiKey: params.effectiveApiKey,
                    disableEnrichment: params.disableEnrichment,
                    referenceContentContext: state.referenceContentContext,
                    plannedSteps: params.plannedSteps,
                    send: params.send,
                    markStep,
                    toolContextStr: state.toolContextStr,
                    executedToolNames: params.executedToolNames,
                    executedToolKeys: params.executedToolKeys,
                    runReferenceCorrectionWithAi: params.runReferenceCorrectionWithAi,
                    citationStyle: params.citationStyle,
                });
                state.blocks = result.blocks;
                state.referenceCorrectionResult = result.referenceCorrectionResult;
                state.toolContextStr = result.toolContextStr;
                state.executedAny = true;
                await markStep(call, 'completed');
                continue;
            }

            if (call.name === 'resolve_comments') {
                const result = await handleLegacyResolveCommentsTool({
                    call,
                    solvingComment: params.solvingComment,
                    compressedComments: params.compressedComments,
                    skillContext: state.skillContext,
                    chain: params.chain,
                    send: params.send,
                    markStep,
                    executedToolNames: params.executedToolNames,
                    executedToolKeys: params.executedToolKeys,
                });
                state.skillContext = result.skillContext;
                state.executedAny = true;
                continue;
            }

            const plannedStep = await markLegacyPlannedStepRunning({
                call,
                plannedSteps: params.plannedSteps,
                send: params.send,
                markStep,
            });

            if (call.name === 'edit_document') {
                const result = await handleLegacyEditDocumentTool({
                    call,
                    blocks: state.blocks,
                    cumulativeOpsCount: params.cumulativeOpsCount + state.rawOpsToAppend.length,
                    plannedStep,
                    send: params.send,
                    markStep,
                    toolContextStr: state.toolContextStr,
                    executedToolNames: params.executedToolNames,
                    executedToolKeys: params.executedToolKeys,
                    loopDetectionState: params.loopDetectionState,
                    recordToolCallResults: params.recordToolCallResults,
                    warn: params.warn,
                    info: params.info,
                });
                state.blocks = result.blocks;
                state.rawOpsToAppend.push(...result.rawOpsToAppend);
                state.toolContextStr = result.toolContextStr;
                state.executedAny = true;
                continue;
            }

            const toolExecStep = plannedStep ?? addStep(params.chain, { phase: 'execute', label: call.name, detail: '', toolName: call.name, status: 'running' });
            const toolStartMs = Date.now();
            const rawResult = await params.executeTool(
                call,
                state.blocks ?? [],
                params.effectiveApiKey,
                params.webSearchPrimaryModel,
                params.send,
                params.intentMessage,
                params.docTitle,
                params.chain,
                params.disableEnrichment,
                {
                    provider: params.provider,
                    codexManagedWebSearchEnabled: params.codexManagedWebSearchEnabled,
                    sessionId: params.sessionId,
                    webSearchBackend: params.webSearchBackend,
                    zaiApiKey: params.zaiApiKey,
                    providerGenerationConfig: params.llmToolProviderInput as any,
                    citationStyle: params.citationStyle,
                },
            );
            if (!rawResult) {
                handleLegacyEmptyToolResult({
                    call,
                    startedAt: toolStartMs,
                    loopNumber: params.loopNumber,
                    chain: params.chain,
                    toolExecStep,
                    toolExecutionRecords: params.toolExecutionRecords,
                    toolExecutionByKey: params.toolExecutionByKey,
                });
                continue;
            }

            const contexts: LegacyGenericToolContexts = {
                toolContextStr: state.toolContextStr,
                documentToolContext: state.documentToolContext,
                webContext: state.webContext,
                verifyContext: state.verifyContext,
                referenceContentContext: state.referenceContentContext,
                doiContext: state.doiContext,
                longFormContext: state.longFormContext,
                skillContext: state.skillContext,
                longFormToolApplied: state.longFormToolApplied,
                activatedSkillRole: state.activatedSkillRole,
                complexity: state.complexity,
            };
            const referenceProgress: LegacyReferenceProgress = {
                recommendedNextReferenceIndex: state.recommendedNextReferenceIndex,
                fetchedReferenceEndIndex: state.fetchedReferenceEndIndex,
            };
            const result = await handleLegacyGenericToolResult({
                call,
                rawResult,
                startedAt: toolStartMs,
                plannedStep,
                markStep,
                send: params.send,
                referenceCount: params.referenceCount,
                referenceProgress,
                contexts,
                documentToolKeys: params.documentToolKeys,
                documentReadRanges: params.documentReadRanges,
                fetchedBlockIndices: params.fetchedBlockIndices,
                executedToolNames: params.executedToolNames,
                executedToolKeys: params.executedToolKeys,
                loopDetectionState: params.loopDetectionState,
                recordToolCallResults: params.recordToolCallResults,
                getSkillComplexity: params.getSkillComplexity,
                info: params.info,
            });

            state.toolContextStr = result.contexts.toolContextStr;
            state.documentToolContext = result.contexts.documentToolContext;
            state.webContext = result.contexts.webContext;
            state.verifyContext = result.contexts.verifyContext;
            state.referenceContentContext = result.contexts.referenceContentContext;
            state.doiContext = result.contexts.doiContext;
            state.longFormContext = result.contexts.longFormContext;
            state.skillContext = result.contexts.skillContext;
            state.longFormToolApplied = result.contexts.longFormToolApplied;
            state.activatedSkillRole = result.contexts.activatedSkillRole ?? state.activatedSkillRole;
            state.complexity = result.contexts.complexity ?? state.complexity;
            state.recommendedNextReferenceIndex = result.referenceProgress.recommendedNextReferenceIndex;
            state.fetchedReferenceEndIndex = result.referenceProgress.fetchedReferenceEndIndex;
            state.executedAny = true;
        } catch (toolErr) {
            const errorResult = await handleLegacyGenericToolError({
                error: toolErr,
                call,
                loopNumber: params.loopNumber,
                plannedSteps: params.plannedSteps,
                toolContextStr: state.toolContextStr,
                toolExecutionRecords: params.toolExecutionRecords,
                toolExecutionByKey: params.toolExecutionByKey,
                loopDetectionState: params.loopDetectionState,
                send: params.send,
                recordToolCallResults: params.recordToolCallResults,
                warn: params.warn,
            });
            state.toolContextStr = errorResult.toolContextStr;
        }
    }

    return state;
}
