import { warn, info } from '@/lib/logger';
import { cleanSchemaForGemini } from '@/lib/geminiSchema';
import { guardAggregateToolContext } from '@/lib/chat-edit/toolResultGuards';
import {
    shouldBlockPersistentSuspiciousReferenceUrlChangesForTest,
} from '@/lib/chat-edit/referenceUrlUtils';
import { normalizeTextForMatching } from '@/lib/chat-edit/textMatchingUtils';
import {
    isDangerouslyPartialLegacyBlocks,
} from '@/lib/chat-edit/responseFormatting';
import { shouldPromoteEditScopeToReferences } from '@/lib/chat-edit/editScopeUtils';
import { isTerminalLocalEditRound } from '@/lib/chat-edit/plannerRuntimeUtils';
import type { ToolCall, ToolDeclaration, ToolPlannerProvider } from '@/lib/chat-edit/plannerToolDeclarations';
import {
    buildTextToolDescriptions,
    parseTextToolCalls,
    stripAllToolMarkers,
    TOOL_CALL_END,
    TOOL_CALL_MARKER,
    TOOL_RESULT_END,
    TOOL_RESULT_MARKER,
} from '@/lib/chat-edit/textModeToolCalls';
import {
    findSeparatorSpan,
    shouldRetryPlainTextNoEdit,
} from '@/lib/chat-edit/editLoopUtils';
import { createSseStreamSender, isStreamAbortError, sse } from '@/lib/chat-edit/routeHttpUtils';
import {
    generateWithProvider,
    toCreateProviderConfig,
} from '@/lib/chat-edit/providerGeneration';
import { buildNoToolsRetryHintWithAi } from '@/lib/chat-edit/plannerRetryHint';
import { reconcileToolPlanWithAi } from '@/lib/chat-edit/toolPlanReconciliation';
import { planToolCalls } from '@/lib/chat-edit/toolPlanningOrchestrator';
import { executeTool } from '@/lib/chat-edit/toolExecutor';
import { runEditLoop, type RunEditLoopParams, type RunEditLoopResult } from '@/lib/chat-edit/editLoopRunner';
import { buildPlannerLoopProgressNote } from '@/lib/chat-edit/documentContextUtils';
import { shouldUseSingleLoop } from '@/lib/chat-edit/singleLoopRuntime';
import { runSingleLoopRoutePath } from '@/lib/chat-edit/singleLoopRouteRunner';
import { parseChatEditRequest } from '@/lib/chat-edit/chatEditRequest';
import { buildChatEditRuntimeBootstrap } from '@/lib/chat-edit/chatEditRuntimeBootstrap';
import { runLegacyMultiStageLoop } from '@/lib/chat-edit/legacyMultiStageLoop';
import { sendChatEditStreamError } from '@/lib/chat-edit/streamErrorHandling';
import {
    resolveCitationCorrectionRetry,
    resolveNoProgressState,
    shouldContinueForCitationValidation,
    shouldContinueForReferenceCorrection,
} from '@/lib/chat-edit/legacyLoopContinuation';
import { runLegacyAfterLoopResponse } from '@/lib/chat-edit/legacyAfterLoopResponse';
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
} from '@/lib/chat-edit/legacyToolPlanningRules';
import {
    isRetryableSubagentError,
    rotateFallbackModels,
} from '@/lib/chat-edit/longFormSubagentUtils';
import {
    formatEditDocumentDetail,
    formatReadBlocksRange,
    resultLooksLikeToolError,
    toolStepInfo,
} from '@/lib/chat-edit/toolStepPresentation';
import {
    dedupeSameRoundToolCallsForTest,
    trimCoveredReferenceRangeCallsForTest,
} from '@/lib/chat-edit/referenceToolCallFilters';
import {
    hasRunnableEditOps,
    type ToolExecutionRecord,
} from '@/lib/chat-edit/toolExecutionTracker';
import {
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

/** Máximo de turnos de usuario conservados en el historial antes de resumir. */
const MAX_HISTORY_TURNS = 20;
/** Presupuesto de tokens para el historial. Si se supera, se resume la mitad más antigua. */
const HISTORY_TOKEN_BUDGET = 64_000;

import type { WebSearchModelId } from '@/lib/referenceTools';
import fs from 'node:fs';
import path from 'node:path';
import { buildSearchQueries, performWebSearch, type WebSearchBackend } from '../../../lib/searchService';
import { jsonrepair } from 'jsonrepair';
import { extractJsonObject, robustJsonParse } from '@/lib/jsonUtils';
import { runCitationAuditWithAi, runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import type { enforceParentheticalInTextCitations } from '@/lib/citationCorrection';
import { snapshotVersion } from '@/lib/documentVersionStore';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '@/lib/llm';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import type { EditScope, SectionInfo } from '@/lib/prompts';
import type { ThinkingChain, ReasoningStep } from '@/lib/thinkingChain';
import {
    classifyTaskType,
    getSkillComplexity,
} from '@/lib/taskClassifier';
import type { TaskType } from '@/lib/taskClassifier';

export { buildSearchQueries, performWebSearch };

// ── Utilidades ────────────────────────────────────────────────────────────────

// stripCodeFences, extractJsonObject, rescueTruncatedJson, sanitizeJsonControlChars
// importados desde @/lib/jsonUtils

// Reparador de JSON malformado
// stripCodeFences, extractJsonObject, rescueTruncatedJson, sanitizeJsonControlChars
// importados desde @/lib/jsonUtils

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
export { runEditLoop } from '@/lib/chat-edit/editLoopRunner';
export { shouldPromoteEditScopeToReferences } from '@/lib/chat-edit/editScopeUtils';
export { analyzeReferenceUrlDomainChanges, shouldBlockPersistentSuspiciousReferenceUrlChangesForTest } from '@/lib/chat-edit/referenceUrlUtils';
export { dedupeSameRoundToolCallsForTest, trimCoveredReferenceRangeCallsForTest } from '@/lib/chat-edit/referenceToolCallFilters';
export {
    buildCodexFunctionCallItemIdForTest,
    buildLocalReferenceTextPatchPlanForTest,
} from '@/lib/chat-edit/toolExecutionTracker';


// ── Edit scope: sección específica vs documento completo ──────────────────────

/**
 * Aplica una lista de operaciones quirúrgicas sobre el array de bloques.
 * Las ops se aplican en ORDEN SECUENCIAL: cada índice corresponde al estado del array
 * DESPUÉS de haber aplicado todas las ops anteriores — igual que le indica el prompt a la IA.
 *
 * Operaciones soportadas:
 *   - {op:"modify", index:N, block:{...}}  — reemplaza el bloque en posición N
 *   - {op:"delete", index:N}               — elimina el bloque en posición N
 *   - {op:"insert", after:N, block:{...}}  — inserta después de N (-1 = al inicio)
 *   - {op:"move", from:N, to:N}            — mueve el bloque de `from` a `to`
 */
// Extrae todo el texto plano de un bloque (recursivo, para búsqueda por contenido)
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
};

/**
 * Extrae el rango de bloques de la sección detectada.
 * Returns null si la sección no existe en el documento (fallback a full).
 */
/** Re-export de executeTool para tests unitarios. No usar en producción. */
export { executeTool as executeToolForTest } from '@/lib/chat-edit/toolExecutor';

// ── Verificación sincrónica de bloques generados ──────────────────────────────

export { verifyGeneratedBlocks, verifyGeneratedBlocks as verifyGeneratedBlocksForTest } from '@/lib/chat-edit/generatedBlocksVerifier';

// ── Single-LLM Edit Loop ────────────────────────────────────────────────────────
// Reemplaza el antiguo planner + reconcile + tool loop + generation loop.
// Un solo LLM decide qué herramientas llamar y cuándo generar la respuesta final.

export { createChatEditResponse as POST } from '@/lib/chat-edit/chatEditRouteHandler';
