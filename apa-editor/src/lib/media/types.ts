export type MediaKind = 'image' | 'pdf' | 'document' | 'text' | 'audio' | 'video' | 'project';
/** Persist only references in conversations; data is populated on the server. */
export interface MediaAttachment {
    id: string;
    name: string;
    mimeType: string;
    kind: MediaKind;
    size: number;
    data?: string;
    extractedText?: string;
    durationSeconds?: number;
    /** Images extracted from a DOCX, in document order; each is its own stored image attachment. */
    images?: DocumentAttachmentImage[];
    /** Index of a code project uploaded as a ZIP (folder upload); the files stay inside the ZIP. */
    project?: ProjectManifest;
    /** Number of files of a project, the part of its index the browser keeps. */
    projectFiles?: number;
}
export interface ProjectFileEntry {
    /** Relative to the project root, with forward slashes. */
    path: string;
    size: number;
    kind: 'text' | 'image' | 'binary';
    lines?: number;
    /** 1-based number of an image, used in the __PROJECT_IMAGE_…__ token. */
    image?: number;
    mimeType?: string;
}
export interface ProjectManifest {
    /** Name of the uploaded folder. */
    root: string;
    files: ProjectFileEntry[];
    /** Entries left out on the server (dependencies, build output, secrets, oversized files). */
    omitted: number;
}
export interface DocumentAttachmentImage {
    /** 1-based number used in the Markdown ("[Imagen N]") and in the __DOC_IMAGE_…__ token. */
    number: number;
    id: string;
    mimeType: string;
    alt?: string;
}
export type MediaOperation = 'generate-image' | 'edit-image' | 'transcribe' | 'speech' | 'generate-video' | 'edit-video';
export type MediaProvider = 'openai-api' | 'gemini-api' | 'zai';
export type MediaJobStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
export interface MediaJob {
    id: string;
    provider: MediaProvider;
    accessProvider?: MediaProvider;
    model: string;
    operation: MediaOperation;
    status: MediaJobStatus;
    createdAt: string;
    updatedAt: string;
    inputIds: string[];
    requestHash?: string;
    remoteId?: string;
    remoteInputFile?: { name: string; uri: string };
    remoteKind?: 'zai-video' | 'gemini-interaction' | 'gemini-file';
    output?: MediaAttachment;
    text?: string;
    error?: string;
}
export type LLMEvent =
    | { type: 'text'; text: string }
    | { type: 'thought'; text: string }
    | { type: 'tool-call'; call: unknown }
    | { type: 'sources'; sources: Array<{ title: string; uri: string; kind?: 'web' | 'bibliographic' }>; provider: string }
    | { type: 'media'; media: MediaAttachment; provider: string; model: string }
    | { type: 'media-job'; job: MediaJob }
    | { type: 'usage'; usage: unknown }
    /** A provider-hosted web search ran a query or opened a page; feeds the agent's research memory. */
    | { type: 'web_search_action'; action: { type: 'search' | 'open_page'; query?: string; url?: string }; provider: string }
    | { type: 'finish'; reason: string };

export const MEDIA_MODELS: Record<MediaProvider, Partial<Record<MediaOperation, readonly string[]>>> = {
    'openai-api': {
        'generate-image': ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'],
        'edit-image': ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'],
        transcribe: ['gpt-transcribe'],
        speech: ['gpt-4o-mini-tts'],
    },
    'gemini-api': {
        'generate-image': ['gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image'],
        'edit-image': ['gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image'],
        transcribe: ['gemini-3.8-flash'],
        speech: ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'],
        'generate-video': ['gemini-omni-1.1-flash'],
        'edit-video': ['gemini-omni-1.1-flash'],
    },
    zai: {
        'generate-image': ['glm-image', 'cogview-4-250304'],
        transcribe: ['glm-asr-2512'],
        'generate-video': ['cogvideox-3'],
    },
};

export function assertMediaOperation(provider: MediaProvider, operation: MediaOperation, model: string): void {
    if (!MEDIA_MODELS[provider]?.[operation]?.includes(model)) {
        throw new Error('El proveedor/modelo no admite esta operación. Cambia la selección manualmente.');
    }
}
