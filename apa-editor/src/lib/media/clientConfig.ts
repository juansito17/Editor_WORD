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
/** Larger files go in parts: the API proxy buffers request bodies up to 30 MB. */
const DIRECT_UPLOAD_BYTES = 18 * 1024 * 1024;

async function jsonRequest(url: string, init: RequestInit) {
    const response = await fetch(url, init);
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'No se pudo adjuntar el archivo.');
    return result;
}

/** Uploads a chat attachment; `onProgress` receives the fraction sent (0–1). */
export async function uploadMediaFile(file: File, onProgress?: (fraction: number) => void) {
    if (file.size <= DIRECT_UPLOAD_BYTES) {
        const form = new FormData(); form.append('file', file);
        const result = await jsonRequest('/api/media', { method: 'POST', body: form });
        onProgress?.(1);
        return result.attachment as import('./types').MediaAttachment;
    }
    const post = (body: object) => jsonRequest('/api/media/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const { uploadId, partBytes, parts } = await post({ action: 'start', name: file.name, mimeType: file.type, size: file.size });
    try {
        for (let index = 0; index < parts; index++) {
            const part = file.slice(index * partBytes, (index + 1) * partBytes);
            // A dropped connection retries the same part a couple of times.
            for (let attempt = 0; ; attempt++) {
                try {
                    await jsonRequest(`/api/media/upload?uploadId=${uploadId}&index=${index}`, { method: 'PUT', body: part });
                    break;
                } catch (error) {
                    if (attempt >= 2) throw error;
                    await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
                }
            }
            onProgress?.((index + 1) / parts);
        }
        return (await post({ action: 'complete', uploadId })).attachment as import('./types').MediaAttachment;
    } catch (error) {
        void post({ action: 'abort', uploadId }).catch(() => {});
        throw error;
    }
}
