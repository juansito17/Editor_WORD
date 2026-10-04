import { MEDIA_MODELS, type MediaOperation, type MediaProvider } from '@/lib/media/types';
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
    // Native tools through the Agent SDK (in-process MCP server).
    'claude-code': {
        ...DEFAULT_CAPABILITIES,
        toolMode: 'native',
        supportsParallelToolCalls: true,
    },
    'gemini-cli': {
        toolMode: 'native',
        supportsParallelToolCalls: true,
        reasoningReplay: 'none',
        defaultThinkingLevel: 'medium',
        supportsNativeWebSearch: false,
    },
};

PROVIDER_CAPABILITIES['openai-api'] = { ...PROVIDER_CAPABILITIES['openai-codex'], toolMode: 'native' };
PROVIDER_CAPABILITIES['anthropic-api'] = { ...PROVIDER_CAPABILITIES['gemini-api'], defaultThinkingLevel: undefined, supportsNativeWebSearch: true };

export interface ModelCapabilities extends ProviderCapabilities {
    input: readonly ('text' | 'image' | 'pdf' | 'audio' | 'video')[];
    output: readonly ('text' | 'image' | 'audio' | 'video')[];
    maxInputBytes: number;
    maxOutputTokens?: number;
    generation?: readonly MediaOperation[];
    reasoning?: { supported: boolean; defaultLevel?: ProviderCapabilities['defaultThinkingLevel'] };
    contextWindowTokens?: number;
    availability: 'documented' | 'verified';
}
const discoveredCapabilities = new Map<string, { capabilities: ModelCapabilities; expires: number }>();
export function setDiscoveredModelCapabilities(provider: string, model: string, endpoint: string, capabilities: ModelCapabilities) {
    if (discoveredCapabilities.size > 200) discoveredCapabilities.clear();
    discoveredCapabilities.set(`${provider}:${endpoint}:${model}`, { capabilities, expires: Date.now() + 600000 });
}

/** Capabilities are restricted by the transport, even when the vendor model can do more. */
export function getModelCapabilities(provider: string, model = '', endpoint = ''): ModelCapabilities {
    const discovered = discoveredCapabilities.get(`${provider}:${endpoint}:${model}`);
    if (discovered && discovered.expires > Date.now()) return discovered.capabilities;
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
        maxOutputTokens = provider === 'anthropic-api' && !/^claude-(?:sonnet-5|opus-5|fable-|mythos-)/.test(model) ? 64000 : 128000;
    } else if (provider === 'deepseek') {
        input = /flash|chat|reasoner/.test(model) && !/v4-pro/.test(model) ? ['text', 'image'] : ['text'];
        maxOutputTokens = 393216;
    } else if (provider === 'zai') {
        input = /^glm-5\.3-flashx?$|^glm-5v|^glm-4\.[56]v/.test(model) ? ['text', 'image'] : ['text'];
        maxOutputTokens = 131072;
        if (endpoint.includes('coding') && model === 'glm-5.3-flashx') toolMode = 'text';
    } else if (provider === 'ollama') {
        // Runtime discovery can override this conservative offline estimate.
        input = /gemma[34]|qwen3\.5|llava|vision/.test(model) ? ['text', 'image'] : ['text'];
        toolMode = /qwen|llama3\.[123]|mistral|gpt-oss/.test(model) ? 'native' : 'text';
    }
    const generation = Object.entries(MEDIA_MODELS[provider as MediaProvider] ?? {}).filter(([, ids]) => ids.includes(model)).map(([operation]) => operation as MediaOperation);
    const output: ModelCapabilities['output'] = generation.some(operation => operation.includes('image')) ? ['image'] : generation.includes('speech') ? ['audio'] : generation.some(operation => operation.includes('video')) ? ['video'] : ['text'];
    if (generation.length && !generation.includes('transcribe')) input = generation.includes('edit-video') ? ['text', 'image', 'video'] : generation.includes('edit-image') ? ['text', 'image'] : ['text'];
    const contextWindowTokens = provider === 'zai' && /^glm-5\.[23]/.test(model) ? 1048576 : provider.startsWith('openai-') && model === 'gpt-6.1-sol' ? 1050000 : provider === 'anthropic-api' && /^claude-(?:sonnet-5|opus-5|fable-|mythos-)/.test(model) ? 1000000 : undefined;
    const defaultThinkingLevel = provider === 'anthropic-api' ? /^claude-(?:sonnet-5|fable-)/.test(model) ? 'high' : /^claude-opus-5/.test(model) ? 'medium' : undefined : base.defaultThinkingLevel;
    return { ...base, defaultThinkingLevel, toolMode, supportsNativeWebSearch: provider === 'gemini-api' ? /^gemini-3[.-]/.test(model) : base.supportsNativeWebSearch, input, output, generation, reasoning: { supported: !!defaultThinkingLevel || provider === 'anthropic-api', defaultLevel: defaultThinkingLevel }, contextWindowTokens, maxInputBytes: (provider.startsWith('gemini-') ? 14 : 20) * 1024 * 1024, maxOutputTokens, availability: 'documented' };
}

export function getProviderCapabilities(provider: string | undefined): ProviderCapabilities {
    return provider ? PROVIDER_CAPABILITIES[provider] ?? DEFAULT_CAPABILITIES : DEFAULT_CAPABILITIES;
}

export function getProviderToolMode(provider: string | undefined): ProviderToolMode {
    return getProviderCapabilities(provider).toolMode;
}
