'use client';
/**
 * registry.client.ts — Metadatos UI para cada provider.
 * Importar solo desde componentes React (client-side).
 *
 * Para agregar un nuevo provider:
 * 1. Crear providers/mi-provider.ts con la clase + miProviderDefinition
 * 2. Agregar miProviderDefinition al PROVIDER_REGISTRY en registry.ts
 * 3. Agregar la entrada UI aquí abajo
 */

import type { AiProviderId } from './registry';

export interface ProviderUIDefinition {
    id: AiProviderId;
    /** Label para el radio button */
    label: string;
    /** Descripción corta */
    description: string;
    /**
     * Claves de localStorage que este provider usa.
     * key = nombre semántico, value = clave en localStorage.
     */
    localStorageKeys: Record<string, string>;
    /** Valores por defecto cuando localStorage está vacío */
    defaults: Record<string, unknown>;
    /**
     * Construye los campos del payload del fetch para este provider.
     * Llamado en page.tsx antes de hacer el request.
     */
    buildPayload(config: Record<string, unknown>): Record<string, unknown>;
}

export const PROVIDER_UI_REGISTRY: ProviderUIDefinition[] = [
    {
        id: 'gemini-api',
        label: 'Gemini API',
        description: 'Gemini API oficial (REST)',
        localStorageKeys: { apiKey: 'apa-api-key', fallbackModels: 'apa-gemini-fallback-models' },
        defaults: {},
        buildPayload: (config) => ({ apiKey: config.apiKey || undefined }),
    },
    {
        id: 'gemini-cli',
        label: 'Gemini CLI',
        description: 'Gemini CLI (OAuth, sin API key)',
        localStorageKeys: { apiKey: 'apa-api-key', fallbackModels: 'apa-gemini-cli-fallback-models' },
        defaults: {},
        buildPayload: (config) => ({ apiKey: config.apiKey || undefined }),
    },
    {
        id: 'github-copilot',
        label: 'GitHub Copilot',
        description: 'GitHub Copilot (VS Code / OpenAI-compatible)',
        localStorageKeys: { githubToken: 'apa-api-key', copilotModel: 'apa-copilot-model' },
        defaults: {},
        buildPayload: (config) => ({ githubToken: config.githubToken || undefined, copilotModel: config.copilotModel || undefined }),
    },
    {
        id: 'claude-code',
        label: 'Claude (suscripción)',
        description: 'Tu plan de Claude vía el login de Claude Code',
        localStorageKeys: { claudeCodePath: 'apa-api-key', claudeCodeModel: 'apa-claude-code-model' },
        defaults: {},
        buildPayload: (config) => ({ claudeCodePath: config.claudeCodePath || undefined, claudeCodeModel: config.claudeCodeModel || undefined }),
    },
    {
        id: 'zai',
        label: 'Z.AI',
        description: 'Z.AI (GLM models)',
        localStorageKeys: { apiKey: 'apa-zai-api-key', zaiModel: 'apa-zai-model' },
        defaults: {},
        buildPayload: (config) => ({ apiKey: config.apiKey || undefined, zaiModels: config.zaiModel ? [config.zaiModel] : undefined }),
    },
    {
        id: 'openai-codex',
        label: 'GPT Codex',
        description: 'GPT Codex (ChatGPT backend)',
        localStorageKeys: {
            codexToken: 'apa-codex-token',
            codexModel: 'apa-codex-model',
            codexReasoningEffort: 'apa-codex-reasoning-effort',
            codexTextVerbosity: 'apa-codex-text-verbosity',
            codexNativeWebSearchMode: 'apa-codex-native-web-search-mode',
            codexNativeWebSearchContextSize: 'apa-codex-native-web-search-context-size',
            codexNativeWebSearchAllowedDomains: 'apa-codex-native-web-search-domains',
        },
        defaults: {},
        buildPayload: (config) => ({
            codexToken: config.codexToken || undefined,
            codexModel: config.codexModel || undefined,
            codexReasoningEffort: config.codexReasoningEffort || undefined,
            codexTextVerbosity: config.codexTextVerbosity || undefined,
            codexNativeWebSearchMode: config.codexNativeWebSearchMode || undefined,
            codexNativeWebSearchContextSize: config.codexNativeWebSearchContextSize || undefined,
            codexNativeWebSearchAllowedDomains: config.codexNativeWebSearchAllowedDomains || undefined,
        }),
    },
    {
        id: 'deepseek',
        label: 'DeepSeek',
        description: 'DeepSeek API (OpenAI-compatible)',
        localStorageKeys: { apiKey: 'apa-deepseek-api-key', deepseekModel: 'apa-deepseek-model' },
        defaults: {},
        buildPayload: (config) => ({ apiKey: config.apiKey || undefined, deepseekModel: config.deepseekModel || undefined }),
    },
];

export function getProviderUI(id: string | undefined): ProviderUIDefinition | undefined {
    return PROVIDER_UI_REGISTRY.find(p => p.id === id);
}

PROVIDER_UI_REGISTRY.push(
    { id: 'ollama', label: 'Ollama', description: 'Servidor local', localStorageKeys: { ollamaBaseUrl: 'apa-ollama-base-url', ollamaModelId: 'apa-ollama-model' }, defaults: {}, buildPayload: config => ({ ollamaBaseUrl: config.ollamaBaseUrl, ollamaModelId: config.ollamaModelId }) },
    ...(['openai-api', 'anthropic-api'] as const).map(id => ({ id, label: id === 'openai-api' ? 'OpenAI API' : 'Anthropic API', description: 'Acceso oficial con credencial independiente', localStorageKeys: {}, defaults: {}, buildPayload: (config: Record<string, unknown>) => ({ apiModel: config.apiModel, [id === 'openai-api' ? 'openaiApiKey' : 'anthropicApiKey']: config[id === 'openai-api' ? 'openaiApiKey' : 'anthropicApiKey'] }) })),
);
