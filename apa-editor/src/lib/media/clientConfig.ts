import { ANTHROPIC_API_MODEL_OPTIONS, OPENAI_API_MODEL_OPTIONS } from '@/lib/llm/modelCatalog';
import type { MediaProvider } from './types';
import { normalizeSearchEngine } from './searchEngine';
export type OfficialProvider = 'openai-api' | 'anthropic-api';
export function officialModels(provider: OfficialProvider): readonly string[] { return provider === 'openai-api' ? OPENAI_API_MODEL_OPTIONS : ANTHROPIC_API_MODEL_OPTIONS; }
export function readOfficialConfig(provider: string): Record<string, string | boolean | undefined> {
    if (provider !== 'openai-api' && provider !== 'anthropic-api') return {};
    const store = typeof window !== 'undefined' ? window.sessionStorage : undefined;
    return {
        [provider === 'openai-api' ? 'openaiApiKey' : 'anthropicApiKey']: store?.getItem(`apa-${provider}-chat-key`) || undefined,
        apiModel: store?.getItem(`apa-${provider}-chat-model`) || officialModels(provider)[0],
        nativeWebSearchEnabled: true,
    };
}
export function readGenerationKey(provider: MediaProvider): string {
    if (typeof window === 'undefined') return '';
    return provider === 'openai-api'
        ? sessionStorage.getItem('apa-openai-api-chat-key') || ''
        : localStorage.getItem(provider === 'gemini-api' ? 'apa-gemini-api-key' : 'apa-zai-api-key') || '';
}
export function readSearchConfig(_provider: string) {
    const engine = normalizeSearchEngine(typeof window === 'undefined' ? undefined : localStorage.getItem('apa-web-search-backend'));
    const key = typeof window === 'undefined' || engine === 'auto' ? undefined : sessionStorage.getItem(`apa-search-${engine}-key`) || undefined;
    return { automaticCapabilities: true, searchEngine: engine, searchEngineApiKey: key };
}
export async function uploadMediaFile(file: File) {
    const form = new FormData(); form.append('file', file);
    const response = await fetch('/api/media', { method: 'POST', body: form });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo adjuntar el archivo.');
    return result.attachment as import('./types').MediaAttachment;
}
