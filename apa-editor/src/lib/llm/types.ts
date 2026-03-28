/**
 * types.ts — Tipos base para la abstracción multi-provider de LLM.
 * Inspirado en el patrón ApiHandler de Cline.
 */

export interface LLMMessage {
    role: 'user' | 'assistant';
    content: string;
}

export interface LLMStreamOptions {
    images?: { data: string; mimeType: string }[];
    thinkingBudget?: number;
    /** Claude Code: ID para iniciar sesión nueva (--session-id) */
    sessionId?: string;
    /** Claude Code: ID para reanudar sesión existente (--resume) */
    resumeSessionId?: string;
    /** Callback cuando el CLI devuelve un session_id en el output */
    onSessionId?: (id: string) => void;
}

/** Interfaz unificada que todos los providers implementan. */
export interface LLMProvider {
    /**
     * Genera texto en modo streaming.
     * Los chunks de pensamiento (thinking/reasoning) se emiten con el prefijo \x00THOUGHT\x00.
     */
    stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string>;

    /** Genera texto en modo no-streaming (acumula el stream internamente). */
    complete(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): Promise<string>;
}

export type GeminiRestModelId =
    | 'gemini-2.5-flash-lite'
    | 'gemini-2.5-flash'
    | 'gemini-2.5-pro'
    | 'gemini-3-flash-preview'
    | 'gemini-3-pro-preview'
    | 'gemini-3.1-pro-preview'
    | 'gemini-3.1-flash-lite-preview';

export const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-3-flash-preview',
    'gemini-3-pro-preview',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite-preview',
];

export function normalizeGeminiRestFallbackModels(input?: unknown): GeminiRestModelId[] {
    if (!Array.isArray(input)) return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    const allowed = new Set<string>(DEFAULT_GEMINI_REST_FALLBACK_MODELS);
    const filtered = input
        .map(value => String(value).trim())
        .filter((value): value is GeminiRestModelId => allowed.has(value));
    const deduped = Array.from(new Set(filtered));
    return deduped.length > 0 ? deduped : [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
}

/** Convierte un array de mensajes a un prompt plano (formato legado). */
export function messagesToPrompt(messages: LLMMessage[]): string {
    if (messages.length === 1 && messages[0].role === 'user') {
        return messages[0].content;
    }
    return messages
        .map(m => `${m.role === 'user' ? 'Usuario' : 'IA'}: ${m.content}`)
        .join('\n');
}

/** Acumula un AsyncGenerator<string> en un string completo. */
export async function collectStream(gen: AsyncGenerator<string>): Promise<string> {
    const parts: string[] = [];
    for await (const chunk of gen) {
        if (!chunk.startsWith('\x00THOUGHT\x00')) parts.push(chunk);
    }
    return parts.join('');
}
