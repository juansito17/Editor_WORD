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
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash',
    'gemini-2.0-flash-lite',
    'gemini-2.0-pro-exp-02-05',
    'gemini-1.5-pro',
    'gemini-1.5-flash',
    'gemini-1.5-flash-8b',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-3.1-pro-preview',
    'gemini-exp-1206',
] as const;

export type GeminiRestModelId = typeof GEMINI_REST_MODEL_OPTIONS[number] | (string & {});

export const GEMINI_CLI_MODEL_OPTIONS = [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.1-flash-lite',
] as const;

export const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.1-flash-lite',
    'gemini-2.0-flash',
];

export const DEFAULT_GEMINI_CLI_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.1-flash-lite',
];

/** Modelos de texto disponibles para la búsqueda auxiliar con Gemini. */
export const WEB_SEARCH_MODEL_OPTIONS = [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-3.1-flash-lite',
    'gemini-2.0-flash',
    'gemini-1.5-flash',
] as const;

export type WebSearchModelId = typeof WEB_SEARCH_MODEL_OPTIONS[number];
export const DEFAULT_WEB_SEARCH_PRIMARY_MODEL: WebSearchModelId = 'gemini-2.5-flash';

const GEMINI_MODEL_ALIASES: Record<string, GeminiRestModelId> = {
    'gemini-3.5-pro': 'gemini-3.1-pro-preview',
    'gemini-3.1-pro': 'gemini-3.1-pro-preview',
    'gemma-4-31b-it': 'gemini-3.5-flash-lite',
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

export const CODEX_MODEL_OPTIONS = [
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
export const DEFAULT_CODEX_MODEL_ID: CodexModelId = 'gpt-5.6';

export const ZAI_MODEL_OPTIONS = [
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

export const DEEPSEEK_MODEL_OPTIONS = ['deepseek-v4-flash', 'deepseek-v4-pro'] as const;
export type DeepSeekModelId = typeof DEEPSEEK_MODEL_OPTIONS[number];
export const DEEPSEEK_DEFAULT_MODEL: DeepSeekModelId = 'deepseek-v4-flash';

const DEEPSEEK_MODEL_ALIASES: Record<string, DeepSeekModelId> = {
    'deepseek-chat': 'deepseek-v4-flash',
    'deepseek-reasoner': 'deepseek-v4-flash',
};

export function normalizeDeepSeekModelId(input: unknown): DeepSeekModelId {
    const value = String(input ?? '').trim().toLowerCase();
    const alias = DEEPSEEK_MODEL_ALIASES[value];
    if (alias) return alias;
    return (DEEPSEEK_MODEL_OPTIONS as readonly string[]).includes(value)
        ? value as DeepSeekModelId
        : DEEPSEEK_DEFAULT_MODEL;
}
