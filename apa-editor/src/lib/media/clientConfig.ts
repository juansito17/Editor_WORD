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

/**
 * Zips a folder chosen in the browser (files carry webkitRelativePath) into one project
 * archive, leaving out what the agent should not read: dependencies, build output,
 * binaries and secrets. The server applies the same filter to any ZIP it receives.
 */
export async function zipProjectFolder(files: File[], onProgress?: (status: string) => void): Promise<File> {
    const { MAX_PROJECT_FILES, MAX_PROJECT_ZIP_BYTES, projectSkipReason } = await import('./projectFilter');
    const paths = files.map(file => (file.webkitRelativePath || file.name).replace(/\\/g, '/'));
    const root = paths[0]?.split('/')[0] || 'proyecto';
    const kept: Array<{ file: File; path: string }> = [];
    let skipped = 0;
    files.forEach((file, i) => {
        const relative = paths[i].startsWith(`${root}/`) ? paths[i].slice(root.length + 1) : paths[i];
        if (projectSkipReason(relative, file.size)) skipped++;
        else kept.push({ file, path: paths[i] });
    });
    if (!kept.length) throw new Error('La carpeta no tiene archivos de código o texto para leer (se omiten dependencias, compilados, binarios y credenciales).');
    if (kept.length > MAX_PROJECT_FILES) throw new Error(`La carpeta tiene ${kept.length} archivos de código; el máximo es ${MAX_PROJECT_FILES}. Elige una subcarpeta.`);
    onProgress?.(`Comprimiendo ${kept.length} archivos${skipped ? ` (${skipped} omitidos)` : ''}…`);
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    for (const { file, path } of kept) zip.file(path, file);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    if (blob.size > MAX_PROJECT_ZIP_BYTES) throw new Error(`El proyecto comprimido ocupa ${(blob.size / 1024 / 1024).toFixed(1)} MB; el máximo es ${MAX_PROJECT_ZIP_BYTES / 1024 / 1024} MB. Elige una subcarpeta o quita datos e imágenes grandes.`);
    return new File([blob], `${root}.zip`, { type: 'application/zip' });
}
