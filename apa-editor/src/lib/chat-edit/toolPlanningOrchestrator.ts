import { normalizeGeminiRestFallbackModels } from '@/lib/llm';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import { buildHeuristicToolPlan } from '@/lib/chat-edit/historyRestoreHeuristics';
import {
    filterToolCallsByDeclaredSchema,
    getAvailableToolDeclarations,
    normalizePlannedCalls,
    type ToolCall,
    type ToolPlannerProvider,
} from '@/lib/chat-edit/plannerToolDeclarations';
import {
    planToolCallsWithCli,
    planToolCallsWithClaudeCode,
    planToolCallsWithCodex,
    planToolCallsWithCopilot,
    planToolCallsWithDeepSeek,
    planToolCallsWithOllama,
    planToolCallsWithRest,
    planToolCallsWithZai,
} from '@/lib/chat-edit/plannerProviderAdapters';
import type { ProviderGenerationConfig } from '@/lib/chat-edit/providerGeneration';
import type { CitationStyle } from '@/lib/citationStyle';
import { getProviderCapabilities, type ProviderCapabilities } from '@/lib/llm/capabilities';
export type ToolPlanOptions = {
    provider?: ToolPlannerProvider;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    copilotReasoningEffort?: string;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    memoryContext?: string;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    executedTools?: string[];
    docHeadings?: string[];
    blockCount?: number;
    zaiModels?: ZaiModelId[];
    zaiApiKey?: string;
    codexToken?: string;
    codexModel?: string;
    codexReasoningEffort?: string;
    codexManagedWebSearchEnabled?: boolean;
    codexNativeWebSearchEnabled?: boolean;
    codexNativeWebSearchMode?: 'cached' | 'live';
    disableEnrichment?: boolean;
    skills?: import('@/lib/skills').Skill[];
    ollamaBaseUrl?: string;
    ollamaModelId?: string;
    deepseekModel?: string;
    deepseekApiKey?: string;
    sessionId?: string;
    history?: import('@/lib/llm').LLMMessage[];
    citationStyle?: CitationStyle;
    providerCapabilities?: ProviderCapabilities;
};

export function buildToolPlanOptions(params: {
    providerGenerationConfig: ProviderGenerationConfig;
    effectiveApiKey?: string;
    bodyApiKey?: string;
    memoryContext: string;
    executedToolNames: string[];
    docHeadings: string[];
    blockCount?: number;
    codexManagedWebSearchEnabled: boolean;
    disableEnrichment?: boolean;
    skills?: import('@/lib/skills').Skill[];
    sessionId?: string;
    history?: import('@/lib/llm').LLMMessage[];
    citationStyle?: CitationStyle;
}): ToolPlanOptions {
    return {
        provider: params.providerGenerationConfig.provider as ToolPlannerProvider | undefined,
        apiKey: params.effectiveApiKey,
        zaiApiKey: params.providerGenerationConfig.provider === 'zai' ? params.bodyApiKey : undefined,
        githubToken: params.providerGenerationConfig.githubToken,
        copilotModel: params.providerGenerationConfig.copilotModel,
        copilotReasoningEffort: params.providerGenerationConfig.copilotReasoningEffort,
        fallbackModels: params.providerGenerationConfig.fallbackModels,
        cliFallbackToApiEnabled: params.providerGenerationConfig.cliFallbackToApiEnabled,
        memoryContext: params.memoryContext,
        claudeCodePath: params.providerGenerationConfig.claudeCodePath,
        claudeCodeModel: params.providerGenerationConfig.claudeCodeModel,
        zaiModels: params.providerGenerationConfig.zaiModels,
        executedTools: params.executedToolNames,
        docHeadings: params.docHeadings,
        blockCount: params.blockCount,
        codexToken: params.providerGenerationConfig.codexToken,
        codexModel: params.providerGenerationConfig.codexModel,
        codexReasoningEffort: params.providerGenerationConfig.codexReasoningEffort,
        codexManagedWebSearchEnabled: params.codexManagedWebSearchEnabled,
        codexNativeWebSearchEnabled: params.providerGenerationConfig.codexNativeWebSearchEnabled,
        codexNativeWebSearchMode: params.providerGenerationConfig.codexNativeWebSearchMode,
        disableEnrichment: params.disableEnrichment,
        skills: params.skills,
        ollamaBaseUrl: params.providerGenerationConfig.ollamaBaseUrl,
        ollamaModelId: params.providerGenerationConfig.ollamaModelId,
        deepseekModel: params.providerGenerationConfig.deepseekModel,
        deepseekApiKey: params.providerGenerationConfig.provider === 'deepseek' ? params.bodyApiKey : undefined,
        sessionId: params.sessionId,
        history: params.history,
        citationStyle: params.citationStyle,
        providerCapabilities: params.providerGenerationConfig.providerCapabilities ?? getProviderCapabilities(params.providerGenerationConfig.provider),
    };
}

export async function planToolCalls(
    message: string,
    selectedTextOrDocTitle: string,
    docTitleOrOptions: string | ToolPlanOptions,
    optionsOrToolContext?: ToolPlanOptions | string,
    maybeToolContext: string = '',
): Promise<ToolCall[] | null> {
    const legacySignature = typeof docTitleOrOptions === 'object';
    const selectedText = legacySignature ? '' : selectedTextOrDocTitle;
    const docTitle = legacySignature ? selectedTextOrDocTitle : docTitleOrOptions;
    const options = (legacySignature ? docTitleOrOptions : optionsOrToolContext) as ToolPlanOptions | undefined ?? {};
    const toolContext = legacySignature
        ? (typeof optionsOrToolContext === 'string' ? optionsOrToolContext : '')
        : maybeToolContext;

    const availableTools = getAvailableToolDeclarations(options);
    const availableToolNamesSet = new Set<string>(availableTools.map(tool => tool.name));
    const normalizeWithHeuristic = (plannedCalls: ToolCall[] | null | undefined): ToolCall[] | null => {
        const heuristicPlan = buildHeuristicToolPlan(message, {
            sessionId: options.sessionId,
            availableToolNames: availableToolNamesSet,
        });
        if (heuristicPlan) return heuristicPlan;
        const normalized = normalizePlannedCalls(plannedCalls?.filter(call => availableToolNamesSet.has(call.name)) ?? plannedCalls);
        const schemaValid = filterToolCallsByDeclaredSchema(normalized, availableTools);
        if (schemaValid && schemaValid.length > 0) return schemaValid;
        return null;
    };
    const memoryContext = options.memoryContext ?? '';
    const executedTools = options.executedTools ?? [];
    const docHeadings = options.docHeadings ?? [];
    const blockCount = options.blockCount;
    const skills = options.skills;
    const providerCapabilities = options.providerCapabilities ?? getProviderCapabilities(options.provider);

    if (options.provider === 'github-copilot' && options.githubToken?.trim()) {
        const plannedCalls = await planToolCallsWithCopilot(
            message, selectedText, docTitle, options.githubToken!, availableTools, options.copilotModel, options.copilotReasoningEffort,
            toolContext, memoryContext, executedTools, docHeadings, blockCount, options.zaiModels,
            Boolean(options.disableEnrichment), skills, options.history, options.citationStyle,
        );

        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'gemini-cli') {
        const plannedCalls = await planToolCallsWithCli(
            message, selectedText, docTitle, availableTools, normalizeGeminiRestFallbackModels(options.fallbackModels),
            options.apiKey, Boolean(options.cliFallbackToApiEnabled),
            toolContext, memoryContext, executedTools, docHeadings, blockCount, options.zaiModels,
            Boolean(options.disableEnrichment), skills, options.history, options.citationStyle,
        );

        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'claude-code') {
        const plannedCalls = await planToolCallsWithClaudeCode(
            message, selectedText, docTitle, availableTools, options.claudeCodePath, options.claudeCodeModel,
            toolContext, memoryContext, executedTools, docHeadings, blockCount,
            Boolean(options.disableEnrichment), skills, options.history, options.citationStyle,
        );
        return normalizeWithHeuristic(plannedCalls);
    }


    if (options.provider === 'zai' && (options.zaiApiKey || options.apiKey)) {
        const plannedCalls = await planToolCallsWithZai(
            message, selectedText, docTitle, (options.zaiApiKey || options.apiKey)!, availableTools, options.zaiModels,
            toolContext, memoryContext, executedTools, docHeadings, blockCount,
            Boolean(options.disableEnrichment), skills, options.history, options.citationStyle,
        );

        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'openai-codex' && options.codexToken) {
        const plannedCalls = await planToolCallsWithCodex(
            message,
            selectedText,
            docTitle,
            options.codexToken!,
            options.codexModel,
            options.codexReasoningEffort,
            providerCapabilities.supportsNativeWebSearch && options.codexNativeWebSearchEnabled === true,
            options.codexNativeWebSearchMode === 'live' ? 'live' : 'cached',
            availableTools,
            toolContext, memoryContext, executedTools, docHeadings, blockCount,
            Boolean(options.disableEnrichment), skills, options.history, options.citationStyle,
        );

        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'ollama') {
        const plannedCalls = await planToolCallsWithOllama(
            message,
            selectedText,
            docTitle,
            availableTools,
            options.ollamaBaseUrl,
            options.ollamaModelId,
            options.deepseekModel,
            toolContext,
            memoryContext,
            executedTools,
            docHeadings,
            blockCount,
            Boolean(options.disableEnrichment),
            skills,
            options.history,
            options.citationStyle,
        );
        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.provider === 'deepseek' && options.deepseekApiKey) {
        const plannedCalls = await planToolCallsWithDeepSeek(
            message,
            selectedText,
            docTitle,
            availableTools,
            options.deepseekApiKey,
            options.deepseekModel,
            toolContext,
            memoryContext,
            executedTools,
            docHeadings,
            blockCount,
            Boolean(options.disableEnrichment),
            skills,
            options.history,
            options.citationStyle,
        );
        return normalizeWithHeuristic(plannedCalls);
    }

    if (options.apiKey) {
        const fallbackModels = normalizeGeminiRestFallbackModels(options.fallbackModels);
        const plannedCalls = await planToolCallsWithRest(
            message, selectedText, docTitle, options.apiKey!, availableTools, fallbackModels,
            toolContext, memoryContext, executedTools, docHeadings, blockCount, options.zaiModels,
            Boolean(options.disableEnrichment), skills, options.history, options.citationStyle,
        );
        return normalizeWithHeuristic(plannedCalls);
    }

    return buildHeuristicToolPlan(message, {
        sessionId: options.sessionId,
        availableToolNames: availableToolNamesSet,
    });
}

