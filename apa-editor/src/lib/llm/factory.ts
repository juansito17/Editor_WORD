import type { LLMMessage, LLMProvider, LLMStreamOptions } from './types';
import { providerUsesServerKey, StreamCharge } from '@/lib/billing/meter';
import { getProvider, PROVIDER_IDS } from './registry';
import { ensureCodexAuthFileCredentials } from './providers/codex/auth-file';
import { prepareMediaMessages, attachLegacyImages } from '@/lib/media/messages';
import { collectStream } from './types';
import { TOOL_DRAFT_CHUNK_PREFIX } from './toolDrafts';
import { DEFAULT_GEMINI_REST_FALLBACK_MODELS, DEFAULT_GEMINI_CLI_FALLBACK_MODELS } from './modelCatalog';
import { selectedProviderModel } from './modelSelection';
import { getModelCapabilities } from './capabilities';
import { EditionFeatureUnavailableError, isCommercialEdition, isProviderAvailable } from '@/lib/edition';

function manualSelectionConfig(type: string, config: Record<string, unknown>): Record<string, unknown> {
    // Model and transport changes require a user selection, including CLI → API.
    const defaults = type === 'gemini-cli' ? DEFAULT_GEMINI_CLI_FALLBACK_MODELS : DEFAULT_GEMINI_REST_FALLBACK_MODELS;
    return { ...config, fallbackModels: [(config.fallbackModels as string[] | undefined)?.[0] || defaults[0]], cliFallbackToApiEnabled: false };
}

function withMedia(provider: LLMProvider, type: string, config: Record<string, unknown>): LLMProvider {
    const stream = provider.stream.bind(provider);
    const model = selectedProviderModel(type, config);
    // Commercial edition: a call made with the server's key is charged to the request's credit.
    const billed = isCommercialEdition() && providerUsesServerKey(type, config);
    provider.stream = async function* (system, messages, options) {
        const charge = billed ? new StreamCharge(model, () => system + messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n')) : null;
        try {
            yield* streamWithEvents(system, messages, options, charge);
        } finally {
            charge?.finish();
        }
    };
    async function* streamWithEvents(system: string, messages: LLMMessage[], options: LLMStreamOptions | undefined, charge: StreamCharge | null): AsyncGenerator<string> {
        let input = attachLegacyImages(messages, options?.images);
        if (options?.attachments?.length) {
            const index = input.findLastIndex(message => message.role === 'user' && !message.parts?.some(part => !!(part as { functionResponse?: unknown }).functionResponse));
            input = input.map((message, i) => i === index ? { ...message, attachments: [...(message.attachments ?? []), ...options.attachments!] } : message);
        }
        const endpoint = type === 'ollama' ? String(config.baseUrl || config.ollamaBaseUrl || 'http://127.0.0.1:11434').replace(/\/$/, '') : config.zaiEndpointId as string;
        input = await prepareMediaMessages(input, type, model, endpoint);
        const limit = getModelCapabilities(type, model, endpoint).maxOutputTokens;
        const maxOutputTokens = options?.maxOutputTokens && limit ? Math.min(options.maxOutputTokens, limit) : options?.maxOutputTokens;
        for await (const chunk of stream(system, input, { ...options, maxOutputTokens, images: undefined, attachments: undefined, zaiEndpointId: options?.zaiEndpointId ?? config.zaiEndpointId as import('./types').ZaiEndpointId })) {
            if (chunk.startsWith('\x00THOUGHT\x00')) await options?.onEvent?.({ type: 'thought', text: chunk.slice(9) });
            else if (chunk.startsWith('\x00TOOL_CALL\x00')) await options?.onEvent?.({ type: 'tool-call', call: JSON.parse(chunk.slice(11)) });
            else if (chunk.startsWith(TOOL_DRAFT_CHUNK_PREFIX)) { /* progress for the agent loop only */ }
            else if (chunk.startsWith('\x00USAGE\x00')) {
                const usage = JSON.parse(chunk.slice(7));
                charge?.add(usage);
                await options?.onEvent?.({ type: 'usage', usage });
            }
            else await options?.onEvent?.({ type: 'text', text: chunk });
            yield chunk;
        }
        if (!['openai-api', 'anthropic-api'].includes(type)) await options?.onEvent?.({ type: 'finish', reason: 'completed' });
    }
    provider.complete = (system, messages, options) => collectStream(provider.stream(system, messages, options));
    return provider;
}

function prepareProviderAuth(type: string | undefined): void {
    if (type && !(PROVIDER_IDS as readonly string[]).includes(type)) throw new Error('Proveedor desconocido. Selecciona un proveedor manualmente.');
    // An unset type falls back to gemini-api, which every edition offers.
    if (type && !isProviderAvailable(type)) throw new EditionFeatureUnavailableError('Este proveedor');
    if (type === 'openai-codex') {
        ensureCodexAuthFileCredentials();
    }
}

/**
 * Config legacy (flat object) — mantenida por compatibilidad con callers existentes.
 * Los nuevos callers deben usar createProvider(type, config) con la config específica
 * del provider extraída por ProviderDefinition.extractConfig().
 */
export interface LLMProviderConfig {
    type?: string;
    [key: string]: unknown;
}

/**
 * Crea el LLMProvider correspondiente al tipo indicado.
 *
 * Acepta dos firmas:
 *   - Legacy: createProvider({ type: 'gemini-api', apiKey, ... })
 *   - Nueva:  createProvider('gemini-api', { apiKey, ... })
 *
 * El dispatch se hace a través del PROVIDER_REGISTRY — agregar un nuevo provider
 * solo requiere añadir su definition al registry, sin modificar este archivo.
 */
export function createProvider(typeOrConfig: string | undefined | LLMProviderConfig, config?: Record<string, unknown>): LLMProvider {
    // Historical spelling denotes the same access, not a provider fallback.
    if (typeOrConfig === 'gemini-rest') typeOrConfig = 'gemini-api';
    else if (typeOrConfig && typeof typeOrConfig === 'object' && typeOrConfig.type === 'gemini-rest') typeOrConfig = { ...typeOrConfig, type: 'gemini-api' };
    if (typeof typeOrConfig === 'string' || typeOrConfig === undefined) {
        prepareProviderAuth(typeOrConfig);
        const definition = getProvider(typeOrConfig);
        const selected = manualSelectionConfig(definition.id, config ?? {});
        return withMedia(definition.instantiate(selected), definition.id, selected);
    }
    // Legacy: primer argumento es el objeto config
    // Normalizamos usando extractConfig para compatibilidad con claves del request body
    // (ej: ollamaModelId -> modelId) sin romper callers que ya pasan claves internas.
    const provider = getProvider(typeOrConfig.type);
    prepareProviderAuth(typeOrConfig.type);
    const legacyConfig = typeOrConfig as Record<string, unknown>;
    const extracted = provider.extractConfig(legacyConfig);
    const normalized: Record<string, unknown> = { ...legacyConfig };
    for (const [key, value] of Object.entries(extracted)) {
        if (value !== undefined) normalized[key] = value;
    }
    const selected = manualSelectionConfig(provider.id, normalized);
    return withMedia(provider.instantiate(selected), provider.id, selected);
}
