import type { LLMProvider, GeminiRestModelId } from './types';
import { DEFAULT_GEMINI_REST_FALLBACK_MODELS } from './types';
import { GeminiRestProvider } from './providers/gemini-rest';
import { GeminiCliProvider } from './providers/gemini-cli';
import { GitHubCopilotProvider } from './providers/github-copilot';
import { ClaudeCodeProvider } from './providers/claude-code';

export interface LLMProviderConfig {
    type: string | undefined;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    claudeCodePath?: string;
    claudeCodeModel?: string;
}

/**
 * Crea el LLMProvider correspondiente según el tipo de provider.
 * Inspirado en el factory pattern de Cline (buildApiHandler).
 */
export function createProvider(config: LLMProviderConfig): LLMProvider {
    const models = config.fallbackModels ?? [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];

    switch (config.type) {
        case 'claude-code':
            return new ClaudeCodeProvider(config.claudeCodePath, config.claudeCodeModel);

        case 'gemini-cli':
            return new GeminiCliProvider(
                models,
                config.apiKey,
                config.cliFallbackToApiEnabled ?? false,
            );

        case 'github-copilot':
            return new GitHubCopilotProvider(config.githubToken ?? '', config.copilotModel);

        default:
            // gemini (REST API) es el default
            return new GeminiRestProvider(config.apiKey, models);
    }
}
