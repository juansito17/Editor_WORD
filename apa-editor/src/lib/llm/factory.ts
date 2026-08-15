import type { LLMProvider } from './types';
import { getProvider } from './registry';
import { ensureCodexAuthFileCredentials } from './providers/codex/auth-file';

function prepareProviderAuth(type: string | undefined): void {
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
    if (typeof typeOrConfig === 'string' || typeOrConfig === undefined) {
        prepareProviderAuth(typeOrConfig);
        return getProvider(typeOrConfig).instantiate(config ?? {});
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
    return provider.instantiate(normalized);
}
