import { prepareHistory } from '@/lib/historyUtils';
import { info } from '@/lib/logger';
import { normalizeGeminiRestFallbackModels } from '@/lib/llm';
import { loadSkills, invalidateSkillsCache } from '@/lib/skills';
import { formatMemoryForPrompt } from '@/lib/userMemory';
import type { MemoryEntry } from '@/lib/userMemory';
import { classifyTaskComplexity, buildVisibleTaskSteps } from '@/lib/taskClassifier';
import { createThinkingChain, addStep, buildTaskPlanPayload } from '@/lib/thinkingChain';
import { extractSection } from './editScopeUtils';
import { buildEffectiveMessage } from './conversationContext';
import { getAvailableToolDeclarations } from './plannerToolDeclarations';
import {
    buildApprovedPlanInstruction,
    buildChatImageNote,
    buildFocalIndices,
    normalizeCodexNativeWebSearchOptions,
} from './requestContextUtils';
import {
    buildProviderGenerationConfig,
    createProviderSummaryGenerator,
} from './providerGeneration';
import { classifyEditScopeLLM, classifyTaskTypeLLM, resolveChatModeTaskState } from './taskIntentUtils';
import { getDocumentHeadingSnippets, getDocumentTitle } from './documentContextUtils';
import { inferLongFormSubagentPlanWithAi } from './longFormPlanning';
import { createLoopDetectionState } from '@/lib/loopDetection';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

export async function buildChatEditRuntimeBootstrap(params: {
    request: any;
    signal?: AbortSignal;
    blocks: any[] | null | undefined;
    send: (data: object) => Promise<void>;
    maxHistoryTurns: number;
    historyTokenBudget: number;
}): Promise<any> {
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

    Object.assign(providerGenerationConfig, { automaticCapabilities: request.body.automaticCapabilities, managedWebSearchEnabled: request.body.managedWebSearchEnabled, attachments: request.body.attachments, openaiApiKey: request.body.openaiApiKey, anthropicApiKey: request.body.anthropicApiKey, apiModel: request.body.apiModel, nativeWebSearchEnabled: request.body.nativeWebSearchEnabled, zaiEndpointId: request.body.zaiEndpointId, zaiSearchApiKey: request.body.zaiSearchApiKey || process.env[request.body.automaticCapabilities ? 'ZAI_API_KEY' : 'ZAI_SEARCH_API_KEY'], alternativeSearchApiKey: request.body.alternativeSearchApiKey });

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
    const userMessage = typeof request.message === 'string' ? request.message : 'Analiza los archivos adjuntos.';
    const approvedPlanInstruction = buildApprovedPlanInstruction({ requestedChatMode, approvedPlan: request.approvedPlan });
    const imageNote = buildChatImageNote(request.chatImages, request.citationStyle);
    const currentUserIntent = approvedPlanInstruction || userMessage.trim();
    const intentMessageBase = currentUserIntent ? currentUserIntent + imageNote : imageNote.trim();
    const effectiveMessage = buildEffectiveMessage(currentUserIntent || userMessage, recentHistory) + imageNote;

    const hasDocument = Array.isArray(params.blocks) && params.blocks.length > 0;
    const focalIndices = buildFocalIndices({
        selectionContext: request.selectionContext,
        solvingComment: request.solvingComment,
    });
    let editScope = hasDocument
        ? await classifyEditScopeLLM(intentMessageBase, params.blocks!.length, callModelForSummary)
        : 'full';
    let sectionInfo = (editScope !== 'full' && hasDocument) ? extractSection(editScope, params.blocks ?? []) : null;

    if (process.env.NODE_ENV !== 'production') invalidateSkillsCache();
    const loadedSkills = loadSkills();
    await params.send({ status: 'thinking' });

    const chain = createThinkingChain();
    const classifiedTaskType = await classifyTaskTypeLLM(intentMessageBase, hasDocument, callModelForSummary);
    const {
        taskType,
        reviewOnly,
        planOnly,
        intentMessage,
    } = resolveChatModeTaskState({ chatMode: request.chatMode, classifiedTaskType, intentMessageBase });
    const documentCreationRequested = !hasDocument && !planOnly && taskType === 'simple_edit';
    info(`[task] type=${taskType} requestedMode=${requestedChatMode} editScope=${editScope} hasDocument=${hasDocument}`);
    const planStep = addStep(chain, {
        phase: 'plan',
        label: 'Analizando solicitud',
        detail: hasDocument
            ? editScope !== 'full' ? `Enfocado en: ${editScope}` : ''
            : documentCreationRequested ? 'Sin documento, modo creación documental' : 'Sin documento, modo consulta',
    });
    await params.send({ reasoning_step: planStep });

    const effectiveApiKey = request.body.automaticCapabilities
        ? request.webSearchBackend === 'gemini-api' ? request.webSearchApiKey?.trim() || process.env.GEMINI_API_KEY : undefined
        : (request.webSearchApiKey as string | undefined)?.trim() || process.env.GEMINI_SEARCH_API_KEY;
    const availablePlannerToolNames = new Set(
        getAvailableToolDeclarations({
            provider: request.provider,
            apiKey: effectiveApiKey,
            codexManagedWebSearchEnabled: Boolean(request.codexManagedWebSearchEnabled),
            managedWebSearchEnabled: request.body.managedWebSearchEnabled,
            sessionId: typeof request.sessionId === 'string' ? request.sessionId : undefined,
            citationStyle: request.citationStyle,
        }).map(tool => tool.name),
    );
    const memoryContext = formatMemoryForPrompt(Array.isArray(request.userMemory) ? (request.userMemory as MemoryEntry[]) : []);
    const docTitle = getDocumentTitle(params.blocks ?? undefined);
    const docHeadings = getDocumentHeadingSnippets(params.blocks ?? undefined);
    const aiLongFormPlan = await inferLongFormSubagentPlanWithAi({
        userMessage: intentMessage,
        docTitle,
        ...providerGenerationConfig,
    });

    const referenceCount = params.blocks?.filter(isReferenceSemanticBlock).length ?? 0;
    const initialComplexity = classifyTaskComplexity(
        intentMessage,
        hasDocument,
        editScope,
        !!aiLongFormPlan,
        undefined,
        params.blocks?.length,
        referenceCount,
    );
    const complexity = initialComplexity.complexity;
    const dynamicMaxLoops = initialComplexity.maxLoops;
    info(`[task] complexity=${complexity} maxLoops=${dynamicMaxLoops} blocks=${params.blocks?.length ?? 0} refs=${referenceCount}`);
    await params.send({
        task_plan: buildTaskPlanPayload(
            taskType,
            buildVisibleTaskSteps(taskType, complexity, [], [], editScope, hasDocument),
            dynamicMaxLoops,
            [],
        ),
    });

    return {
        providerGenerationConfig,
        callModelForSummary,
        recentHistory,
        requestedChatMode,
        userMessage,
        effectiveMessage,
        hasDocument,
        documentCreationRequested,
        focalIndices,
        editScope,
        sectionInfo,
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
        complexity,
        dynamicMaxLoops,
        loopDetectionState: createLoopDetectionState(),
    };
}
