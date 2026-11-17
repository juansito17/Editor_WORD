import { prepareHistory } from '@/lib/historyUtils';
import { info } from '@/lib/logger';
import { normalizeGeminiRestFallbackModels } from '@/lib/llm';
import { formatMemoryForPrompt, type MemoryEntry } from '@/lib/userMemory';
import { createThinkingChain, type ThinkingChain } from '@/lib/thinkingChain';
import {
    buildApprovedPlanInstruction,
    buildChatImageNote,
    buildFocalIndices,
    normalizeCodexNativeWebSearchOptions,
} from './requestContextUtils';
import {
    buildProviderGenerationConfig,
    createProviderSummaryGenerator,
    type ProviderGenerationConfig,
} from './providerGeneration';
import { PLAN_MODE_INSTRUCTION } from './taskIntentUtils';
import { getDocumentTitle } from './documentContextUtils';
import { searchRuntimeCredentials } from '@/lib/media/searchCredentials';

export interface ChatEditRuntime {
    providerGenerationConfig: ProviderGenerationConfig;
    recentHistory: Array<{ role: string; content: string; attachments?: any[]; images?: any[] }>;
    hasDocument: boolean;
    focalIndices: Set<number>;
    chain: ThinkingChain;
    planOnly: boolean;
    /** The user's request as the model receives it (approved plan, images and plan-mode note included). */
    intentMessage: string;
    effectiveApiKey?: string;
    memoryContext: string;
    docTitle?: string;
}

/**
 * Prepares what a chat turn needs before the agent starts. It makes no model
 * calls of its own (except summarizing a long history): deciding whether to
 * answer, review or edit is the agent's job.
 */
export async function buildChatEditRuntimeBootstrap(params: {
    request: any;
    signal?: AbortSignal;
    blocks: any[] | null | undefined;
    send: (data: object) => Promise<void>;
    maxHistoryTurns: number;
    historyTokenBudget: number;
}): Promise<ChatEditRuntime> {
    const request = params.request;
    const fallbackModels = normalizeGeminiRestFallbackModels(request.rawFallbackModels);
    const codexNativeWebSearchOptions = normalizeCodexNativeWebSearchOptions({
        enabled: request.codexNativeWebSearchEnabled,
        mode: request.codexNativeWebSearchMode,
        allowedDomains: request.codexNativeWebSearchAllowedDomains,
        contextSize: request.codexNativeWebSearchContextSize,
    });
    const providerGenerationConfig = buildProviderGenerationConfig({
        provider: request.provider,
        bodyApiKey: request.bodyApiKey,
        githubToken: request.githubToken,
        copilotModel: request.copilotModel,
        copilotReasoningEffort: request.copilotReasoningEffort,
        fallbackModels,
        cliFallbackToApiEnabled: request.cliFallbackToApiEnabled,
        claudeCodePath: request.claudeCodePath,
        claudeCodeModel: request.claudeCodeModel,
        zaiModels: request.zaiModels,
        codexToken: request.codexToken,
        codexModel: request.codexModel,
        codexReasoningEffort: request.codexReasoningEffort,
        codexTextVerbosity: request.codexTextVerbosity,
        codexNativeWebSearchOptions,
        ollamaBaseUrl: request.ollamaBaseUrl,
        ollamaModelId: request.ollamaModelId,
        deepseekModel: request.deepseekModel,
    });

    const searchCredentials = searchRuntimeCredentials(request.body);
    Object.assign(providerGenerationConfig, { automaticCapabilities: request.body.automaticCapabilities, searchEngine: request.body.searchEngine, managedWebSearchEnabled: request.body.managedWebSearchEnabled, attachments: request.body.attachments, openaiApiKey: request.body.openaiApiKey, anthropicApiKey: request.body.anthropicApiKey, apiModel: request.body.apiModel, nativeWebSearchEnabled: request.body.nativeWebSearchEnabled, zaiEndpointId: request.body.zaiEndpointId, zaiSearchApiKey: searchCredentials.zaiSearchApiKey, alternativeSearchApiKey: request.body.alternativeSearchApiKey });

    const callModelForSummary = createProviderSummaryGenerator(providerGenerationConfig, params.signal);
    const { messages: recentHistory, hasSummary } = await prepareHistory(
        Array.isArray(request.history) ? request.history : [],
        params.maxHistoryTurns,
        params.historyTokenBudget,
        callModelForSummary,
    );
    if (hasSummary) {
        await params.send({ thought: 'Historial resumido para optimizar el contexto.' });
    }
    info(`[history] turns=${recentHistory.length} chars≈${recentHistory.reduce((s, m) => s + m.content.length, 0)} hasSummary=${hasSummary}`);

    const requestedChatMode = request.chatMode === 'plan' ? 'plan' : 'edit';
    const planOnly = requestedChatMode === 'plan';
    const userMessage = typeof request.message === 'string' ? request.message : 'Analiza los archivos adjuntos.';
    const approvedPlanInstruction = buildApprovedPlanInstruction({ requestedChatMode, approvedPlan: request.approvedPlan });
    const imageNote = buildChatImageNote(request.chatImages, request.citationStyle);
    const currentUserIntent = approvedPlanInstruction || userMessage.trim();
    const intentMessageBase = currentUserIntent ? currentUserIntent + imageNote : imageNote.trim();
    const intentMessage = planOnly ? `${intentMessageBase}

${PLAN_MODE_INSTRUCTION}` : intentMessageBase;

    const hasDocument = Array.isArray(params.blocks) && params.blocks.length > 0;
    const focalIndices = buildFocalIndices({
        selectionContext: request.selectionContext,
        solvingComment: request.solvingComment,
    });
    info(`[chat] mode=${requestedChatMode} hasDocument=${hasDocument} blocks=${params.blocks?.length ?? 0}`);
    await params.send({ status: 'thinking' });

    return {
        providerGenerationConfig,
        recentHistory,
        hasDocument,
        focalIndices,
        chain: createThinkingChain(),
        planOnly,
        intentMessage,
        effectiveApiKey: searchCredentials.effectiveApiKey,
        memoryContext: formatMemoryForPrompt(Array.isArray(request.userMemory) ? (request.userMemory as MemoryEntry[]) : []),
        docTitle: getDocumentTitle(params.blocks ?? undefined),
    };
}
