import type { LLMProviderConfig } from '@/lib/llm/factory';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import { getProviderCapabilities, type ProviderCapabilities } from '@/lib/llm/capabilities';

export type ProviderGenerationConfig = {
    automaticCapabilities?: boolean;
    managedWebSearchEnabled?: boolean;
    searchEngine?: import('@/lib/media/searchEngine').SearchEngine;
    signal?: AbortSignal;
    provider: string | undefined;
    apiKey?: string;
    attachments?: import('@/lib/media/types').MediaAttachment[];
    openaiApiKey?: string;
    anthropicApiKey?: string;
    apiModel?: string;
    nativeWebSearchEnabled?: boolean;
    zaiSearchApiKey?: string;
    alternativeSearchApiKey?: string;
    zaiEndpointId?: import('@/lib/llm/types').ZaiEndpointId;
    githubToken?: string;
    copilotModel?: string;
    copilotReasoningEffort?: string;
    fallbackModels: GeminiRestModelId[];
    cliFallbackToApiEnabled: boolean;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    zaiModels?: ZaiModelId[];
    codexToken?: string;
    codexModel?: string;
    codexReasoningEffort?: string;
    codexTextVerbosity?: 'low' | 'medium' | 'high';
    codexNativeWebSearchEnabled?: boolean;
    codexNativeWebSearchMode?: 'cached' | 'live';
    codexNativeWebSearchAllowedDomains?: string[];
    codexNativeWebSearchContextSize?: 'low' | 'medium' | 'high';
    codexNativeWebSearchUserLocation?: {
        country?: string;
        region?: string;
        city?: string;
        timezone?: string;
    };
    ollamaBaseUrl?: string;
    ollamaModelId?: string;
    deepseekModel?: string;
    providerCapabilities?: ProviderCapabilities;
};

export async function generateWithProvider(params: {
    prompt: string;
    systemPrompt: string;
    signal?: AbortSignal;
} & ProviderGenerationConfig): Promise<string> {
    const { createProvider } = await import('@/lib/llm');
    const llm = createProvider({
        type: params.provider,
        openaiApiKey: params.openaiApiKey,
        anthropicApiKey: params.anthropicApiKey,
        apiModel: params.apiModel,
        nativeWebSearchEnabled: params.nativeWebSearchEnabled,
        zaiEndpointId: params.zaiEndpointId,
        apiKey: params.apiKey,
        githubToken: params.githubToken,
        copilotModel: params.copilotModel,
        copilotReasoningEffort: params.copilotReasoningEffort,
        fallbackModels: params.fallbackModels,
        cliFallbackToApiEnabled: params.cliFallbackToApiEnabled,
        claudeCodePath: params.claudeCodePath,
        claudeCodeModel: params.claudeCodeModel,
        zaiModels: params.zaiModels,
        codexToken: params.codexToken,
        codexModel: params.codexModel,
        codexReasoningEffort: params.codexReasoningEffort,
        codexTextVerbosity: params.codexTextVerbosity,
        codexNativeWebSearchEnabled: params.codexNativeWebSearchEnabled,
        codexNativeWebSearchMode: params.codexNativeWebSearchMode,
        codexNativeWebSearchAllowedDomains: params.codexNativeWebSearchAllowedDomains,
        codexNativeWebSearchContextSize: params.codexNativeWebSearchContextSize,
        ollamaBaseUrl: params.ollamaBaseUrl,
        ollamaModelId: params.ollamaModelId,
        deepseekModel: params.deepseekModel,
    });
    return llm.complete(params.systemPrompt, [{ role: 'user', content: params.prompt }], { signal: params.signal });
}

export function createProviderSummaryGenerator(params: Omit<Parameters<typeof generateWithProvider>[0], 'prompt' | 'systemPrompt' | 'signal'>, requestSignal?: AbortSignal) {
    return (systemPrompt: string, prompt: string, signal?: AbortSignal) =>
        generateWithProvider({
            ...params,
            nativeWebSearchEnabled: false,
            prompt,
            systemPrompt,
            signal: signal && requestSignal ? AbortSignal.any([signal, requestSignal]) : signal ?? requestSignal,
        });
}

export function buildProviderGenerationConfig(params: {
    provider: string | undefined;
    bodyApiKey: unknown;
    githubToken?: string;
    copilotModel: unknown;
    copilotReasoningEffort: unknown;
    fallbackModels: GeminiRestModelId[];
    cliFallbackToApiEnabled: boolean;
    claudeCodePath: unknown;
    claudeCodeModel: unknown;
    zaiModels: ZaiModelId[] | undefined;
    codexToken?: string;
    codexModel: unknown;
    codexReasoningEffort: unknown;
    codexTextVerbosity: unknown;
    codexNativeWebSearchOptions: {
        codexNativeWebSearchEnabled: boolean;
        codexNativeWebSearchMode: 'cached' | 'live';
        codexNativeWebSearchAllowedDomains?: string[];
        codexNativeWebSearchContextSize?: 'low' | 'medium' | 'high';
    };
    ollamaBaseUrl: unknown;
    ollamaModelId: unknown;
    deepseekModel: unknown;
}): ProviderGenerationConfig {
    const providerCapabilities = getProviderCapabilities(params.provider);
    return {
        provider: params.provider,
        apiKey: params.bodyApiKey as string | undefined,
        githubToken: params.githubToken,
        copilotModel: params.copilotModel as string | undefined,
        copilotReasoningEffort: params.copilotReasoningEffort as string | undefined,
        fallbackModels: params.fallbackModels,
        cliFallbackToApiEnabled: params.cliFallbackToApiEnabled,
        claudeCodePath: params.claudeCodePath as string | undefined,
        claudeCodeModel: params.claudeCodeModel as string | undefined,
        zaiModels: params.zaiModels,
        codexToken: params.codexToken,
        codexModel: params.codexModel as string | undefined,
        codexReasoningEffort: params.codexReasoningEffort as string | undefined,
        codexTextVerbosity: params.codexTextVerbosity as 'low' | 'medium' | 'high' | undefined,
        ...params.codexNativeWebSearchOptions,
        ollamaBaseUrl: typeof params.ollamaBaseUrl === 'string' ? params.ollamaBaseUrl : undefined,
        ollamaModelId: typeof params.ollamaModelId === 'string' ? params.ollamaModelId : undefined,
        deepseekModel: typeof params.deepseekModel === 'string' ? params.deepseekModel : undefined,
        providerCapabilities,
    };
}

export function toCreateProviderConfig(config: ProviderGenerationConfig): LLMProviderConfig {
    return {
        type: config.provider,
        zaiModels: config.zaiModels,
        zaiEndpointId: config.zaiEndpointId,
        openaiApiKey: config.openaiApiKey,
        anthropicApiKey: config.anthropicApiKey,
        apiModel: config.apiModel,
        nativeWebSearchEnabled: config.nativeWebSearchEnabled,
        apiKey: config.apiKey,
        githubToken: config.githubToken,
        copilotModel: config.copilotModel,
        copilotReasoningEffort: config.copilotReasoningEffort,
        fallbackModels: config.fallbackModels,
        cliFallbackToApiEnabled: config.cliFallbackToApiEnabled,
        claudeCodePath: config.claudeCodePath,
        claudeCodeModel: config.claudeCodeModel,
        codexToken: config.codexToken,
        codexModel: config.codexModel,
        codexReasoningEffort: config.codexReasoningEffort,
        codexTextVerbosity: config.codexTextVerbosity,
        codexNativeWebSearchEnabled: config.codexNativeWebSearchEnabled,
        codexNativeWebSearchMode: config.codexNativeWebSearchMode,
        codexNativeWebSearchAllowedDomains: config.codexNativeWebSearchAllowedDomains,
        codexNativeWebSearchContextSize: config.codexNativeWebSearchContextSize,
        codexNativeWebSearchUserLocation: config.codexNativeWebSearchUserLocation,
        ollamaBaseUrl: config.ollamaBaseUrl,
        ollamaModelId: config.ollamaModelId,
        deepseekModel: config.deepseekModel,
    };
}

export function toToolProviderInput(config: ProviderGenerationConfig, params?: {
    deepseekApiKey?: string;
}): ProviderGenerationConfig & { deepseekApiKey?: string } {
    return {
        ...config,
        providerCapabilities: config.providerCapabilities ?? getProviderCapabilities(config.provider),
        deepseekApiKey: params?.deepseekApiKey,
    };
}
