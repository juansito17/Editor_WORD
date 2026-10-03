import { warn, info } from '@/lib/logger';
import type { WebSearchModelId } from '@/lib/referenceTools';
import { jsonrepair } from 'jsonrepair';
import { runCitationAuditWithAi, runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import type { enforceParentheticalInTextCitations } from '@/lib/citationCorrection';
import { executeTool } from './toolExecutor';
import { attachElapsedTimeToCostInfo, createSseStreamSender, isStreamAbortError, sse } from './routeHttpUtils';
import { shouldUseSingleLoop } from './singleLoopRuntime';
import { runSingleLoopRoutePath } from './singleLoopRouteRunner';
import { parseChatEditRequest } from './chatEditRequest';
import { buildChatEditRuntimeBootstrap } from './chatEditRuntimeBootstrap';
import { runLegacyMultiStageLoop } from './legacyMultiStageLoop';
import { sendChatEditStreamError } from './streamErrorHandling';
import { runLegacyAfterLoopResponse } from './legacyAfterLoopResponse';
import type { ToolExecutionRecord } from './toolExecutionTracker';
import { preflightChatMedia } from '@/lib/media/preflight';
import { mediaHttpError } from '@/lib/media/store';

const MAX_HISTORY_TURNS = 20;
const HISTORY_TOKEN_BUDGET = 64_000;
export async function createChatEditResponse(req: Request) {
    const requestStartedAtMs = Date.now();
    const request = await parseChatEditRequest(req);
    let blocks = request.blocks;
    const {
        body,
        message,
        history,
        provider,
        bodyApiKey,
        githubToken,
        copilotModel,
        copilotReasoningEffort,
        rawFallbackModels,
        webSearchPrimaryModel,
        cliFallbackToApiEnabled,
        streaming,
        chatImages,
        claudeCodePath,
        claudeCodeModel,
        selectionContext,
        userMemory,
        solvingComment,
        relatedComments,
        compressedComments,
        disableEnrichment,
        sessionId,
        claudeCodeSessionId,
        codexSessionId,
        zaiModels,
        webSearchApiKey,
        webSearchBackend,
        codexToken,
        codexModel,
        codexReasoningEffort,
        codexTextVerbosity,
        codexManagedWebSearchEnabled,
        codexNativeWebSearchEnabled,
        codexNativeWebSearchMode,
        codexNativeWebSearchAllowedDomains,
        codexNativeWebSearchContextSize,
        ollamaBaseUrl,
        ollamaModelId,
        deepseekModel,
        chatMode,
        approvedPlan,
        citationStyle,
        documentFormat,
    } = request;

    try { await preflightChatMedia(body); }
    catch (error) { return mediaHttpError(error); }

    if (!message && !(Array.isArray(chatImages) && chatImages.length) && !body.attachments?.length) {
        return new Response(sse({ error: 'Message is required' }), {
            status: 400,
            headers: { 'Content-Type': 'text/event-stream' },
        });
    }


    const stream = new TransformStream();
    const writer = stream.writable.getWriter();
    const { send: rawSend } = createSseStreamSender(writer);
    const send = (data: object) => rawSend(attachElapsedTimeToCostInfo(data, requestStartedAtMs));
    let streamAborted = false;

    // Ejecutar en background para poder devolver el stream inmediatamente
    (async () => {
        try {
            const runtime = await buildChatEditRuntimeBootstrap({
                request,
                signal: req.signal,
                blocks,
                send,
                maxHistoryTurns: MAX_HISTORY_TURNS,
                historyTokenBudget: HISTORY_TOKEN_BUDGET,
            });
            runtime.providerGenerationConfig.signal = req.signal;
            const {
                providerGenerationConfig,
                callModelForSummary,
                recentHistory,
                effectiveMessage,
                hasDocument,
                focalIndices,
                loadedSkills,
                chain,
                taskType,
                reviewOnly,
                planOnly,
                intentMessage,
                effectiveApiKey,
                availablePlannerToolNames,
                memoryContext,
                docTitle,
                docHeadings,
                aiLongFormPlan,
                referenceCount,
                dynamicMaxLoops,
                loopDetectionState,
            } = runtime;
            let editScope = runtime.editScope;
            let sectionInfo = runtime.sectionInfo;
            let complexity = runtime.complexity;

            let webContext = '';
            let verifyContext = '';
            let doiContext = '';
            let referenceContentContext = '';
            let skillContext = '';
            let longFormContext = '';
            let longFormDraftContext = '';
            let citationCorrectionResult: Awaited<ReturnType<typeof runCitationCorrectionWithAi>> | null = null;
            let citationAuditResult: Awaited<ReturnType<typeof runCitationAuditWithAi>> | null = null;
            let referenceCorrectionResult: Awaited<ReturnType<typeof runReferenceCorrectionWithAi>> | null = null;
            let parentheticalCitationResult: ReturnType<typeof enforceParentheticalInTextCitations> | null = null;
            let furSummary: { deletedCount: number; total: number; details: string[] } | null = null;
            let longFormToolApplied = false;
            let activatedSkillRole: string | null = null;
            let toolContextStr = '';
            let documentToolContext = '';
            const documentToolKeys = new Set<string>();
            let loopCount = 0;
            let consecutiveEmptyRounds = 0;
            const MAX_CONSECUTIVE_EMPTY_ROUNDS = 2;
            let citationCorrectionRetries = 0;
            const MAX_CITATION_CORRECTION_RETRIES = 3;
            let loopExitReason = 'max_loops';
            const documentReadRanges = new Set<string>();
            const fetchedBlockIndices = new Set<number>();
            let recommendedNextReferenceIndex = 0;
            const executedToolNames: string[] = [];
            const executedToolKeys = new Set<string>();
            const toolExecutionRecords: ToolExecutionRecord[] = [];
            const toolExecutionByKey = new Map<string, ToolExecutionRecord>();
            const cumulativePlannerOps: any[] = [];
            let fetchedReferenceEndIndex = 0;
            let referenceCorrectionRequested = false;
            let inTextCitationValidationRequested = false;
            let correctInTextCitationRequested = false;
            let auditInTextCitationRequested = false;
            if (body.automaticCapabilities || shouldUseSingleLoop(provider) || body.attachments?.length || history?.some((item: any) => item.attachments?.length)) {
                try {
                    await runSingleLoopRoutePath({
                        provider,
                        effectiveApiKey,
                        codexManagedWebSearchEnabled,
                        sessionId,
                intentMessage,
                message,
                hasDocument,
                documentCreationRequested: runtime.documentCreationRequested,
                sectionInfo,
                        editScope,
                        blocks,
                        setBlocks: nextBlocks => { blocks = nextBlocks; },
                        selectionContext: selectionContext as { blockIndices: number[]; selectedText: string } | undefined,
                        focalIndices,
                        reviewOnly,
                        planOnly,
                        recentHistory,
                        complexity,
                        providerGenerationConfig,
                        citationStyle,
                        documentFormat,
                        bodyApiKey: bodyApiKey as string | undefined,
                        send,
                        disableEnrichment,
                        referenceContentContext,
                        webSearchPrimaryModel: webSearchPrimaryModel as WebSearchModelId | undefined,
                        executeTool,
                        docTitle,
                        chain,
                        webSearchBackend,
                        taskType,
                        furSummary,
                        loopCount,
                        dynamicMaxLoops,
                        chatImages,
                        warn,
                        info,
                        setFurSummary: summary => { furSummary = summary; },
                    });
                    return;
                } catch (loopErr: any) {
                    const isRateLimit = loopErr?.status === 429 || /Rate Limit Exceeded|enfriamiento|exhausted your capacity/i.test(loopErr?.message ?? '');
                    if (isRateLimit) {
                        throw loopErr;
                    }
                    warn(`[single-loop] Error in new path: ${loopErr?.message ?? String(loopErr)}. Falling back to old path.`);
                }
            }
            // END NEW PATH
            const legacyLoopResult = await runLegacyMultiStageLoop({
                loopCount,
                dynamicMaxLoops,
                toolContextStr,
                executedToolNames,
                documentReadRanges,
                cumulativePlannerOps,
                recommendedNextReferenceIndex,
                providerGenerationConfig,
                effectiveApiKey,
                bodyApiKey: bodyApiKey as string | undefined,
                memoryContext,
                docHeadings,
                blocks,
                codexManagedWebSearchEnabled,
                disableEnrichment,
                loadedSkills,
                citationStyle,
                documentFormat,
                sessionId: typeof sessionId === 'string' ? sessionId : undefined,
                recentHistory: recentHistory.map((m: any) => ({ role: m.role, content: m.content, attachments: m.attachments, images: m.images })),
                intentMessage,
                selectedText: (selectionContext as { selectedText?: string } | null)?.selectedText ?? '',
                docTitle,
                hasDocument,
                editScope,
                availablePlannerToolNames,
                callModelForSummary,
                executedToolKeys,
                referenceCount,
                fetchedReferenceEndIndex,
                fetchedBlockIndices,
                documentToolKeys,
                auditInTextCitationRequested,
                citationAuditResult,
                referenceCorrectionRequested,
                referenceCorrectionResult,
                inTextCitationValidationRequested,
                correctInTextCitationRequested,
                citationCorrectionResult,
                longFormToolApplied,
                aiLongFormPlan,
                chain,
                send,
                taskType,
                complexity,
                toolExecutionRecords,
                toolExecutionByKey,
                parentheticalCitationResult,
                furSummary,
                skillContext,
                documentToolContext,
                webContext,
                verifyContext,
                referenceContentContext,
                doiContext,
                longFormContext,
                activatedSkillRole,
                loopDetectionState,
                webSearchPrimaryModel: webSearchPrimaryModel as WebSearchModelId | undefined,
                provider,
                webSearchBackend: webSearchBackend || 'auto',
                solvingComment,
                compressedComments,
                consecutiveEmptyRounds,
                maxConsecutiveEmptyRounds: MAX_CONSECUTIVE_EMPTY_ROUNDS,
                citationCorrectionRetries,
                maxCitationCorrectionRetries: MAX_CITATION_CORRECTION_RETRIES,
                sectionInfo,
                loopExitReason,
                info,
                warn,
            });
            loopCount = legacyLoopResult.loopCount;
            toolContextStr = legacyLoopResult.toolContextStr;
            referenceCorrectionRequested = legacyLoopResult.referenceCorrectionRequested;
            inTextCitationValidationRequested = legacyLoopResult.inTextCitationValidationRequested;
            correctInTextCitationRequested = legacyLoopResult.correctInTextCitationRequested;
            auditInTextCitationRequested = legacyLoopResult.auditInTextCitationRequested;
            blocks = legacyLoopResult.blocks;
            citationCorrectionResult = legacyLoopResult.citationCorrectionResult;
            parentheticalCitationResult = legacyLoopResult.parentheticalCitationResult;
            citationAuditResult = legacyLoopResult.citationAuditResult;
            furSummary = legacyLoopResult.furSummary;
            referenceCorrectionResult = legacyLoopResult.referenceCorrectionResult;
            skillContext = legacyLoopResult.skillContext;
            documentToolContext = legacyLoopResult.documentToolContext;
            webContext = legacyLoopResult.webContext;
            verifyContext = legacyLoopResult.verifyContext;
            referenceContentContext = legacyLoopResult.referenceContentContext;
            doiContext = legacyLoopResult.doiContext;
            longFormContext = legacyLoopResult.longFormContext;
            longFormToolApplied = legacyLoopResult.longFormToolApplied;
            activatedSkillRole = legacyLoopResult.activatedSkillRole;
            complexity = legacyLoopResult.complexity;
            recommendedNextReferenceIndex = legacyLoopResult.recommendedNextReferenceIndex;
            fetchedReferenceEndIndex = legacyLoopResult.fetchedReferenceEndIndex;
            consecutiveEmptyRounds = legacyLoopResult.consecutiveEmptyRounds;
            editScope = legacyLoopResult.editScope;
            sectionInfo = legacyLoopResult.sectionInfo;
            citationCorrectionRetries = legacyLoopResult.citationCorrectionRetries;
            loopExitReason = legacyLoopResult.loopExitReason ?? loopExitReason;

            const legacyResponseResult = await runLegacyAfterLoopResponse({
                disableEnrichment,
                webContext,
                hasDocument,
                toolContextStr,
                intentMessage,
                blocks,
                aiLongFormPlan,
                docTitle,
                send,
                providerGenerationConfig,
                longFormDraftContext,
                toolExecutionRecords,
                referenceCount,
                fetchedReferenceEndIndex,
                referenceCorrectionRequested,
                referenceCorrectionResult,
                correctInTextCitationRequested,
                citationCorrectionResult,
                auditInTextCitationRequested,
                citationAuditResult,
                chain,
                sectionInfo,
                editScope,
                parentheticalCitationResult,
                furSummary,
                info,
                warn,
                cumulativePlannerOps,
                skillContext,
                message,
                solvingComment,
                relatedComments,
                provider,
                complexity,
                verifyContext,
                doiContext,
                longFormContext,
                effectiveMessage,
                selectionContext: selectionContext as { blockIndices: number[]; selectedText: string } | undefined,
                focalIndices,
                documentToolContext,
                referenceContentContext,
                reviewOnly,
                planOnly,
                loopExitReason,
                executedToolNames,
                recentHistory: recentHistory.map((m: any) => ({ role: m.role, content: m.content, attachments: m.attachments, images: m.images })),
                chatImages,
                claudeCodeSessionId: claudeCodeSessionId as string | undefined,
                codexSessionId: codexSessionId as string | undefined,
                codexTextVerbosity: codexTextVerbosity as string | undefined,
                taskType,
                sessionId: typeof sessionId === 'string' ? sessionId : undefined,
                callModelForSummary,
                streaming,
                jsonrepair,
                citationStyle,
                documentFormat,
            });
            if (legacyResponseResult === 'returned') {
                return;
            }

        } catch (err: any) {
            if (isStreamAbortError(err) || streamAborted) {
                streamAborted = true;
                return;
            }
            streamAborted = (await sendChatEditStreamError({ error: err, send })).streamAborted;
        } finally {
            if (!streamAborted) {
                try { await writer.close(); } catch { /* ya cerrado por abort */ }
            }
        }
    })();

    return new Response(stream.readable, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
        },
    });
}
