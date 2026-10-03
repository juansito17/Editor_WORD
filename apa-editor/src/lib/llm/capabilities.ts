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
        toolMode: 'native',
        supportsParallelToolCalls: true,
        reasoningReplay: 'deepseek-reasoning-content',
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

PROVIDER_CAPABILITIES['openai-api'] = { ...PROVIDER_CAPABILITIES['openai-codex'], toolMode: 'native', reasoningReplay: 'none' };
PROVIDER_CAPABILITIES['anthropic-api'] = { ...PROVIDER_CAPABILITIES['gemini-api'], defaultThinkingLevel: undefined };

export interface ModelCapabilities extends ProviderCapabilities {
    input: readonly ('text' | 'image' | 'pdf' | 'audio' | 'video')[];
    maxOutputTokens?: number;
    availability: 'documented' | 'verified';
}

/** Capabilities are restricted by the transport, even when the vendor model can do more. */
export function getModelCapabilities(provider: string, model = '', endpoint = ''): ModelCapabilities {
    const base = getProviderCapabilities(provider);
    let input: ModelCapabilities['input'] = ['text'];
    let maxOutputTokens: number | undefined;
    let toolMode = base.toolMode;
    if (provider === 'gemini-api') {
        input = /gemma/.test(model) ? ['text', 'image'] : ['text', 'image', 'pdf', 'audio', 'video'];
        maxOutputTokens = 65536;
    } else if (['gemini-cli', 'claude-code', 'github-copilot'].includes(provider)) input = ['text', 'image'];
    else if (['openai-api', 'openai-codex', 'anthropic-api'].includes(provider)) {
        input = /^o3$/.test(model) ? ['text'] : ['text', 'image', 'pdf'];
        maxOutputTokens = provider === 'anthropic-api' ? 64000 : 128000;
    } else if (provider === 'deepseek') {
        input = /flash|chat|reasoner/.test(model) && !/v4-pro/.test(model) ? ['text', 'image'] : ['text'];
        maxOutputTokens = 393216;
    } else if (provider === 'zai') {
        input = /flashx?|v/.test(model) ? ['text', 'image'] : ['text'];
        maxOutputTokens = 131072;
        if (endpoint.includes('coding') && model === 'glm-5.3-flashx') toolMode = 'text';
    } else if (provider === 'ollama') {
        // Runtime discovery can override this conservative offline estimate.
        input = /gemma[34]|qwen3\.5|llava|vision/.test(model) ? ['text', 'image'] : ['text'];
        toolMode = /qwen|llama3\.[123]|mistral|gpt-oss/.test(model) ? 'native' : 'text';
    }
    return { ...base, toolMode, input, maxOutputTokens, availability: 'documented' };
}

export function getProviderCapabilities(provider: string | undefined): ProviderCapabilities {
    return provider ? PROVIDER_CAPABILITIES[provider] ?? DEFAULT_CAPABILITIES : DEFAULT_CAPABILITIES;
}

export function getProviderToolMode(provider: string | undefined): ProviderToolMode {
    return getProviderCapabilities(provider).toolMode;
}
