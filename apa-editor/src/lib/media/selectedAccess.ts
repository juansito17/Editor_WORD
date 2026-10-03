import { getModelCapabilities } from '@/lib/llm/capabilities';
import { selectedProviderModel } from '@/lib/llm/modelSelection';
import { MEDIA_MODELS, type MediaProvider } from './types';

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
    const extensions = ['.docx', '.txt', '.md', '.csv'];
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
    return {
        ...body,
        nativeWebSearchEnabled: access.nativeSearch && body.provider !== 'openai-codex',
        codexNativeWebSearchEnabled: body.provider === 'openai-codex' && access.nativeSearch,
        codexManagedWebSearchEnabled: false,
        managedWebSearchEnabled: !!access.managedSearch,
        webSearchBackend: access.managedSearch || 'disabled',
        webSearchPrimaryModel: access.model,
        webSearchApiKey: access.managedSearch === 'gemini-api' ? body.apiKey : undefined,
        zaiSearchApiKey: access.managedSearch === 'zai' ? body.apiKey : undefined,
        alternativeSearchApiKey: undefined,
        embeddingsApiKey: undefined,
    };
}
