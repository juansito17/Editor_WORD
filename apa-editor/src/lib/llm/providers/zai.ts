import type { LLMMessage, LLMProvider, LLMStreamOptions, ZaiModelId, ZaiEndpointId } from '../types';
import { collectStream, DEFAULT_ZAI_MODELS } from '../types';
import { log, warn, error } from '../../logger';

// Endpoint Anthropic-compatible de Zhipu AI
const ZAI_ENDPOINTS = {
    'zai-global': 'https://api.z.ai/api/anthropic/v1/messages',
    'zai-cn': 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    'zai-coding-global': 'https://api.z.ai/api/coding/paas/v4/chat/completions',
    'zai-coding-cn': 'https://open.bigmodel.cn/api/coding/paas/v4/chat/completions',
} as const;

// Catálogo de modelos con metadata
const ZAI_MODEL_CATALOG = {
    'glm-5': {
        name: 'GLM-5',
        reasoning: true,
        input: ['text'],
        contextWindow: 202800,
        maxTokens: 131100,
        cost: { input: 1.2, output: 4 },
    },
    'glm-5-turbo': {
        name: 'GLM-5 Turbo',
        reasoning: true,
        input: ['text'],
        contextWindow: 202800,
        maxTokens: 131100,
        cost: { input: 1.2, output: 4 },
    },
    'glm-4.7': {
        name: 'GLM-4.7',
        reasoning: true,
        input: ['text'],
        contextWindow: 204800,
        maxTokens: 131072,
        cost: { input: 0.6, output: 2.2 },
    },
    'glm-4.7-flash': {
        name: 'GLM-4.7 Flash',
        reasoning: true,
        input: ['text'],
        contextWindow: 200000,
        maxTokens: 131072,
        cost: { input: 0.07, output: 0.4 },
    },
    'glm-4.7-flashx': {
        name: 'GLM-4.7 FlashX',
        reasoning: true,
        input: ['text'],
        contextWindow: 200000,
        maxTokens: 128000,
        cost: { input: 0.06, output: 0.4 },
    },
    'glm-4.6v': {
        name: 'GLM-4.6 Vision',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 128000,
        maxTokens: 8192,
        cost: { input: 0.07, output: 0.4 },
    },
    'glm-4.5v': {
        name: 'GLM-4.5 Vision',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 128000,
        maxTokens: 8192,
        cost: { input: 0.05, output: 0.3 },
    },
    'glm-4': {
        name: 'GLM-4',
        reasoning: true,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 8192,
        cost: { input: 0.1, output: 0.5 },
    },
    'glm-4-flash': {
        name: 'GLM-4 Flash',
        reasoning: true,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 8192,
        cost: { input: 0.05, output: 0.2 },
    },
    'glm-4v': {
        name: 'GLM-4 Vision',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 8192,
        maxTokens: 4096,
        cost: { input: 0.05, output: 0.2 },
    },
} as const;

// Orden de prioridad para fallback entre modelos
const ZAI_MODEL_FALLBACK_ORDER: ZaiModelId[] = [
    'glm-5',
    'glm-5-turbo',
    'glm-4.7',
    'glm-4.7-flash',
    'glm-4.7-flashx',
    'glm-4',
    'glm-4-flash',
];

interface ZaiEndpointTestResult {
    endpoint: ZaiEndpointId;
    url: string;
    success: boolean;
    model?: string;
    error?: string;
}

export class ZaiProvider implements LLMProvider {
    private detectedEndpoint: ZaiEndpointId | null = null;
    private availableModels: ZaiModelId[] = [...DEFAULT_ZAI_MODELS];

    constructor(
        private readonly apiKey?: string,
        models: ZaiModelId[] = [...DEFAULT_ZAI_MODELS],
    ) {
        this.availableModels = models.length > 0 ? models : [...DEFAULT_ZAI_MODELS];
    }

    /**
     * Detecta automáticamente el endpoint que funciona con la API key.
     * Prueba los endpoints en orden de prioridad.
     */
    private async detectEndpoint(
        apiKey: string,
        timeoutMs: number = 5000,
    ): Promise<ZaiEndpointId | null> {
        if (this.detectedEndpoint) {
            return this.detectedEndpoint;
        }

        // Orden de prioridad: Global > CN, Coding > General
        const endpointPriority: ZaiEndpointId[] = [
            'zai-global',
            'zai-coding-global',
            'zai-cn',
            'zai-coding-cn',
        ];

        for (const endpointId of endpointPriority) {
            const result = await this.testEndpoint(endpointId, apiKey, timeoutMs);
            if (result.success) {
                this.detectedEndpoint = endpointId;
                log(`ZAI: Endpoint detectado: ${endpointId} (${result.url})`);
                return endpointId;
            }
        }

        error('ZAI: No se pudo detectar ningún endpoint válido');
        return null;
    }

    /**
     * Prueba un endpoint específico con una solicitud simple.
     */
    private async testEndpoint(
        endpointId: ZaiEndpointId,
        apiKey: string,
        timeoutMs: number,
    ): Promise<ZaiEndpointTestResult> {
        const url = ZAI_ENDPOINTS[endpointId];
        const isAnthropicEndpoint = endpointId === 'zai-global';
        const testModel = isAnthropicEndpoint ? 'claude-haiku-4-5-20251001' : 'glm-4.7-flash';

        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), timeoutMs);

            const headers: Record<string, string> = isAnthropicEndpoint
                ? { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
                : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` };

            const body = isAnthropicEndpoint
                ? JSON.stringify({ model: testModel, messages: [{ role: 'user', content: 'test' }], max_tokens: 1 })
                : JSON.stringify({ model: testModel, messages: [{ role: 'user', content: 'test' }], max_tokens: 10 });

            const res = await fetch(url, {
                method: 'POST',
                headers,
                body,
                signal: controller.signal,
            });

            clearTimeout(timeout);

            if (res.ok || res.status === 400 || res.status === 401 || res.status === 429) {
                // Si responde (aunque sea con error de rate limit o auth), el endpoint funciona
                log(`ZAI: Endpoint ${endpointId} OK (HTTP ${res.status})`);
                return {
                    endpoint: endpointId,
                    url,
                    success: true,
                    model: testModel,
                };
            }

            const detail = await res.text().catch(() => '');
            warn(`ZAI: Endpoint ${endpointId} falló — HTTP ${res.status}: ${detail.slice(0, 200)}`);
            return {
                endpoint: endpointId,
                url,
                success: false,
                error: `HTTP ${res.status}: ${detail}`,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : 'Unknown error';
            warn(`ZAI: Endpoint ${endpointId} error — ${msg}`);
            return {
                endpoint: endpointId,
                url,
                success: false,
                error: msg,
            };
        }
    }

    /**
     * Resuelve el modelo a usar con compatibilidad hacia adelante.
     * Si el modelo solicitado no está disponible, usa uno compatible.
     */
    private resolveModel(requestedModel: ZaiModelId): ZaiModelId {
        // Si el modelo está disponible, úsalo
        if (this.availableModels.includes(requestedModel)) {
            return requestedModel;
        }

        // Fallback: buscar el modelo más cercano en orden de prioridad
        for (const model of ZAI_MODEL_FALLBACK_ORDER) {
            if (this.availableModels.includes(model)) {
                log(`ZAI: Fallback de modelo ${requestedModel} → ${model}`);
                return model;
            }
        }

        // Último recurso: usar el primero disponible
        if (this.availableModels.length > 0) {
            return this.availableModels[0];
        }

        // Si no hay modelos disponibles, usar GLM-4.7 como default
        return 'glm-4.7';
    }

    /**
     * Obtiene el endpoint URL basado en el ID del endpoint.
     */
    private getEndpointUrl(endpointId: ZaiEndpointId): string {
        return ZAI_ENDPOINTS[endpointId];
    }

    /**
     * Genera texto en modo streaming.
     * Soporta detección automática de endpoint y fallback de modelos.
     */
    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const includeThoughts = options?.includeThoughts !== false;
        const apiKey = this.apiKey?.trim() || process.env.ZAI_API_KEY;
        if (!apiKey) {
            throw new Error('ZAI_API_KEY no configurada. Añade tu API key de Zhipu AI en .env.local');
        }

        // Detectar endpoint automáticamente si no está especificado
        let endpointId = options?.zaiEndpointId;
        if (!endpointId) {
            endpointId = await this.detectEndpoint(apiKey, options?.zaiEndpointTimeoutMs || 5000) ?? undefined;
            if (!endpointId) {
                throw new Error('ZAI: No se pudo detectar un endpoint válido con la API key proporcionada');
            }
        }

        // Resolver modelo con fallback
        const requestedModel = this.availableModels[0] || 'glm-5';
        const model = this.resolveModel(requestedModel);
        const endpointUrl = this.getEndpointUrl(endpointId);

        // Intentar con el modelo principal; si hay rate limit, reintentar con backoff y luego hacer fallback
        const modelsToTry: ZaiModelId[] = [model];
        for (const fm of ZAI_MODEL_FALLBACK_ORDER) {
            if (fm !== model && !modelsToTry.includes(fm)) modelsToTry.push(fm);
        }

        const MAX_RATE_LIMIT_RETRIES = 3;
        const RATE_LIMIT_BASE_DELAY_MS = 10000; // 10s base — Lite plan: ~1-2 RPM

        let lastError: unknown;
        for (const candidate of modelsToTry) {
            let lastRateLimitError: unknown;
            for (let attempt = 0; attempt < MAX_RATE_LIMIT_RETRIES; attempt++) {
                if (attempt > 0) {
                    const delay = RATE_LIMIT_BASE_DELAY_MS * 2 ** (attempt - 1);
                    log(`ZAI: Esperando ${delay}ms antes de reintentar ${candidate} (intento ${attempt + 1}/${MAX_RATE_LIMIT_RETRIES})...`);
                    await new Promise(resolve => setTimeout(resolve, delay));
                }
                try {
                    yield* this.executeStreamRequest(apiKey, endpointUrl, candidate, system, messages, {
                        ...options,
                        includeThoughts,
                    });
                    return;
                } catch (error) {
                    const msg = error instanceof Error ? error.message : '';
                    if (msg.includes('429') || msg.includes('Límite de tasa')) {
                        lastRateLimitError = error;
                        continue;
                    }
                    if (msg.includes('1211') || msg.includes('Unknown Model')) {
                        log(`ZAI: Modelo ${candidate} no disponible en este endpoint, probando siguiente...`);
                        lastRateLimitError = null;
                        break;
                    }
                    throw error;
                }
            }
            if (lastRateLimitError) {
                log(`ZAI: Rate limit persistente en ${candidate} tras ${MAX_RATE_LIMIT_RETRIES} intentos, probando siguiente modelo...`);
                lastError = lastRateLimitError;
            }
        }
        throw lastError ?? new Error('ZAI: No se pudo completar la solicitud con ningún modelo disponible');
    }

    /**
     * Ejecuta la solicitud de streaming a un endpoint específico.
     * Usa formato Anthropic para zai-global, OpenAI para los demás.
     */
    private async *executeStreamRequest(
        apiKey: string,
        endpointUrl: string,
        model: ZaiModelId,
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const includeThoughts = options?.includeThoughts !== false;
        const isAnthropicEndpoint = endpointUrl.includes('/api/anthropic/');

        const headers: Record<string, string> = isAnthropicEndpoint
            ? { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
            : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` };

        // Mapeo de modelos GLM a sus equivalentes en el endpoint Anthropic de Zhipu AI
        // Según documentación: Haiku→GLM-4.5-Air, Sonnet/Opus→GLM-4.7, Max→GLM-5.1
        const ZAI_ANTHROPIC_MODEL_MAP: Record<string, string> = {
            'glm-5': 'glm-5.1',
            'glm-5-turbo': 'glm-5.1',
            'glm-4.7': 'claude-sonnet-4-6',
            'glm-4.7-flash': 'claude-sonnet-4-6',
            'glm-4.7-flashx': 'claude-sonnet-4-6',
            'glm-4': 'claude-haiku-4-5-20251001',
            'glm-4-flash': 'claude-haiku-4-5-20251001',
        };
        const effectiveModel = isAnthropicEndpoint
            ? (ZAI_ANTHROPIC_MODEL_MAP[model] ?? 'claude-haiku-4-5-20251001')
            : model;

        const body = isAnthropicEndpoint
            ? JSON.stringify({
                model: effectiveModel,
                system,
                messages: messages.map(m => ({ role: m.role, content: m.content })),
                max_tokens: 8192,
                stream: true,
                ...(options?.thinkingBudget && options.thinkingBudget > 0
                    ? { thinking: { type: 'enabled', budget_tokens: options.thinkingBudget } }
                    : {}),
            })
            : JSON.stringify({
                model,
                messages: [
                    { role: 'system', content: system },
                    ...messages.map(m => ({ role: m.role, content: m.content })),
                ],
                stream: true,
                tool_stream: options?.images ? true : undefined,
                temperature: options?.thinkingBudget ? Math.min(options.thinkingBudget / 100, 1) : undefined,
            });

        const res = await fetch(endpointUrl, {
            method: 'POST',
            headers,
            body,
            signal: options?.signal ?? AbortSignal.timeout(3_000_000), // 50 min — recomendado por Zhipu AI
        });

        if (!res.ok || !res.body) {
            const detail = await res.text().catch(() => '');
            if (res.status === 401) throw new Error('ZAI: API key inválida o expirada. Verifica tu ZAI_API_KEY');
            if (res.status === 429) throw new Error('ZAI: Límite de tasa excedido. Intenta nuevamente en unos segundos');
            if (res.status === 403) throw new Error('ZAI: Permiso denegado. Verifica que tu API key tenga acceso a este modelo');
            if (res.status === 400) throw new Error(`ZAI: Solicitud inválida. ${detail}`);
            throw new Error(`Zhipu AI API error ${res.status}: ${detail}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() ?? '';

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed || !trimmed.startsWith('data: ')) continue;
                    const json = trimmed.slice(6);
                    if (json === '[DONE]') return;

                    try {
                        const chunk = JSON.parse(json);

                        if (isAnthropicEndpoint) {
                            // Formato Anthropic SSE
                            if (chunk.type === 'content_block_delta') {
                                const delta = chunk.delta;
                                if (includeThoughts && delta?.type === 'thinking_delta' && delta.thinking) {
                                    yield `\x00THOUGHT\x00${delta.thinking}`;
                                } else if (delta?.type === 'text_delta' && delta.text) {
                                    yield delta.text;
                                }
                            }
                        } else {
                            // Formato OpenAI SSE (endpoints GLM)
                            const choice = chunk.choices?.[0];
                            if (!choice) continue;
                            const reasoning = choice.delta?.reasoning_content;
                            if (includeThoughts && reasoning) yield `\x00THOUGHT\x00${reasoning}`;
                            const content = choice.delta?.content;
                            if (content) yield content;
                            const toolCalls = choice.delta?.tool_calls;
                            if (toolCalls?.length) {
                                for (const toolCall of toolCalls) {
                                    if (toolCall.function?.arguments) {
                                        yield `\x00TOOL_CALL\x00${JSON.stringify(toolCall)}`;
                                    }
                                }
                            }
                        }
                    } catch {
                        continue;
                    }
                }
            }
        } finally {
            reader.releaseLock();
        }
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }

    /**
     * Obtiene el endpoint detectado (si existe).
     */
    getDetectedEndpoint(): ZaiEndpointId | null {
        return this.detectedEndpoint;
    }

    /**
     * Obtiene los modelos disponibles.
     */
    getAvailableModels(): ZaiModelId[] {
        return [...this.availableModels];
    }

    /**
     * Obtiene información de un modelo específico.
     */
    getModelInfo(modelId: ZaiModelId) {
        return ZAI_MODEL_CATALOG[modelId];
    }

    /**
     * Resetea la detección de endpoint (útil para forzar nueva detección).
     */
    resetEndpointDetection(): void {
        this.detectedEndpoint = null;
    }
}

export const zaiDefinition = {
    id: 'zai' as const,
    label: 'ZAI (Zhipu AI)',
    extractConfig: (body: Record<string, unknown>) => ({
        apiKey: body.apiKey,
        zaiModels: Array.isArray(body.zaiModels) ? body.zaiModels : undefined,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new ZaiProvider(
        config.apiKey as string | undefined,
        Array.isArray(config.zaiModels) ? config.zaiModels as ZaiModelId[] : undefined,
    ),
};
