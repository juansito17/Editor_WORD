import type { LLMMessage, LLMProvider, LLMStreamOptions, ZaiEndpointId, ZaiModelId } from '../types';
import { collectStream, DEFAULT_ZAI_MODELS } from '../types';
import { log, warn } from '../../logger';

type ZaiMessageContent =
    | string
    | Array<
        | { type: 'text'; text: string }
        | { type: 'image_url'; image_url: { url: string } }
    >;

type ZaiModelInfo = {
    name: string;
    reasoning: boolean;
    input: Array<'text' | 'image'>;
    contextWindow: number;
    maxTokens: number;
    cost?: { input: number; output: number };
};

interface ZaiEndpointTestResult {
    endpoint: ZaiEndpointId;
    url: string;
    success: boolean;
    status?: number;
    error?: string;
}

export type ZaiTranslationStrategy =
    | 'general'
    | 'paraphrase'
    | 'two_step'
    | 'three_step'
    | 'reflection';

export interface ZaiTranslationOptions {
    sourceLang?: string;
    targetLang: string;
    glossary?: string;
    strategy?: ZaiTranslationStrategy;
    suggestion?: string;
    reasonLang?: 'from' | 'to';
    signal?: AbortSignal;
}

export interface ZaiWebSearchOptions {
    count?: number;
    domainFilter?: string;
    recencyFilter?: 'oneDay' | 'oneWeek' | 'oneMonth' | 'oneYear' | 'noLimit';
    requestId?: string;
    userId?: string;
    signal?: AbortSignal;
}

export interface ZaiWebSearchItem {
    title: string;
    content: string;
    link: string;
    media?: string;
    icon?: string;
    refer?: string;
    publishDate?: string;
}

export interface ZaiWebSearchResult {
    id?: string;
    created?: number;
    results: ZaiWebSearchItem[];
    text: string;
    sources: Array<{ title: string; uri: string }>;
}

const ZAI_ENDPOINTS: Record<ZaiEndpointId, string> = {
    'zai-global': 'https://api.z.ai/api/anthropic/v1/messages',
    'zai-cn': 'https://open.bigmodel.cn/api/paas/v4/chat/completions',
    'zai-coding-global': 'https://api.z.ai/api/coding/paas/v4/chat/completions',
    'zai-coding-cn': 'https://open.bigmodel.cn/api/coding/paas/v4/chat/completions',
};

const ZAI_AGENT_CHAT_URL = 'https://api.z.ai/api/v1/agents';
const ZAI_WEB_SEARCH_URL = 'https://api.z.ai/api/paas/v4/web_search';

const DEFAULT_ZAI_ENDPOINT: ZaiEndpointId = 'zai-global';

const ZAI_MODEL_CATALOG: Record<ZaiModelId, ZaiModelInfo> = {
    'glm-5.3': { name: 'GLM-5.3', reasoning: true, input: ['text'], contextWindow: 1_048_576, maxTokens: 131072 },
    'glm-5.3-flash': { name: 'GLM-5.3 Flash', reasoning: true, input: ['text', 'image'], contextWindow: 1_048_576, maxTokens: 131072 },
    'glm-5.3-flashx': { name: 'GLM-5.3 FlashX', reasoning: true, input: ['text', 'image'], contextWindow: 1_048_576, maxTokens: 131072 },
    'glm-5.2': { name: 'GLM-5.2', reasoning: true, input: ['text'], contextWindow: 1_048_576, maxTokens: 131072 },
    'glm-5.1': {
        name: 'GLM-5.1',
        reasoning: true,
        input: ['text'],
        contextWindow: 200000,
        maxTokens: 131072,
        cost: { input: 1.2, output: 4 },
    },
    'glm-5': {
        name: 'GLM-5',
        reasoning: true,
        input: ['text'],
        contextWindow: 202800,
        maxTokens: 131072,
        cost: { input: 1.2, output: 4 },
    },
    'glm-5-turbo': {
        name: 'GLM-5 Turbo',
        reasoning: true,
        input: ['text'],
        contextWindow: 202800,
        maxTokens: 131072,
        cost: { input: 1.2, output: 4 },
    },
    'glm-5v-turbo': {
        name: 'GLM-5V-Turbo',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 200000,
        maxTokens: 131072,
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
    'glm-4.6': {
        name: 'GLM-4.6',
        reasoning: true,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 131072,
    },
    'glm-4.6v': {
        name: 'GLM-4.6V',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 128000,
        maxTokens: 32768,
        cost: { input: 0.07, output: 0.4 },
    },
    'glm-4.5': {
        name: 'GLM-4.5',
        reasoning: true,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 98304,
    },
    'glm-4.5-air': {
        name: 'GLM-4.5-Air',
        reasoning: true,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 98304,
    },
    'glm-4.5-x': {
        name: 'GLM-4.5-X',
        reasoning: true,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 98304,
    },
    'glm-4.5-airx': {
        name: 'GLM-4.5-AirX',
        reasoning: true,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 98304,
    },
    'glm-4.5-flash': {
        name: 'GLM-4.5-Flash',
        reasoning: true,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 98304,
    },
    'glm-4.5v': {
        name: 'GLM-4.5V',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 128000,
        maxTokens: 16384,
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
        name: 'GLM-4V',
        reasoning: true,
        input: ['text', 'image'],
        contextWindow: 8192,
        maxTokens: 4096,
        cost: { input: 0.05, output: 0.2 },
    },
    'glm-4-32b-0414-128k': {
        name: 'GLM-4-32B-0414-128K',
        reasoning: false,
        input: ['text'],
        contextWindow: 128000,
        maxTokens: 16384,
    },
};

const ZAI_TEXT_FALLBACK_ORDER: ZaiModelId[] = [
    'glm-5.3',
    'glm-5.3-flash',
    'glm-5.2',
    'glm-5.1',
    'glm-5',
    'glm-5-turbo',
    'glm-4.7',
    'glm-4.7-flash',
    'glm-4.7-flashx',
    'glm-4.6',
    'glm-4.5',
    'glm-4.5-air',
    'glm-4.5-x',
    'glm-4.5-airx',
    'glm-4.5-flash',
    'glm-4',
    'glm-4-flash',
    'glm-4-32b-0414-128k',
];

const ZAI_VISION_FALLBACK_ORDER: ZaiModelId[] = [
    'glm-5.3-flash',
    'glm-5v-turbo',
    'glm-4.6v',
    'glm-4.5v',
    'glm-4v',
];

const ZAI_ENDPOINT_PRIORITY: ZaiEndpointId[] = [
    'zai-global',
    'zai-cn',
];

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function buildZaiMessageContent(text: string, images?: { data: string; mimeType: string }[]): ZaiMessageContent {
    if (!images?.length) return text;

    const parts: ZaiMessageContent = [
        ...images.map(image => ({
            type: 'image_url' as const,
            image_url: { url: `data:${image.mimeType};base64,${image.data}` },
        })),
    ];

    if (text.trim()) {
        parts.push({ type: 'text', text });
    }

    return parts;
}

function buildZaiMessages(
    system: string,
    messages: LLMMessage[],
    images?: { data: string; mimeType: string }[],
): Array<{ role: 'system' | 'user' | 'assistant'; content: ZaiMessageContent }> {
    const finalMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: ZaiMessageContent }> = [];

    if (system.trim()) {
        finalMessages.push({ role: 'system', content: system.trim() });
    }

    const lastUserIndex = images?.length
        ? messages.reduce((acc, message, index) => (message.role === 'user' ? index : acc), -1)
        : -1;

    messages.forEach((message, index) => {
        const rawContent = String(message.content ?? '');
        const isLastUserTurn = index === lastUserIndex && message.role === 'user';
        if (!rawContent.trim() && !isLastUserTurn) return;

        finalMessages.push({
            role: message.role as 'system' | 'user' | 'assistant',
            content: isLastUserTurn ? buildZaiMessageContent(rawContent, images) : rawContent,
        });
    });

    return finalMessages;
}

function extractZaiErrorMessage(detail: string): string {
    try {
        const parsed = JSON.parse(detail) as {
            error?: { message?: string };
            message?: string;
        };
        return parsed.error?.message || parsed.message || detail;
    } catch {
        return detail;
    }
}

function supportsImageInput(model: ZaiModelId): boolean {
    return ZAI_MODEL_CATALOG[model]?.input.includes('image') ?? false;
}

function clampZaiWebSearchCount(value?: number): number {
    if (!Number.isFinite(value)) return 8;
    return Math.max(1, Math.min(50, Math.trunc(value!)));
}

function extractAgentTextMessage(content: unknown): string {
    if (typeof content === 'string') return content;
    if (content && typeof content === 'object' && 'text' in content) {
        const text = (content as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
    }
    return '';
}

function isAnthropicCompatibleEndpoint(endpointUrl: string): boolean {
    return endpointUrl.includes('/api/anthropic/');
}

function buildAnthropicHeaders(apiKey: string): Record<string, string> {
    return {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
    };
}

function mapModelToAnthropicEndpoint(model: ZaiModelId): string {
    if (model.startsWith('glm-5.3') || model === 'glm-5.2') return model;
    const mapping: Partial<Record<ZaiModelId, string>> = {
        'glm-5.1': 'claude-opus-4-1-20250805',
        'glm-5': 'claude-opus-4-1-20250805',
        'glm-5-turbo': 'claude-sonnet-4-6',
        'glm-4.7': 'claude-sonnet-4-6',
        'glm-4.7-flash': 'claude-haiku-4-5-20251001',
        'glm-4.7-flashx': 'claude-haiku-4-5-20251001',
        'glm-4.6': 'claude-haiku-4-5-20251001',
        'glm-4.5': 'claude-haiku-4-5-20251001',
        'glm-4.5-air': 'claude-haiku-4-5-20251001',
        'glm-4.5-x': 'claude-sonnet-4-6',
        'glm-4.5-airx': 'claude-haiku-4-5-20251001',
        'glm-4.5-flash': 'claude-haiku-4-5-20251001',
        'glm-4': 'claude-haiku-4-5-20251001',
        'glm-4-flash': 'claude-haiku-4-5-20251001',
        'glm-4-32b-0414-128k': 'claude-haiku-4-5-20251001',
    };
    return mapping[model] ?? 'claude-haiku-4-5-20251001';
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

    private async detectEndpoint(
        apiKey: string,
        timeoutMs: number = 5000,
    ): Promise<ZaiEndpointId | null> {
        if (this.detectedEndpoint) return this.detectedEndpoint;

        let sawOnlyUnauthorized = true;

        for (const endpointId of ZAI_ENDPOINT_PRIORITY) {
            const result = await this.testEndpoint(endpointId, apiKey, timeoutMs);
            if (result.success) {
                this.detectedEndpoint = endpointId;
                log(`ZAI: endpoint detectado ${endpointId} (${result.url})`);
                return endpointId;
            }
            if (result.status !== 401) {
                sawOnlyUnauthorized = false;
            }
        }

        if (sawOnlyUnauthorized) {
            warn('ZAI: no se pudo distinguir el endpoint por respuestas 401; usando zai-global para devolver un error claro de autenticación.');
            this.detectedEndpoint = DEFAULT_ZAI_ENDPOINT;
            return this.detectedEndpoint;
        }

        return null;
    }

    private async testEndpoint(
        endpointId: ZaiEndpointId,
        apiKey: string,
        timeoutMs: number,
    ): Promise<ZaiEndpointTestResult> {
        const url = ZAI_ENDPOINTS[endpointId];

        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), timeoutMs);

            const res = await fetch(url, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                    'Accept-Language': 'en-US,en',
                },
                body: JSON.stringify({
                    model: 'glm-4.7-flash',
                    messages: [{ role: 'user', content: 'ping' }],
                    max_tokens: 1,
                    stream: false,
                }),
                signal: controller.signal,
            });

            clearTimeout(timeout);

            if (res.ok || res.status === 400 || res.status === 403 || res.status === 429) {
                return { endpoint: endpointId, url, success: true, status: res.status };
            }

            const detail = await res.text().catch(() => '');
            return {
                endpoint: endpointId,
                url,
                success: false,
                status: res.status,
                error: detail,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : 'Unknown error';
            warn(`ZAI: error probando endpoint ${endpointId}: ${message}`);
            return {
                endpoint: endpointId,
                url,
                success: false,
                error: message,
            };
        }
    }

    private resolveModel(requestedModel: ZaiModelId, hasImages: boolean): ZaiModelId {
        if (hasImages) {
            if (supportsImageInput(requestedModel)) return requestedModel;

            const preferredVisionModel =
                this.availableModels.find(model => supportsImageInput(model))
                ?? ZAI_VISION_FALLBACK_ORDER.find(model => supportsImageInput(model));

            if (preferredVisionModel) {
                log(`ZAI: cambiando automáticamente ${requestedModel} → ${preferredVisionModel} para soportar imágenes.`);
                return preferredVisionModel;
            }
        }

        if (this.availableModels.includes(requestedModel)) {
            return requestedModel;
        }

        for (const model of ZAI_TEXT_FALLBACK_ORDER) {
            if (this.availableModels.includes(model)) {
                log(`ZAI: fallback de modelo ${requestedModel} → ${model}`);
                return model;
            }
        }

        return this.availableModels[0] ?? DEFAULT_ZAI_MODELS[0];
    }

    private buildModelsToTry(primaryModel: ZaiModelId, hasImages: boolean): ZaiModelId[] {
        const candidates = [primaryModel];
        const fallbackOrder = hasImages ? ZAI_VISION_FALLBACK_ORDER : ZAI_TEXT_FALLBACK_ORDER;

        for (const model of fallbackOrder) {
            if (hasImages && !supportsImageInput(model)) continue;
            if (!candidates.includes(model)) candidates.push(model);
        }

        for (const model of this.availableModels) {
            if (hasImages && !supportsImageInput(model)) continue;
            if (!candidates.includes(model)) candidates.push(model);
        }

        return candidates;
    }

    private getEndpointUrl(endpointId: ZaiEndpointId): string {
        return ZAI_ENDPOINTS[endpointId];
    }

    private getAuthHeaders(apiKey: string): Record<string, string> {
        return {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Accept-Language': 'en-US,en',
        };
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const apiKey = this.apiKey?.trim() || process.env.ZAI_API_KEY;
        if (!apiKey) {
            throw new Error('ZAI_API_KEY no configurada. Añade tu API key de Z.AI en Configuración o .env.local.');
        }

        // Mantener un endpoint estable por defecto evita saltar entre variantes
        // con buckets de rate limit distintos. Si el caller necesita otro, puede
        // pasarlo explícitamente en options.zaiEndpointId.
        const endpointId = options?.zaiEndpointId ?? DEFAULT_ZAI_ENDPOINT;
        this.detectedEndpoint = endpointId;

        const hasImages = Boolean(options?.images?.length);
        const requestedModel = this.availableModels[0] || DEFAULT_ZAI_MODELS[0];
        const primaryModel = this.resolveModel(requestedModel, hasImages);
        const modelsToTry = this.buildModelsToTry(primaryModel, hasImages);
        const endpointUrl = this.getEndpointUrl(endpointId);

        const maxRateLimitRetries = 3;
        const baseDelayMs = 1500;
        let lastError: unknown;

        for (const candidate of modelsToTry) {
            let lastRateLimitError: unknown;
            for (let attempt = 0; attempt < maxRateLimitRetries; attempt += 1) {
                if (attempt > 0) {
                    const delay = baseDelayMs * 2 ** (attempt - 1);
                    log(`ZAI: reintentando ${candidate} en ${delay}ms (${attempt + 1}/${maxRateLimitRetries})`);
                    await new Promise(resolve => setTimeout(resolve, delay));
                }

                try {
                    yield* this.executeStreamRequest(apiKey, endpointUrl, candidate, system, messages, options);
                    return;
                } catch (error) {
                    const message = error instanceof Error ? error.message : '';
                    if (message.includes('429') || message.includes('Límite de tasa')) {
                        lastRateLimitError = error;
                        continue;
                    }
                    if (message.includes('1211') || message.toLowerCase().includes('unknown model')) {
                        log(`ZAI: modelo ${candidate} no disponible en este endpoint, probando siguiente.`);
                        lastRateLimitError = null;
                        break;
                    }
                    throw error;
                }
            }

            if (lastRateLimitError) {
                lastError = lastRateLimitError;
                log(`ZAI: rate limit persistente en ${candidate}; intentando siguiente modelo.`);
            }
        }

        throw lastError ?? new Error('ZAI: no se pudo completar la solicitud con ningún modelo disponible.');
    }

    private async *executeStreamRequest(
        apiKey: string,
        endpointUrl: string,
        model: ZaiModelId,
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const includeThoughts = options?.includeThoughts !== false;
        const modelInfo = ZAI_MODEL_CATALOG[model];
        const anthropicEndpoint = isAnthropicCompatibleEndpoint(endpointUrl);
        const requestBody: Record<string, unknown> = anthropicEndpoint
            ? {
                model: mapModelToAnthropicEndpoint(model),
                system: system.trim() || undefined,
                messages: messages.map(message => ({
                    role: message.role,
                    content: message.role === 'user'
                        ? buildZaiMessageContent(String(message.content ?? ''), options?.images)
                        : String(message.content ?? ''),
                })),
                stream: true,
                max_tokens: Math.min(modelInfo?.maxTokens ?? 8192, 8192),
            }
            : {
                model,
                messages: buildZaiMessages(system, messages, options?.images),
                stream: true,
                temperature: 0.2,
                max_tokens: Math.min(modelInfo?.maxTokens ?? 32768, 32768),
            };

        if (model.startsWith('glm-5.3')) {
            requestBody.thinking = { type: 'enabled' };
            requestBody.reasoning_effort = (options?.thinkingBudget ?? 8192) <= 0 ? 'low' : 'high';
        } else if (typeof options?.thinkingBudget === 'number') {
            if (anthropicEndpoint) {
                if (options.thinkingBudget > 0) {
                    requestBody.thinking = {
                        type: 'enabled',
                        budget_tokens: Math.min(options.thinkingBudget, 8192),
                    };
                }
            } else {
                requestBody.thinking = {
                    type: options.thinkingBudget > 0 ? 'enabled' : 'disabled',
                    clear_thinking: true,
                };
            }
        }

        if (!anthropicEndpoint) {
            const tools = (options as LLMStreamOptions & { tools?: unknown[] })?.tools;
            const toolChoice = (options as LLMStreamOptions & { toolChoice?: unknown })?.toolChoice;
            if (Array.isArray(tools) && tools.length > 0) {
                requestBody.tools = tools;
                requestBody.tool_stream = true;
                if (toolChoice !== undefined) requestBody.tool_choice = toolChoice;
            }
        }

        const res = await fetch(endpointUrl, {
            method: 'POST',
            headers: anthropicEndpoint ? buildAnthropicHeaders(apiKey) : this.getAuthHeaders(apiKey),
            body: JSON.stringify(requestBody),
            signal: options?.signal ?? AbortSignal.timeout(600_000),
        });

        if (!res.ok || !res.body) {
            const detail = extractZaiErrorMessage(await res.text().catch(() => ''));
            if (res.status === 401) throw new Error('ZAI: API key inválida o expirada. Verifica tu ZAI_API_KEY.');
            if (res.status === 429) throw new Error('ZAI: Límite de tasa excedido. Intenta nuevamente en unos segundos.');
            if (res.status === 403) throw new Error('ZAI: Permiso denegado. Verifica que tu API key tenga acceso a este modelo.');
            if (res.status === 400) throw new Error(`ZAI: Solicitud inválida. ${detail}`);
            throw new Error(`ZAI API error ${res.status}: ${detail}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let lastUsage: unknown = null;

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() ?? '';

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (!trimmed || !trimmed.startsWith('data: ')) continue;

                    const data = trimmed.slice(6);
                    if (data === '[DONE]') {
                        if (lastUsage) {
                            yield `\x00USAGE\x00${JSON.stringify({ model, usage: lastUsage })}`;
                        }
                        return;
                    }

                    try {
                        if (anthropicEndpoint) {
                            const chunk = JSON.parse(data) as {
                                type?: string;
                                delta?: { type?: string; thinking?: string; text?: string };
                                message?: { usage?: unknown };
                                usage?: unknown;
                            };

                            if (chunk.type === 'content_block_delta') {
                                const delta = chunk.delta;
                                if (includeThoughts && isNonEmptyString(delta?.thinking)) {
                                    yield `\x00THOUGHT\x00${delta.thinking}`;
                                }
                                if (isNonEmptyString(delta?.text)) {
                                    yield delta.text;
                                }
                            }

                            if (chunk.type === 'message_start' && chunk.message?.usage) {
                                lastUsage = chunk.message.usage;
                            } else if (chunk.usage) {
                                lastUsage = chunk.usage;
                            }
                        } else {
                            const chunk = JSON.parse(data) as {
                                choices?: Array<{
                                    delta?: {
                                        reasoning_content?: string;
                                        content?: string;
                                    };
                                }>;
                                usage?: unknown;
                            };

                            const choice = chunk.choices?.[0];
                            if (!choice) continue;

                            const reasoning = choice.delta?.reasoning_content;
                            if (includeThoughts && isNonEmptyString(reasoning)) {
                                yield `\x00THOUGHT\x00${reasoning}`;
                            }

                            const content = choice.delta?.content;
                            if (isNonEmptyString(content)) {
                                yield content;
                            }

                            if (chunk.usage) {
                                lastUsage = chunk.usage;
                            }
                        }
                    } catch {
                        continue;
                    }
                }
            }

            if (lastUsage) {
                yield `\x00USAGE\x00${JSON.stringify({ model, usage: lastUsage })}`;
            }
        } finally {
            reader.releaseLock();
        }
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }

    async translate(text: string, options: ZaiTranslationOptions): Promise<string> {
        const apiKey = this.apiKey?.trim() || process.env.ZAI_API_KEY;
        if (!apiKey) {
            throw new Error('ZAI_API_KEY no configurada. Añade tu API key de Z.AI en Configuración o .env.local.');
        }

        const trimmedText = text.trim();
        if (!trimmedText) {
            throw new Error('ZAI: el texto a traducir no puede estar vacío.');
        }

        const response = await fetch(ZAI_AGENT_CHAT_URL, {
            method: 'POST',
            headers: this.getAuthHeaders(apiKey),
            body: JSON.stringify({
                agent_id: 'general_translation',
                stream: false,
                messages: [
                    {
                        role: 'user',
                        content: [{ type: 'text', text: trimmedText }],
                    },
                ],
                custom_variables: {
                    source_lang: options.sourceLang ?? 'auto',
                    target_lang: options.targetLang,
                    ...(options.glossary ? { glossary: options.glossary } : {}),
                    strategy: options.strategy ?? 'general',
                    strategy_config: {
                        general: options.suggestion ? { suggestion: options.suggestion } : {},
                        cot: {
                            reason_lang: options.reasonLang ?? 'to',
                        },
                    },
                },
            }),
            signal: options.signal ?? AbortSignal.timeout(120_000),
        });

        if (!response.ok) {
            const detail = extractZaiErrorMessage(await response.text().catch(() => ''));
            if (response.status === 401) throw new Error('ZAI: API key inválida o expirada. Verifica tu ZAI_API_KEY.');
            if (response.status === 403) throw new Error('ZAI: Permiso denegado para Translation Agent.');
            if (response.status === 429) throw new Error('ZAI: Límite de tasa excedido en Translation Agent.');
            throw new Error(`ZAI Translation Agent error ${response.status}: ${detail}`);
        }

        const payload = await response.json() as {
            choices?: Array<{
                messages?: Array<{ content?: unknown }> | { content?: unknown };
            }>;
        };

        const firstChoice = payload.choices?.[0];
        const rawMessages = firstChoice?.messages;
        const messages = Array.isArray(rawMessages) ? rawMessages : rawMessages ? [rawMessages] : [];
        const textParts = messages
            .map(message => extractAgentTextMessage(message.content))
            .filter(isNonEmptyString);

        const translatedText = textParts.join('\n').trim();
        if (!translatedText) {
            throw new Error('ZAI: Translation Agent devolvió una respuesta vacía.');
        }

        return translatedText;
    }

    async webSearch(query: string, options?: ZaiWebSearchOptions): Promise<ZaiWebSearchResult> {
        const apiKey = this.apiKey?.trim() || process.env.ZAI_API_KEY;
        if (!apiKey) {
            throw new Error('ZAI_API_KEY no configurada. Añade tu API key de Z.AI en Configuración o .env.local.');
        }

        const trimmedQuery = query.trim();
        if (!trimmedQuery) {
            throw new Error('ZAI: la consulta de búsqueda no puede estar vacía.');
        }

        const response = await fetch(ZAI_WEB_SEARCH_URL, {
            method: 'POST',
            headers: this.getAuthHeaders(apiKey),
            body: JSON.stringify({
                search_engine: 'search-prime',
                search_query: trimmedQuery,
                count: clampZaiWebSearchCount(options?.count),
                ...(options?.domainFilter ? { search_domain_filter: options.domainFilter } : {}),
                ...(options?.recencyFilter ? { search_recency_filter: options.recencyFilter } : {}),
                ...(options?.requestId ? { request_id: options.requestId } : {}),
                ...(options?.userId ? { user_id: options.userId } : {}),
            }),
            signal: options?.signal ?? AbortSignal.timeout(30_000),
        });

        if (!response.ok) {
            const detail = extractZaiErrorMessage(await response.text().catch(() => ''));
            if (response.status === 401) throw new Error('ZAI: API key inválida o expirada. Verifica tu ZAI_API_KEY.');
            if (response.status === 403) throw new Error('ZAI: Permiso denegado para Web Search.');
            if (response.status === 429) throw new Error('ZAI: Límite de tasa excedido en Web Search.');
            throw new Error(`ZAI Web Search error ${response.status}: ${detail}`);
        }

        const payload = await response.json() as {
            id?: string;
            created?: number;
            search_result?: Array<{
                title?: string;
                content?: string;
                link?: string;
                media?: string;
                icon?: string;
                refer?: string;
                publish_date?: string;
            }>;
        };

        const results = (payload.search_result ?? [])
            .filter(item => isNonEmptyString(item?.link))
            .map(item => ({
                title: String(item?.title ?? '').trim() || String(item?.link ?? '').trim(),
                content: String(item?.content ?? '').trim(),
                link: String(item?.link ?? '').trim(),
                media: isNonEmptyString(item?.media) ? item.media.trim() : undefined,
                icon: isNonEmptyString(item?.icon) ? item.icon.trim() : undefined,
                refer: isNonEmptyString(item?.refer) ? item.refer.trim() : undefined,
                publishDate: isNonEmptyString(item?.publish_date) ? item.publish_date.trim() : undefined,
            }));

        return {
            id: payload.id,
            created: payload.created,
            results,
            text: results
                .map((item, index) => [
                    `${index + 1}. ${item.title}`,
                    item.media ? `Sitio: ${item.media}` : '',
                    item.publishDate ? `Fecha: ${item.publishDate}` : '',
                    item.content ? `Resumen: ${item.content}` : '',
                    `URL: ${item.link}`,
                ].filter(Boolean).join('\n'))
                .join('\n\n')
                .trim(),
            sources: results.map(item => ({ title: item.title, uri: item.link })),
        };
    }

    getDetectedEndpoint(): ZaiEndpointId | null {
        return this.detectedEndpoint;
    }

    getAvailableModels(): ZaiModelId[] {
        return [...this.availableModels];
    }

    getModelInfo(modelId: ZaiModelId) {
        return ZAI_MODEL_CATALOG[modelId];
    }

    resetEndpointDetection(): void {
        this.detectedEndpoint = null;
    }
}

export const zaiDefinition = {
    id: 'zai' as const,
    label: 'Z.AI',
    extractConfig: (body: Record<string, unknown>) => ({
        apiKey: body.apiKey,
        zaiModels: Array.isArray(body.zaiModels) ? body.zaiModels : undefined,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new ZaiProvider(
        config.apiKey as string | undefined,
        Array.isArray(config.zaiModels) ? config.zaiModels as ZaiModelId[] : undefined,
    ),
};
