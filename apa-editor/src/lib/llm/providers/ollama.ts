/**
 * ollama.ts — Proveedor Ollama para el APA Editor.
 *
 * Portado desde OpenClaw (extensions/ollama/src/stream.ts).
 * Usa la API nativa de Ollama (/api/chat), no el endpoint /v1 OpenAI-compatible,
 * lo que garantiza tool-calling correcto y streaming NDJSON estable.
 *
 * No requiere API key real — use "ollama-local" o cualquier valor como placeholder.
 * URL por defecto: http://127.0.0.1:11434
 */

import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';
import { log, warn } from '../../logger';
import { buildCompatibleMessages, normalizeFunctionTools } from '../toolPayloads';

// ── Constantes ────────────────────────────────────────────────────────────────

export const OLLAMA_DEFAULT_BASE_URL = 'http://127.0.0.1:11434';
export const OLLAMA_DEFAULT_MODEL = 'llama3.3';
// Fallback num_ctx sólo para modelos locales que no declaran su propia ventana.
// Los modelos cloud o con ventana propia no deben usar este valor.
export const OLLAMA_LOCAL_CONTEXT_WINDOW = 256000;
export const OLLAMA_DEFAULT_MAX_TOKENS = 8192;

// ── Tipos internos de Ollama ───────────────────────────────────────────────────

interface OllamaChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    images?: string[];
    tool_calls?: OllamaToolCall[];
    tool_name?: string;
}

interface OllamaToolCall {
    function: {
        name: string;
        arguments: Record<string, unknown>;
    };
}

interface OllamaChatRequest {
    model: string;
    messages: OllamaChatMessage[];
    stream: boolean;
    think?: boolean;
    tools?: Array<{ type: 'function'; function: ReturnType<typeof normalizeFunctionTools>[number] }>;
    options?: Record<string, unknown>;
}

interface OllamaChatResponse {
    error?: string;
    model: string;
    created_at: string;
    message: {
        role: 'assistant';
        content: string;
        thinking?: string;
        reasoning?: string;
        tool_calls?: OllamaToolCall[];
    };
    done: boolean;
    done_reason?: string;
    prompt_eval_count?: number;
    eval_count?: number;
}

// ── Tag API (para descubrimiento de modelos) ──────────────────────────────────

export interface OllamaTagModel {
    name: string;
    modified_at?: string;
    size?: number;
    digest?: string;
    details?: {
        family?: string;
        parameter_size?: string;
    };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

export function resolveAllowedOllamaBaseUrl(baseUrl: string): string {
    const raw = baseUrl.trim() || OLLAMA_DEFAULT_BASE_URL;
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Ollama: protocolo no permitido. Usa http o https.');
    }
    if (parsed.username || parsed.password) {
        throw new Error('Ollama: no se permiten credenciales embebidas en la URL.');
    }
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    const isLoopback = hostname === 'localhost'
        || hostname === '::1'
        || /^127(?:\.\d{1,3}){3}$/.test(hostname);
    const allowedHosts = new Set(
        String(process.env.OLLAMA_ALLOWED_HOSTS ?? '')
            .split(',')
            .map(value => value.trim().toLowerCase())
            .filter(Boolean),
    );
    if (!isLoopback && !allowedHosts.has(hostname)) {
        throw new Error('Ollama: host no permitido. Configura OLLAMA_ALLOWED_HOSTS para habilitarlo explicitamente.');
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '')}`;
}

function resolveOllamaChatUrl(baseUrl: string): string {
    const trimmed = resolveAllowedOllamaBaseUrl(baseUrl);
    // Strip /v1 suffix if someone mistakenly uses the OpenAI-compat URL
    return `${trimmed}/api/chat`;
}

function resolveOllamaTagsUrl(baseUrl: string): string {
    return `${resolveAllowedOllamaBaseUrl(baseUrl)}/api/tags`;
}

/** Heurística: modelos con nombres que sugieren razonamiento. */
function isReasoningModel(modelId: string): boolean {
    return /r1|reasoning|think|reason|qwen3|gemma4|gpt-oss/i.test(modelId);
}

/** Convierte LLMMessage[] al formato de Ollama. */
function convertToOllamaMessages(
    messages: LLMMessage[],
    system?: string,
    images?: LLMStreamOptions['images'],
): OllamaChatMessage[] {
    return buildCompatibleMessages(system ?? '', messages, images).map(message => ({
        role: message.role,
        content: typeof message.content === 'string' ? message.content
            : message.content?.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n') ?? '',
        ...(Array.isArray(message.content) ? { images: message.content.flatMap(part => part.type === 'image_url' ? [part.image_url.url.split(',')[1]] : []) } : {}),
        ...(message.tool_calls ? { tool_calls: message.tool_calls.map(call => ({ function: { name: call.function.name, arguments: JSON.parse(call.function.arguments) } })) } : {}),
        ...(message.role === 'tool' && message.name ? { tool_name: message.name } : {}),
    }));
}

/** Parsea el stream NDJSON de Ollama. */
async function* parseNdjsonStream(
    reader: ReadableStreamDefaultReader<Uint8Array>,
): AsyncGenerator<OllamaChatResponse> {
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
                yield JSON.parse(trimmed) as OllamaChatResponse;
            } catch {
                throw new Error('Ollama: evento de streaming inválido.');
            }
        }
    }

    // Flush remaining buffer
    if (buffer.trim()) {
        try {
            yield JSON.parse(buffer.trim()) as OllamaChatResponse;
        } catch {
            throw new Error('Ollama: evento final de streaming inválido.');
        }
    }
}

// ── Descubrimiento de modelos ─────────────────────────────────────────────────

/**
 * Consulta /api/tags para listar los modelos disponibles en el servidor Ollama.
 * Retorna un array vacío si no se puede conectar (silencioso).
 */
export async function fetchOllamaModels(baseUrl: string): Promise<OllamaTagModel[]> {
    try {
        const url = resolveOllamaTagsUrl(baseUrl);
        const res = await fetch(url, {
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return [];
        const data = (await res.json()) as { models?: OllamaTagModel[] };
        return (data.models ?? []).filter(m => m.name);
    } catch {
        return [];
    }
}

// ── Clase OllamaProvider ──────────────────────────────────────────────────────

export class OllamaProvider implements LLMProvider {
    private readonly baseUrl: string;
    private readonly modelId: string;

    constructor(
        baseUrl: string = OLLAMA_DEFAULT_BASE_URL,
        modelId: string = OLLAMA_DEFAULT_MODEL,
    ) {
        this.baseUrl = resolveAllowedOllamaBaseUrl(baseUrl);
        this.modelId = modelId.trim() || OLLAMA_DEFAULT_MODEL;
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const includeThoughts = options?.includeThoughts !== false;
        const chatUrl = resolveOllamaChatUrl(this.baseUrl);
        const ollamaMessages = convertToOllamaMessages(messages, system, options?.images);
        const isReasoning = isReasoningModel(this.modelId);

        const ollamaOptions: Record<string, unknown> = {};
        // Aplicar num_ctx sólo si el caller lo especifica explícitamente.
        // Si no se pasa, Ollama usará la ventana de contexto propia del modelo
        // (correcto para modelos cloud o modelos locales con ventanas grandes).
        if (typeof options?.contextWindow === 'number' && options.contextWindow > 0) {
            ollamaOptions.num_ctx = options.contextWindow;
        }
        if (typeof options?.maxOutputTokens === 'number' && Number.isFinite(options.maxOutputTokens)) {
            ollamaOptions.num_predict = Math.max(1, Math.trunc(options.maxOutputTokens));
        }

        const body: OllamaChatRequest = {
            model: this.modelId,
            messages: ollamaMessages,
            stream: true,
            options: ollamaOptions,
            ...(options?.tools?.length ? { tools: normalizeFunctionTools(options.tools).map(fn => ({ type: 'function' as const, function: fn })) } : {}),
        };

        // Activar thinking nativo si el modelo lo soporta y hay presupuesto
        if (isReasoning && options?.thinkingBudget && options.thinkingBudget > 0) {
            body.think = true;
        } else if (options?.thinkingBudget === 0) {
            body.think = false;
        }

        log(`[Ollama] POST ${chatUrl} modelo=${this.modelId}`);

        const res = await fetch(chatUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: options?.signal ?? AbortSignal.timeout(180_000),
        });

        if (!res.ok || !res.body) {
            const detail = await res.text().catch(() => '');
            const lowerDetail = detail.toLowerCase();
            if (res.status === 404) {
                throw new Error(
                    `Ollama: modelo "${this.modelId}" no encontrado. Ejecuta: ollama pull ${this.modelId}`,
                );
            }
            if (res.status === 503 || res.status === 502) {
                throw new Error(
                    `Ollama: servidor no disponible en ${this.baseUrl}. ¿Está corriendo ollama serve?`,
                );
            }
            if (res.status === 500 && lowerDetail.includes('requires more system memory')) {
                throw new Error(
                    `Ollama: el modelo "${this.modelId}" requiere mas memoria RAM de la disponible. Prueba un modelo mas liviano (ej: qwen2.5:3b, gemma3:4b, phi3:mini).`,
                );
            }
            throw new Error(`Ollama error ${res.status}: ${detail.slice(0, 200)}`);
        }

        const reader = res.body.getReader();
        let thinkingStarted = false;
        let thinkingFinished = false;
        let finished = false;

        try {
            for await (const chunk of parseNdjsonStream(reader)) {
                if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
                for (const call of chunk.message?.tool_calls ?? []) {
                    yield `\x00TOOL_CALL\x00${JSON.stringify({ name: call.function.name, args: call.function.arguments })}`;
                }
                // Manejar bloque de pensamiento (thinking/reasoning)
                const thinkingDelta = chunk.message?.thinking ?? chunk.message?.reasoning;
                if (includeThoughts && thinkingDelta) {
                    if (!thinkingStarted) {
                        thinkingStarted = true;
                    }
                    yield `\x00THOUGHT\x00${thinkingDelta}`;
                }

                // Manejar texto de respuesta
                const textDelta = chunk.message?.content;
                if (textDelta) {
                    // Si había thinking activo y ahora viene texto, el thinking terminó
                    if (thinkingStarted && !thinkingFinished) {
                        thinkingFinished = true;
                    }
                    yield textDelta;
                }

                // Fin del stream
                if (chunk.done) {
                    if (chunk.done_reason && chunk.done_reason !== 'stop') throw new Error(`Ollama: respuesta truncada (${chunk.done_reason}).`);
                    finished = true;
                    yield `\x00USAGE\x00${JSON.stringify({ model: this.modelId, usage: {
                        prompt_tokens: chunk.prompt_eval_count ?? 0,
                        completion_tokens: chunk.eval_count ?? 0,
                        total_tokens: (chunk.prompt_eval_count ?? 0) + (chunk.eval_count ?? 0),
                    } })}`;
                    break;
                }
            }
            if (!finished) throw new Error('Ollama: stream incompleto.');
        } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }

    async complete(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }

    getBaseUrl(): string {
        return this.baseUrl;
    }

    getModelId(): string {
        return this.modelId;
    }
}

// ── Definition para el registry ────────────────────────────────────────────────

export const ollamaDefinition = {
    id: 'ollama' as const,
    label: 'Ollama (local/cloud)',
    extractConfig: (body: Record<string, unknown>) => ({
        baseUrl: body.ollamaBaseUrl,
        modelId: body.ollamaModelId,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider =>
        new OllamaProvider(
            typeof config.baseUrl === 'string' ? config.baseUrl : OLLAMA_DEFAULT_BASE_URL,
            typeof config.modelId === 'string' ? config.modelId : OLLAMA_DEFAULT_MODEL,
        ),
};
