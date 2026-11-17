import { serverApiKey, type ServerKeyName } from '@/lib/billing/meter';
import { createHash } from 'node:crypto';
import { ANTHROPIC_API_MODEL_OPTIONS, CODEX_MODEL_OPTIONS, DEEPSEEK_MODEL_OPTIONS, GEMINI_CLI_MODEL_OPTIONS, GEMINI_REST_MODEL_OPTIONS, MODEL_CATALOG_VERIFIED_AT, OPENAI_API_MODEL_OPTIONS, ZAI_MODEL_OPTIONS } from './modelCatalog';
import { CLAUDE_CODE_MODEL_OPTIONS } from '../claudeCodeModels';
import { GITHUB_COPILOT_MODEL_OPTIONS, normalizeGitHubCopilotModel } from '../githubCopilotModels';
import { resolveCopilotApiToken } from '../githubCopilot';
import { getModelCapabilities, setDiscoveredModelCapabilities, type ModelCapabilities } from './capabilities';
import { discoverCodexModels } from './providers/codex/models';
import { resolveAllowedOllamaBaseUrl, OLLAMA_DEFAULT_BASE_URL } from './providers/ollama';
import { EditionFeatureUnavailableError, isProviderAvailable } from '@/lib/edition';

export interface CatalogModel { id: string; capabilities: ModelCapabilities; availability: 'pending' | 'listed'; }
export interface ModelCatalog { provider: string; models: CatalogModel[]; source: 'authenticated' | 'static' | 'local'; documentedAt: string; fetchedAt?: string; warning?: string; }
const cache = new Map<string, { time: number; catalog: ModelCatalog }>();
const staticModels: Record<string, readonly string[]> = {
    'openai-api': OPENAI_API_MODEL_OPTIONS, 'anthropic-api': ANTHROPIC_API_MODEL_OPTIONS,
    'openai-codex': CODEX_MODEL_OPTIONS, deepseek: DEEPSEEK_MODEL_OPTIONS,
    zai: ZAI_MODEL_OPTIONS, 'gemini-api': GEMINI_REST_MODEL_OPTIONS, 'gemini-cli': GEMINI_CLI_MODEL_OPTIONS,
    'claude-code': CLAUDE_CODE_MODEL_OPTIONS, 'github-copilot': GITHUB_COPILOT_MODEL_OPTIONS,
    ollama: ['llama3.3', 'qwen3.5:9b', 'gemma4'],
};
export function isChatModelId(id: string) {
    return !/(embedding|gpt-image|(?:^|-)image(?:-|$)|tts|transcribe|whisper|sora|omni|cogvideo|cogview|glm-asr|audio|realtime|live|robotics|moderation)/i.test(id);
}
export async function discoverOllamaCapabilities(model: string, rawEndpoint = OLLAMA_DEFAULT_BASE_URL): Promise<ModelCapabilities> {
    const endpoint = resolveAllowedOllamaBaseUrl(rawEndpoint);
    const response = await fetch(`${endpoint}/api/show`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }), signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Ollama: HTTP ${response.status} al consultar capacidades.`);
    const result = await response.json();
    const features = Array.isArray(result.capabilities) ? result.capabilities as string[] : [];
    const capabilities: ModelCapabilities = { ...getModelCapabilities('ollama', model), toolMode: features.includes('tools') ? 'native' : 'text', supportsParallelToolCalls: features.includes('tools'), input: features.includes('vision') ? ['text', 'image'] : ['text'], availability: 'verified' };
    setDiscoveredModelCapabilities('ollama', model, endpoint, capabilities);
    return capabilities;
}
export async function discoverModelCatalog(provider: string, config: Record<string, unknown> = {}): Promise<ModelCatalog> {
    if (!staticModels[provider]) throw new Error('Proveedor desconocido.');
    if (!isProviderAvailable(provider)) throw new EditionFeatureUnavailableError('Este proveedor');
    const endpointId = String(config.zaiEndpointId || 'zai-global');
    const endpoint = provider === 'ollama' ? resolveAllowedOllamaBaseUrl(String(config.ollamaBaseUrl || OLLAMA_DEFAULT_BASE_URL)) : provider === 'zai' ? endpointId : provider;
    const credentialField = provider === 'openai-api' ? 'openaiApiKey' : provider === 'anthropic-api' ? 'anthropicApiKey' : provider === 'github-copilot' ? 'githubToken' : provider === 'openai-codex' ? 'codexToken' : 'apiKey';
    let key = String(config[credentialField] || '').trim();
    const envNames: Record<string, ServerKeyName> = { 'openai-api': 'OPENAI_API_KEY', 'anthropic-api': 'ANTHROPIC_API_KEY', 'gemini-api': 'GEMINI_API_KEY', deepseek: 'DEEPSEEK_API_KEY', zai: 'ZAI_API_KEY' };
    // Listing models costs nothing, so any signed-in request may use the server's key for it.
    key ||= (envNames[provider] ? serverApiKey(envNames[provider], { free: true }) : '') || '';
    const cacheKey = createHash('sha256').update(JSON.stringify([provider, endpoint, key])).digest('hex');
    const existing = cache.get(cacheKey);
    const canCache = provider !== 'github-copilot' || !!key;
    if (canCache && existing && Date.now() - existing.time < 300000) return existing.catalog;
    const fallback: ModelCatalog = { provider, source: 'static', documentedAt: MODEL_CATALOG_VERIFIED_AT, models: staticModels[provider].filter(isChatModelId).map(id => ({ id, capabilities: getModelCapabilities(provider, id, endpoint), availability: 'pending' })) };
    try {
        let ids: string[] = [];
        const extra = new Map<string, ModelCapabilities>();
        if (provider === 'ollama') {
            const response = await fetch(`${endpoint}/api/tags`, { signal: AbortSignal.timeout(10000) });
            if (!response.ok) throw new Error(`Ollama: HTTP ${response.status}.`);
            ids = (await response.json()).models?.map((item: any) => item.name) ?? [];
            for (const id of ids.slice(0, 50)) extra.set(id, await discoverOllamaCapabilities(id, endpoint));
        } else if (provider === 'openai-codex') {
            if (!key) return fallback;
            ids = (await discoverCodexModels({ token: key, onSource: source => { if (source !== 'authenticated') throw new Error('Catálogo OAuth no comprobado.'); } })).map(item => item.id);
        } else if (provider === 'github-copilot') {
            const auth = await resolveCopilotApiToken({ githubToken: key || undefined });
            const response = await fetch(`${auth.baseUrl.replace(/\/$/, '')}/models`, { headers: { Authorization: `Bearer ${auth.token}`, 'Editor-Version': 'vscode/1.98.0', 'Copilot-Integration-Id': 'vscode-chat' }, signal: AbortSignal.timeout(10000) });
            if (!response.ok) throw new Error(`Copilot: HTTP ${response.status}.`);
            ids = (await response.json()).data?.map((item: any) => item.id) ?? [];
            ids = ids.filter(id => normalizeGitHubCopilotModel(id) === id);
        } else if (['openai-api', 'anthropic-api', 'gemini-api', 'deepseek'].includes(provider)) {
            if (!key) return fallback;
            let cursor: string | undefined;
            const visited = new Set<string>();
            do {
                const url = new URL(provider === 'openai-api' ? 'https://api.openai.com/v1/models' : provider === 'anthropic-api' ? 'https://api.anthropic.com/v1/models' : provider === 'deepseek' ? 'https://api.deepseek.com/models' : 'https://generativelanguage.googleapis.com/v1beta/models');
                if (cursor) url.searchParams.set(provider === 'anthropic-api' ? 'after_id' : 'pageToken', cursor);
                const headers: Record<string, string> = provider === 'gemini-api' ? { 'x-goog-api-key': key } : provider === 'anthropic-api' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { Authorization: `Bearer ${key}` };
                const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000), cache: 'no-store' });
                if (!response.ok) throw new Error(`Catálogo: HTTP ${response.status}.`);
                const result = await response.json();
                ids.push(...(result.models ?? result.data ?? []).filter((item: any) => provider !== 'gemini-api' || item.supportedGenerationMethods?.includes('generateContent')).map((item: any) => String(item.id || item.name || '').replace(/^models\//, '')));
                cursor = result.nextPageToken || (result.has_more ? result.last_id : undefined);
                if (cursor && visited.has(cursor)) throw new Error('Paginación repetida.');
                if (cursor) visited.add(cursor);
            } while (cursor && visited.size < 100);
        } else return fallback;
        ids = [...new Set(ids)].filter(id => id && isChatModelId(id) && (provider !== 'openai-api' || /^(gpt-|o[134])/.test(id) && !/instruct|search/.test(id)));
        if (!ids.length) throw new Error('El catálogo no devolvió modelos de chat.');
        const catalog: ModelCatalog = { provider, source: provider === 'ollama' ? 'local' : 'authenticated', documentedAt: MODEL_CATALOG_VERIFIED_AT, fetchedAt: new Date().toISOString(), models: ids.map(id => ({ id, availability: 'listed', capabilities: extra.get(id) || getModelCapabilities(provider, id, endpoint) })) };
        if (cache.size > 100) cache.clear();
        if (canCache) cache.set(cacheKey, { time: Date.now(), catalog });
        return catalog;
    } catch (error) { return { ...fallback, warning: error instanceof Error ? error.message : 'No se pudo comprobar el catálogo.' }; }
}
