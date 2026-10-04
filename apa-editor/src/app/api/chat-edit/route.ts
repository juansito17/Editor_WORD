// POST /api/chat-edit: one chat turn handled by the agent loop.
export { createChatEditResponse as POST } from '@/lib/chat-edit/chatEditRouteHandler';

// Re-exports kept as a single import point for the test suite.
export { buildSearchQueries, performWebSearch } from '@/lib/searchService';
export {
    detectRiskyDeleteInsertRewrite,
    formatEditDocumentDetail,
    formatReadBlocksRange,
    resultLooksLikeToolError,
    toolStepInfo,
} from '@/lib/chat-edit/toolStepPresentation';
export {
    isRetryableSubagentError,
    normalizeLongFormSubagentPlan,
    rotateFallbackModels,
} from '@/lib/chat-edit/longFormSubagentUtils';
export { runLongFormSubagents } from '@/lib/chat-edit/longFormRunner';
export {
    buildCumulativePlannerOpsExplanation as buildCumulativePlannerOpsExplanationForTest,
    buildPlannerModelSequence,
    isRetryablePlannerRestError,
    isTerminalLocalEditRound as isTerminalLocalEditRoundForTest,
    normalizeGeminiPlannerTools,
} from '@/lib/chat-edit/plannerRuntimeUtils';
export { formatReviewReportForChat, isDangerouslyPartialLegacyBlocks } from '@/lib/chat-edit/responseFormatting';
export { findSeparatorSpan, foldSeparatorText, shouldRetryPlainTextNoEdit } from '@/lib/chat-edit/editLoopUtils';
export { classifyTaskTypeLLM, resolveChatModeTaskState } from '@/lib/chat-edit/taskIntentUtils';
export { buildNoToolsRetryHintWithAi } from '@/lib/chat-edit/plannerRetryHint';
export { reconcileToolPlanWithAi } from '@/lib/chat-edit/toolPlanReconciliation';
export { planToolCalls } from '@/lib/chat-edit/toolPlanningOrchestrator';
export { runAgentLoop } from '@/lib/chat-edit/agentLoop';
export { shouldPromoteEditScopeToReferences } from '@/lib/chat-edit/editScopeUtils';
export { analyzeReferenceUrlDomainChanges, shouldBlockPersistentSuspiciousReferenceUrlChangesForTest } from '@/lib/chat-edit/referenceUrlUtils';
export { dedupeSameRoundToolCallsForTest, trimCoveredReferenceRangeCallsForTest } from '@/lib/chat-edit/referenceToolCallFilters';
export {
    buildCodexFunctionCallItemIdForTest,
    buildLocalReferenceTextPatchPlanForTest,
} from '@/lib/chat-edit/toolExecutionTracker';
export {
    applyOps,
    extractBlockTextForSearch,
    findBibliographyStartIndex,
    formatApplyOpResults,
    isDecimalCommaSpacingPatch,
    normalizeBlocksSpacing,
    normalizeDocumentSpacingBlocks,
    normalizeDocumentSpacingText,
    normalizeSpacing,
    normalizeUnicode,
    reindexOps,
    summarizeApplyOpResults,
    normalizeBlocksSpacingForTest,
    normalizeDocumentSpacingBlocksForTest,
    normalizeDocumentSpacingTextForTest,
    normalizeSpacingForTest,
} from '@/lib/document-ops/applyOps';
export { executeTool as executeToolForTest } from '@/lib/chat-edit/toolExecutor';
export { verifyGeneratedBlocks, verifyGeneratedBlocks as verifyGeneratedBlocksForTest } from '@/lib/chat-edit/generatedBlocksVerifier';
