import { ANTHROPIC_API_MODEL_OPTIONS, DEFAULT_CODEX_MODEL_ID, DEFAULT_ZAI_MODELS, DEEPSEEK_DEFAULT_MODEL, OPENAI_API_MODEL_OPTIONS } from './modelCatalog';
import type { ProviderAccessConfig } from './types';

export function providerAccessConfig(input: ProviderAccessConfig): ProviderAccessConfig {
    return { openaiApiKey: input.openaiApiKey, anthropicApiKey: input.anthropicApiKey, apiModel: input.apiModel, nativeWebSearchEnabled: input.nativeWebSearchEnabled, zaiEndpointId: input.zaiEndpointId };
}
export function selectedProviderModel(provider: string, config: Record<string, any>): string {
    switch (provider) {
        case 'openai-api': return config.apiModel || OPENAI_API_MODEL_OPTIONS[0];
        case 'anthropic-api': return config.apiModel || ANTHROPIC_API_MODEL_OPTIONS[0];
        case 'openai-codex': return config.codexModel || DEFAULT_CODEX_MODEL_ID;
        case 'github-copilot': return config.copilotModel || 'auto';
        case 'claude-code': return config.claudeCodeModel || 'claude-sonnet-5';
        case 'zai': return config.zaiModels?.[0] || DEFAULT_ZAI_MODELS[0];
        case 'deepseek': return config.deepseekModel || DEEPSEEK_DEFAULT_MODEL;
        case 'ollama': return config.modelId || config.ollamaModelId || 'llama3.3';
        default: return config.fallbackModels?.[0] || 'gemini-3.8-flash';
    }
}
