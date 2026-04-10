/**
 * openai-codex.ts — Proveedor LLM para GPT Codex (ChatGPT backend API).
 *
 * Basado en el análisis del proveedor openai-codex de OpenClaw:
 *  - Endpoint: https://chatgpt.com/backend-api
 *  - API: openai-codex-responses (compatible con OpenAI Responses API)
 *  - Auth: OAuth Bearer token (no API key estándar)
 *  - Transport: SSE idéntico a la Responses API de OpenAI
 *
 * Referencia: src/agents/provider-attribution.ts (OpenClaw)
 */

// Removed OpenAI import to avoid SDK side-effects
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';
import { warn } from '@/lib/logger';

export const OPENAI_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';

/** Modelos soportados actualmente por el backend de ChatGPT (abril 2026). */
export type OpenAICodexModelId =
    | 'gpt-5.4'              // Flagship actual
    | 'gpt-5.4-mini'         // Versión eficiente
    | 'gpt-5.3-codex'        // Especializado en coding
    | 'gpt-5.3-codex-spark'  // Iteración ultra-rápida
    | 'gpt-5.3'              // Versión base
    | 'gpt-5.2-codex'        // Histórico codex v5.2
    | 'gpt-5.2'              // Histórico base v5.2
    | 'gpt-5.1-codex-max'    // Versión max v5.1
    | 'gpt-5.1-codex-mini'   // Versión mini v5.1
    | 'o3'                   // Reasoning puro
    | string;

export type OpenAICodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export const DEFAULT_CODEX_MODEL: OpenAICodexModelId = 'gpt-5.4';
export const DEFAULT_CODEX_REASONING_EFFORT: OpenAICodexReasoningEffort = 'medium';

export function normalizeCodexReasoningEffort(value?: string): OpenAICodexReasoningEffort {
    switch (value) {
        case 'low':
        case 'medium':
        case 'high':
        case 'xhigh':
            return value;
        case 'very_high':
            return 'xhigh';
        default:
            return DEFAULT_CODEX_REASONING_EFFORT;
    }
}

/**
 * Resuelve el token OAuth de Codex desde la config o las variables de entorno.
 * Prioridad: parámetro explícito → env OPENAI_CODEX_TOKEN → env CODEX_OAUTH_TOKEN
 */
export function resolveCodexToken(tokenOverride?: string): string | undefined {
    const candidates = [
        tokenOverride,
        typeof process !== 'undefined' ? process.env.OPENAI_CODEX_TOKEN : undefined,
        typeof process !== 'undefined' ? process.env.CODEX_OAUTH_TOKEN : undefined,
    ];
    for (const candidate of candidates) {
        const trimmed = candidate?.trim();
        if (trimmed) return trimmed;
    }
    return undefined;
}

/**
 * Construye los headers de atribución requeridos por el backend de Codex.
 * OpenClaw usa originator + version + User-Agent (igual que OpenAI native).
 * Referencia: buildOpenAICodexAttributionPolicy() en provider-attribution.ts
 */
function buildCodexAttributionHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
        originator: 'apa-editor',
        version: '1.0.0',
        'User-Agent': 'apa-editor/1.0.0',
    };

    // Propagar el account ID si está en el entorno (necesario para sesiones multi-cuenta en ChatGPT)
    const accountId = typeof process !== 'undefined' ? process.env.CODEX_ACCOUNT_ID : undefined;
    if (accountId?.trim()) {
        headers['ChatGPT-Account-Id'] = accountId.trim();
    }

    return headers;
}

/**
 * Convierte el historial de mensajes al formato ResponseInput de la Responses API.
 * El proveedor Codex usa el mismo formato que openai-responses.
 * Las imágenes (options.images) se adjuntan al último mensaje de usuario.
 */
function buildCodexInput(
    messages: LLMMessage[],
    images?: { data: string; mimeType: string }[],
): unknown[] {
    const input: unknown[] = [];
    const lastUserIndex = messages.reduce((acc, m, i) => m.role === 'user' ? i : acc, -1);

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const isAssistant = msg.role === 'assistant';
        const content: unknown[] = [{ type: isAssistant ? 'output_text' : 'input_text', text: msg.content }];

        // Adjuntar imágenes al último mensaje de usuario (formato OpenAI Responses API)
        if (!isAssistant && i === lastUserIndex && images?.length) {
            for (const img of images) {
                content.push({
                    type: 'input_image',
                    image_url: `data:${img.mimeType};base64,${img.data}`,
                });
            }
        }

        input.push({ role: isAssistant ? 'assistant' : 'user', content });
    }

    return input;
}

export class OpenAICodexProvider implements LLMProvider {
    private readonly model: OpenAICodexModelId;
    private readonly token: string | undefined;
    private readonly reasoningEffort: OpenAICodexReasoningEffort;

    constructor(
        tokenOverride?: string,
        model: OpenAICodexModelId = DEFAULT_CODEX_MODEL,
        reasoningEffort: OpenAICodexReasoningEffort = DEFAULT_CODEX_REASONING_EFFORT,
    ) {
        this.token = resolveCodexToken(tokenOverride);
        this.model = model;
        this.reasoningEffort = normalizeCodexReasoningEffort(reasoningEffort);
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        _options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const token = this.token;
        if (!token) {
            throw new Error(
                'OpenAI Codex: no OAuth token disponible. ' +
                'Configura OPENAI_CODEX_TOKEN en las variables de entorno o en la configuración del proveedor.',
            );
        }

        const url = `${OPENAI_CODEX_BASE_URL}/responses`;
        const headers = {
            ...buildCodexAttributionHeaders(),
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
            'Accept': 'text/event-stream',
        };

        const body = {
            model: this.model as string,
            instructions: system?.trim() || 'You are a helpful assistant.',
            input: buildCodexInput(messages, _options?.images),
            reasoning: { effort: this.reasoningEffort },
            stream: true,
            store: false, // Requerido explícitamente por el shim de Codex
        };

        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: _options?.signal ?? AbortSignal.timeout(120_000),
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`Codex API error [${response.status}]: ${errorText || '(no body)'}`);
        }

        const reader = response.body?.getReader();
        if (!reader) {
            throw new Error('Codex: response body no disponible para streaming');
        }

        const decoder = new TextDecoder();
        let buffer = '';

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() ?? '';

                for (const line of lines) {
                    const trimmedLine = line.trim();
                    if (!trimmedLine || !trimmedLine.startsWith('data: ')) continue;

                    const data = trimmedLine.slice(6);
                    if (data === '[DONE]') break;

                    try {
                        const event = JSON.parse(data);
                        const type = typeof event.type === 'string' ? event.type : '';

                        if (type === 'response.output_text.delta') {
                            const delta = event.delta;
                            if (typeof delta === 'string' && delta) {
                                yield delta;
                            }
                        } else if (type === 'response.refusal.delta') {
                            const delta = event.delta;
                            if (typeof delta === 'string' && delta) {
                                yield delta;
                            }
                        } else if (type === 'response.reasoning_summary_text.delta') {
                            const delta = event.delta;
                            if (typeof delta === 'string' && delta) {
                                yield `\x00THOUGHT\x00${delta}`;
                            }
                        } else if (type === 'error') {
                            const code = event.code ?? 'unknown';
                            const msg = event.message ?? 'Unknown error';
                            throw new Error(`Codex API error [${code}]: ${msg}`);
                        } else if (type === 'response.failed') {
                            const responseObj = event.response;
                            const errMsg = responseObj?.error
                                ? `${responseObj.error.code ?? 'unknown'}: ${responseObj.error.message ?? 'no message'}`
                                : responseObj?.incomplete_details?.reason
                                    ? `incomplete: ${responseObj.incomplete_details.reason}`
                                    : 'Unknown Codex error';
                            throw new Error(errMsg);
                        }
                    } catch (e) {
                        warn(`Error al procesar chunk de Codex: ${e instanceof Error ? e.message : String(e)}`);
                    }
                }
            }
        } finally {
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
}

/**
 * Verifica si hay un token Codex disponible en el entorno.
 * Útil para el frontend al determinar si el proveedor está disponible.
 */
export function hasCodexToken(tokenOverride?: string): boolean {
    return Boolean(resolveCodexToken(tokenOverride));
}

/**
 * Describe el estado del proveedor Codex para logging/debug.
 */
export function describeCodexProvider(model: OpenAICodexModelId, hasToken: boolean): string {
    const tokenStatus = hasToken ? 'token disponible' : 'sin token OAuth';
    return `openai-codex (${model}) @ ${OPENAI_CODEX_BASE_URL} — ${tokenStatus}`;
}

export const openaiCodexDefinition = {
    id: 'openai-codex' as const,
    label: 'GPT Codex',
    extractConfig: (body: Record<string, unknown>) => ({
        codexToken: body.codexToken,
        codexModel: body.codexModel,
        codexReasoningEffort: normalizeCodexReasoningEffort(
            typeof body.codexReasoningEffort === 'string' ? body.codexReasoningEffort : undefined,
        ),
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new OpenAICodexProvider(
        config.codexToken as string | undefined,
        config.codexModel as OpenAICodexModelId | undefined,
        config.codexReasoningEffort as OpenAICodexReasoningEffort | undefined,
    ),
};
