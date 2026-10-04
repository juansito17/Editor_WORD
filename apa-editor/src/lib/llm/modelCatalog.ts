/**
 * Catálogo de modelos seleccionables por la aplicación.
 *
 * Las APIs cambian con frecuencia. Este archivo contiene únicamente modelos
 * de texto que el editor puede usar con su transporte actual; los endpoints
 * especializados (audio, imagen, embeddings, etc.) no deben aparecer en los
 * selectores de chat.
 *
 * Los alias históricos se normalizan aquí para que una sesión antigua no
 * termine enviando silenciosamente un identificador retirado al proveedor.
 */

export const GEMINI_REST_MODEL_OPTIONS = [
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.1-pro-preview',
    'gemini-3-flash-preview',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-2.5-flash-lite',
] as const;

export type GeminiRestModelId = typeof GEMINI_REST_MODEL_OPTIONS[number] | (string & {});

export const GEMINI_CLI_MODEL_OPTIONS = [
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-pro-preview',
    'gemini-3-flash-preview',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash-lite',
] as const;

export const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
];

export const DEFAULT_GEMINI_CLI_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-3.8-flash',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.1-flash-lite',
];

/** Modelos de texto disponibles para la búsqueda auxiliar con Gemini. */
export const WEB_SEARCH_MODEL_OPTIONS = [
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash-lite',
] as const;

export type WebSearchModelId = typeof WEB_SEARCH_MODEL_OPTIONS[number];
export const DEFAULT_WEB_SEARCH_PRIMARY_MODEL: WebSearchModelId = 'gemini-3.8-flash';

const GEMINI_MODEL_ALIASES: Record<string, GeminiRestModelId> = {
    'gemini-3.5-pro': 'gemini-3.1-pro-preview',
    'gemini-3.1-pro': 'gemini-3.1-pro-preview',
    'gemini-3-pro-preview': 'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite-preview': 'gemini-3.1-flash-lite',
    'gemini-2.0-flash': 'gemini-3.6-flash',
    'gemini-2.0-flash-001': 'gemini-3.6-flash',
    'gemini-2.0-flash-lite': 'gemini-3.1-flash-lite',
    'gemini-2.0-flash-lite-001': 'gemini-3.1-flash-lite',
    'gemini-2.0-pro-exp-02-05': 'gemini-3.1-pro-preview',
    'gemini-1.5-pro': 'gemini-3.1-pro-preview',
    'gemini-1.5-flash': 'gemini-3.8-flash',
    'gemini-1.5-flash-8b': 'gemini-3.5-flash-lite',
    'gemini-exp-1206': 'gemini-3.1-pro-preview',
};

export function normalizeGeminiRestModelId(input: unknown): GeminiRestModelId {
    const value = String(input ?? '').trim().toLowerCase();
    const alias = GEMINI_MODEL_ALIASES[value];
    if (alias) return alias;
    return (GEMINI_REST_MODEL_OPTIONS as readonly string[]).includes(value)
        ? value as GeminiRestModelId
        : value || GEMINI_REST_MODEL_OPTIONS[0];
}

export function normalizeGeminiRestFallbackModels(input?: unknown): GeminiRestModelId[] {
    if (!Array.isArray(input)) return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    const models = input
        .map(normalizeGeminiRestModelId)
        .filter((model, index, all) => all.indexOf(model) === index);
    return models.length > 0 ? models : [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
}

export function isWebSearchCompatibleModel(model: GeminiRestModelId): model is WebSearchModelId {
    return (WEB_SEARCH_MODEL_OPTIONS as readonly string[]).includes(model);
}

export const MODEL_CATALOG_VERIFIED_AT = '2026-10-02';
export const OPENAI_API_MODEL_OPTIONS = ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna'] as const;
export const ANTHROPIC_API_MODEL_OPTIONS = ['claude-sonnet-5-5', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-haiku-4-5'] as const;

export const CODEX_MODEL_OPTIONS = [
    'gpt-6.1-sol',
    'gpt-6-sol',
    'gpt-6-astra',
    'gpt-6-luna',
    'gpt-5.6',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'gpt-5.5',
    'gpt-5.4',
    'gpt-5.4-mini',
    'gpt-5.3-codex',
    'gpt-5.2',
    'gpt-5.2-codex',
    'gpt-5.1',
    'o3',
] as const;

export type CodexModelId = typeof CODEX_MODEL_OPTIONS[number] | (string & {});
export const DEFAULT_CODEX_MODEL_ID: CodexModelId = 'gpt-6.1-sol';

export const ZAI_MODEL_OPTIONS = [
    'glm-5.3',
    'glm-5.3-flash',
    'glm-5.3-flashx',
    'glm-5.2',
    'glm-5.1',
    'glm-5-turbo',
    'glm-5',
    'glm-5v-turbo',
    'glm-4.7',
    'glm-4.7-flash',
    'glm-4.7-flashx',
    'glm-4.6',
    'glm-4.5',
    'glm-4.5-air',
    'glm-4.5-x',
    'glm-4.5-airx',
    'glm-4.5-flash',
    'glm-4-32b-0414-128k',
] as const;

export type ZaiModelId = typeof ZAI_MODEL_OPTIONS[number]
    | 'glm-4.6v'
    | 'glm-4.5v'
    | 'glm-4'
    | 'glm-4-flash'
    | 'glm-4v';
export const DEFAULT_ZAI_MODELS: ZaiModelId[] = [
    'glm-5.3',
    'glm-5.3-flash',
    'glm-5.1',
    'glm-5-turbo',
    'glm-5',
    'glm-4.7',
    'glm-4.7-flash',
    'glm-4.7-flashx',
];

export function normalizeZaiModelId(input: unknown): ZaiModelId {
    const value = String(input ?? '').trim().toLowerCase();
    return (ZAI_MODEL_OPTIONS as readonly string[]).includes(value)
        ? value as ZaiModelId
        : DEFAULT_ZAI_MODELS[0];
}

export const DEEPSEEK_MODEL_OPTIONS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
export type DeepSeekModelId = typeof DEEPSEEK_MODEL_OPTIONS[number];
export const DEEPSEEK_DEFAULT_MODEL: DeepSeekModelId = 'deepseek-flash';

const DEEPSEEK_MODEL_ALIASES: Record<string, DeepSeekModelId> = {
    'deepseek-chat': 'deepseek-flash',
    'deepseek-reasoner': 'deepseek-flash',
    'deepseek-v4-flash': 'deepseek-flash',
    'deepseek-v4-flash-vision-exp': 'deepseek-flash',
};

export function normalizeDeepSeekModelId(input: unknown): DeepSeekModelId {
    const value = String(input ?? '').trim().toLowerCase();
    const alias = DEEPSEEK_MODEL_ALIASES[value];
    if (alias) return alias;
    return (DEEPSEEK_MODEL_OPTIONS as readonly string[]).includes(value)
        ? value as DeepSeekModelId
        : DEEPSEEK_DEFAULT_MODEL;
}
