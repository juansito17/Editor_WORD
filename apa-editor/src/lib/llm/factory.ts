import type { LLMProvider, GeminiRestModelId, ZaiModelId, ZaiEndpointId } from './types';
import { DEFAULT_GEMINI_REST_FALLBACK_MODELS } from './types';
import { GeminiRestProvider } from './providers/gemini-rest';
import { GeminiCliProvider } from './providers/gemini-cli';
import { GitHubCopilotProvider } from './providers/github-copilot';
import { ClaudeCodeProvider } from './providers/claude-code';
import { ZaiProvider } from './providers/zai';
import { OpenAICodexProvider } from './providers/openai-codex';
import type { OpenAICodexModelId } from './providers/openai-codex';

export interface LLMProviderConfig {
    type: string | undefined;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    zaiModels?: ZaiModelId[];
    zaiEndpointId?: ZaiEndpointId;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    /** OpenAI Codex: OAuth Bearer token */
    codexToken?: string;
    /** OpenAI Codex: ID del modelo (default: codex-mini-latest) */
    codexModel?: OpenAICodexModelId;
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

        case 'zai':
            return new ZaiProvider(config.apiKey, config.zaiModels);

        case 'openai-codex':
            return new OpenAICodexProvider(config.codexToken, config.codexModel);

        default:
            // gemini (REST API) es el default
            return new GeminiRestProvider(config.apiKey, models);
    }
}
