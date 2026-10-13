import { getModelCapabilities } from '@/lib/llm/capabilities';
import { selectedProviderModel } from '@/lib/llm/modelSelection';
import { MEDIA_MODELS, type MediaProvider } from './types';
import { normalizeSearchEngine } from './searchEngine';
import { DEFAULT_WEB_SEARCH_PRIMARY_MODEL } from '@/lib/llm/modelCatalog';

/** Subscription transports never inherit the capabilities of a separate paid API. */
export function selectedAccess(provider: string, config: Record<string, any> = {}) {
    const model = selectedProviderModel(provider, config);
    const capabilities = getModelCapabilities(provider, model, config.zaiEndpointId || config.ollamaBaseUrl);
    // The implemented media/search endpoints are global; never send a regional
    // or Coding credential there by silently changing the selected endpoint.
    const generalZai = provider === 'zai' && (config.zaiEndpointId || 'zai-global') === 'zai-global';
    const mediaProvider = provider === 'openai-api' || provider === 'gemini-api' || generalZai ? provider as MediaProvider : undefined;
    const nativeSearch = capabilities.supportsNativeWebSearch;
    const managedSearch = nativeSearch ? undefined : provider === 'gemini-cli' ? 'gemini-cli' : provider === 'gemini-api' && !/gemma/.test(model) ? 'gemini-api' : generalZai ? 'zai' : undefined;
    // A .zip is read as a code project.
    const extensions = ['.docx', '.txt', '.md', '.csv', '.zip'];
    if (capabilities.input.includes('image')) extensions.push('.png', '.jpg', '.jpeg', '.webp', '.gif');
    if (capabilities.input.includes('pdf')) extensions.push('.pdf');
    if (capabilities.input.includes('audio')) extensions.push('.wav', '.mp3', '.m4a', '.ogg', '.flac', '.webm');
    if (capabilities.input.includes('video')) extensions.push('.mp4', '.webm');
    return { provider, model, capabilities, mediaProvider, operations: mediaProvider ? Object.keys(MEDIA_MODELS[mediaProvider]) : [], nativeSearch, managedSearch, accept: [...new Set(extensions)].join(',') };
}

/** Ignore stale auxiliary-service settings when the selected access owns the operation. */
export function automaticAccessConfig(body: Record<string, any>): Record<string, any> {
    if (body.automaticCapabilities !== true) return body;
    const access = selectedAccess(body.provider || 'gemini-api', body);
    const engine = normalizeSearchEngine(body.searchEngine);
    const explicit = engine !== 'auto';
    const managedSearch = explicit ? engine : access.managedSearch;
    const nativeSearch = !explicit && access.nativeSearch;
    const searchKey = explicit && typeof body.searchEngineApiKey === 'string' ? body.searchEngineApiKey.trim() || undefined : undefined;
    return {
        ...body,
        searchEngine: engine,
        nativeWebSearchEnabled: nativeSearch && body.provider !== 'openai-codex',
        codexNativeWebSearchEnabled: body.provider === 'openai-codex' && nativeSearch,
        codexManagedWebSearchEnabled: body.provider === 'openai-codex' && !!managedSearch,
        managedWebSearchEnabled: !!managedSearch,
        webSearchBackend: managedSearch || 'disabled',
        webSearchPrimaryModel: explicit ? DEFAULT_WEB_SEARCH_PRIMARY_MODEL : access.model,
        webSearchApiKey: managedSearch === 'gemini-api' ? explicit ? searchKey : body.apiKey : undefined,
        zaiSearchApiKey: managedSearch === 'zai' ? explicit ? searchKey : body.apiKey : undefined,
        alternativeSearchApiKey: managedSearch === 'serper' || managedSearch === 'brave' ? searchKey : undefined,
        embeddingsApiKey: undefined,
    };
}

/** Explicit engines use their search credential, never the selected chat account. */
export function searchRuntimeCredentials(body: Record<string, any>) {
    const automatic = body.automaticCapabilities === true;
    const ownAccess = automatic && normalizeSearchEngine(body.searchEngine) === 'auto';
    const gemini = !automatic || body.webSearchBackend === 'gemini-api';
    return {
        effectiveApiKey: gemini ? body.webSearchApiKey?.trim() || process.env[ownAccess ? 'GEMINI_API_KEY' : 'GEMINI_SEARCH_API_KEY'] : undefined,
        zaiSearchApiKey: body.webSearchBackend === 'zai' ? body.zaiSearchApiKey?.trim() || process.env[ownAccess ? 'ZAI_API_KEY' : 'ZAI_SEARCH_API_KEY'] : undefined,
    };
}
