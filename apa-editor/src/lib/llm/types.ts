/**
 * types.ts — Tipos base para la abstracción multi-provider de LLM.
 * Inspirado en el patrón ApiHandler de Cline.
 */

import type { OpenAICodexTextVerbosity } from './providers/openai-codex';
import type { CodexAgentToolCall, CodexNativeWebSearchEvent } from './providers/codex/agent-transport';
import type { CodexOAuthCredentials } from './providers/codex/credentials';
import type { MediaAttachment, LLMEvent } from '@/lib/media/types';
import { TOOL_DRAFT_CHUNK_PREFIX } from './toolDrafts';
export type {
    OpenAICodexModelId,
    OpenAICodexReasoningEffort,
    OpenAICodexTextVerbosity,
    OpenAICodexNativeSearchMode,
    OpenAICodexNativeSearchContextSize,
} from './providers/openai-codex';
export {
    DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    DEFAULT_GEMINI_CLI_FALLBACK_MODELS,
    GEMINI_REST_MODEL_OPTIONS,
    GEMINI_CLI_MODEL_OPTIONS,
    WEB_SEARCH_MODEL_OPTIONS,
    DEFAULT_WEB_SEARCH_PRIMARY_MODEL,
    normalizeGeminiRestModelId,
    normalizeGeminiRestFallbackModels,
    CODEX_MODEL_OPTIONS,
    ZAI_MODEL_OPTIONS,
    DEFAULT_ZAI_MODELS,
    DEEPSEEK_MODEL_OPTIONS,
    normalizeDeepSeekModelId,
} from './modelCatalog';
export type {
    GeminiRestModelId,
    WebSearchModelId,
    CodexModelId,
    ZaiModelId,
} from './modelCatalog';
export {
    OPENAI_CODEX_BASE_URL,
    DEFAULT_CODEX_MODEL,
    DEFAULT_CODEX_REASONING_EFFORT,
    DEFAULT_CODEX_TEXT_VERBOSITY,
    hasCodexToken,
} from './providers/openai-codex';

export type { DeepSeekModelId } from './providers/deepseek';
export { DEEPSEEK_DEFAULT_MODEL } from './providers/deepseek';

/** Independent official chat credentials and the explicitly selected Z.ai access. */
export interface ProviderAccessConfig {
    openaiApiKey?: string;
    anthropicApiKey?: string;
    apiModel?: string;
    nativeWebSearchEnabled?: boolean;
    zaiEndpointId?: ZaiEndpointId;
}

export interface LLMMessage {
    role: 'user' | 'assistant' | 'tool';
    content: string;
    attachments?: MediaAttachment[];
    /**
     * Gemini function-calling parts (functionCall / functionResponse).
     * Cuando está presente, buildGeminiContents usa estas parts directamente
     * en lugar de envolver `content` como `{text: content}`.
     *
     * Para providers OpenAI-compatibles (DeepSeek), los parts en formato Gemini
     * se convierten automáticamente a tool_calls / tool results.
     */
    parts?: unknown[];
    /** OpenAI format: tool call ID for 'tool' role messages. */
    tool_call_id?: string;
}

export interface LLMStreamOptions {
    attachments?: MediaAttachment[];
    onEvent?: (event: LLMEvent) => void | Promise<void>;
    images?: { data: string; mimeType: string }[];
    thinkingBudget?: number;
    /** Cuando es false, el proveedor no emite chunks \x00THOUGHT\x00. */
    includeThoughts?: boolean;
    /** Tools opcionales para providers con function calling nativo. */
    tools?: unknown[];
    /** tool_choice opcional para providers que lo soportan. */
    toolChoice?: unknown;
    /** Límite explícito de tokens de salida para providers que lo soportan. */
    maxOutputTokens?: number;
    /** Claude Code: ID para iniciar sesión nueva (--session-id) */
    sessionId?: string;
    /** Claude Code: ID para reanudar sesión existente (--resume) */
    resumeSessionId?: string;
    /** Callback cuando el CLI devuelve un session_id en el output */
    onSessionId?: (id: string) => void;
    /** ZAI: ID del endpoint específico a usar */
    zaiEndpointId?: ZaiEndpointId;
    /** ZAI: Timeout para la detección de endpoint (ms) */
    zaiEndpointTimeoutMs?: number;
    /** OpenAI Codex: OAuth Bearer token (override de OPENAI_CODEX_TOKEN env) */
    codexToken?: string;
    /** OpenAI Codex: control fino de longitud/detalle de la respuesta */
    codexTextVerbosity?: OpenAICodexTextVerbosity;
    codexServiceTier?: 'auto' | 'default' | 'flex' | 'priority';
    codexInputItems?: unknown[];
    codexNativeWebSearchUserLocation?: {
        country?: string;
        region?: string;
        city?: string;
        timezone?: string;
    };
    onCodexCredentialsRefreshed?: (credentials: CodexOAuthCredentials) => void;
    onToolCall?: (call: CodexAgentToolCall) => void | Promise<void>;
    /** Codex: estado y citas URL producidas por la herramienta nativa web_search. */
    onCodexWebSearchEvent?: (event: CodexNativeWebSearchEvent) => void | Promise<void>;
    /** Codex: emit finished reasoning items as control chunks so an agent loop can replay them. */
    emitReasoningItems?: boolean;
    /** Emit tool-draft chunks while a tool call's arguments are being written (see toolDrafts.ts). */
    emitToolDrafts?: boolean;
    /** AbortSignal para cancelar la petición en curso */
    signal?: AbortSignal;
    /**
     * Ollama: ventana de contexto a usar (num_ctx).
     * Si no se pasa, Ollama usará la ventana por defecto del modelo
     * (recomendado para modelos cloud o modelos de gran contexto).
     */
    contextWindow?: number;
}

export type ZaiEndpointId =
    | 'zai-global'
    | 'zai-cn'
    | 'zai-coding-global'
    | 'zai-coding-cn';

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

export const OLLAMA_DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
export const OLLAMA_DEFAULT_MODEL = 'llama3.3';

/** IDs de modelos sugeridos para Ollama. El tipo es string porque Ollama permite cualquier nombre. */
export type OllamaModelId = string;

export const OLLAMA_SUGGESTED_MODELS: string[] = [
    'gemma4',
    'qwen3.5:4b',
    'qwen3.5:9b',
    'gemma3',
    'llama3.3',
    'deepseek-r1:8b',
    'qwen3:8b',
    'qwen2.5-coder:32b',
    'mistral',
    'phi4-mini',
];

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
        // Filtrar chunks de control: pensamiento (\x00THOUGHT\x00) y usage metadata (\x00USAGE\x00)
        if (!chunk.startsWith('\x00THOUGHT\x00') && !chunk.startsWith('\x00USAGE\x00') && !chunk.startsWith(TOOL_DRAFT_CHUNK_PREFIX)) parts.push(chunk);
    }
    return parts.join('');
}
