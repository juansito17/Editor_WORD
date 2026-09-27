export type ProviderToolMode = 'native' | 'text' | 'hybrid';

export type ProviderReasoningReplay =
    | 'none'
    | 'deepseek-reasoning-content'
    | 'codex-encrypted-content';

export interface ProviderCapabilities {
    toolMode: ProviderToolMode;
    supportsParallelToolCalls: boolean;
    reasoningReplay: ProviderReasoningReplay;
    defaultThinkingLevel?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    supportsNativeWebSearch: boolean;
}

const DEFAULT_CAPABILITIES: ProviderCapabilities = {
    toolMode: 'text',
    supportsParallelToolCalls: false,
    reasoningReplay: 'none',
    supportsNativeWebSearch: false,
};

const PROVIDER_CAPABILITIES: Record<string, ProviderCapabilities> = {
    'gemini-api': {
        toolMode: 'native',
        supportsParallelToolCalls: true,
        reasoningReplay: 'none',
        defaultThinkingLevel: 'medium',
        supportsNativeWebSearch: false,
    },
    'github-copilot': {
        toolMode: 'native',
        supportsParallelToolCalls: true,
        reasoningReplay: 'none',
        defaultThinkingLevel: 'medium',
        supportsNativeWebSearch: false,
    },
    deepseek: {
        toolMode: 'hybrid',
        supportsParallelToolCalls: true,
        reasoningReplay: 'deepseek-reasoning-content',
        defaultThinkingLevel: 'high',
        supportsNativeWebSearch: false,
    },
    'openai-codex': {
        toolMode: 'hybrid',
        supportsParallelToolCalls: true,
        reasoningReplay: 'codex-encrypted-content',
        defaultThinkingLevel: 'medium',
        supportsNativeWebSearch: true,
    },
    ollama: {
        ...DEFAULT_CAPABILITIES,
        toolMode: 'text',
    },
    zai: {
        ...DEFAULT_CAPABILITIES,
        toolMode: 'text',
        defaultThinkingLevel: 'medium',
    },
    'claude-code': {
        ...DEFAULT_CAPABILITIES,
        toolMode: 'text',
    },
    'gemini-cli': {
        toolMode: 'native',
        supportsParallelToolCalls: true,
        reasoningReplay: 'none',
        defaultThinkingLevel: 'medium',
        supportsNativeWebSearch: false,
    },
};

export function getProviderCapabilities(provider: string | undefined): ProviderCapabilities {
    return provider ? PROVIDER_CAPABILITIES[provider] ?? DEFAULT_CAPABILITIES : DEFAULT_CAPABILITIES;
}

export function getProviderToolMode(provider: string | undefined): ProviderToolMode {
    return getProviderCapabilities(provider).toolMode;
}
