import {
    jsonSchema,
    streamText,
    type ModelMessage,
    type ToolChoice,
    type ToolSet,
} from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

import { info, warn } from '../../logger';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';

export type DeepSeekModelId =
    | 'deepseek-v4-flash'
    | 'deepseek-v4-pro'
    | 'deepseek-chat'
    | 'deepseek-reasoner';

export const DEEPSEEK_DEFAULT_MODEL: DeepSeekModelId = 'deepseek-v4-flash';

const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const DEEPSEEK_DEFAULT_MAX_OUTPUT_TOKENS = 8192;

interface DeepSeekModelInfo {
    name: string;
    apiModel: string;
    reasoning: boolean;
    contextWindow: number;
    maxOutput: number;
    supportsTools: boolean;
    supportsJsonOutput: boolean;
    supportsImages: boolean;
    deprecated?: boolean;
    deprecationDate?: string;
    replacement?: DeepSeekModelId;
    costPerMillionTokens?: {
        inputCacheHit?: number;
        inputCacheMiss: number;
        output: number;
    };
}

export const DEEPSEEK_MODEL_CATALOG: Record<DeepSeekModelId, DeepSeekModelInfo> = {
    'deepseek-v4-flash': {
        name: 'DeepSeek V4 Flash',
        apiModel: 'deepseek-v4-flash',
        reasoning: false,
        contextWindow: 1_000_000,
        maxOutput: 384000,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        costPerMillionTokens: { inputCacheHit: 0.028, inputCacheMiss: 0.14, output: 0.28 },
    },
    'deepseek-v4-pro': {
        name: 'DeepSeek V4 Pro',
        apiModel: 'deepseek-v4-pro',
        reasoning: false,
        contextWindow: 1_000_000,
        maxOutput: 384000,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        costPerMillionTokens: { inputCacheHit: 0.145, inputCacheMiss: 1.74, output: 3.48 },
    },
    'deepseek-chat': {
        name: 'DeepSeek Chat (alias heredado de V4 Flash sin thinking)',
        apiModel: 'deepseek-chat',
        reasoning: false,
        contextWindow: 1_000_000,
        maxOutput: 384000,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        deprecated: true,
        deprecationDate: '2026-07-24',
        replacement: 'deepseek-v4-flash',
        costPerMillionTokens: { inputCacheHit: 0.028, inputCacheMiss: 0.14, output: 0.28 },
    },
    'deepseek-reasoner': {
        name: 'DeepSeek Reasoner (alias heredado de V4 Flash con thinking)',
        apiModel: 'deepseek-reasoner',
        reasoning: true,
        contextWindow: 1_000_000,
        maxOutput: 384000,
        supportsTools: true,
        supportsJsonOutput: true,
        supportsImages: false,
        deprecated: true,
        deprecationDate: '2026-07-24',
        replacement: 'deepseek-v4-flash',
        costPerMillionTokens: { inputCacheHit: 0.028, inputCacheMiss: 0.14, output: 0.28 },
    },
};

export const DEEPSEEK_MODEL_OPTIONS = Object.keys(DEEPSEEK_MODEL_CATALOG) as DeepSeekModelId[];

export const DEEPSEEK_AI_SDK_MIGRATION_TARGET = {
    packageName: '@ai-sdk/openai-compatible',
    createProvider: 'createOpenAICompatible',
    baseURL: `${DEEPSEEK_BASE_URL}/v1`,
    reasoningField: 'reasoning_content',
} as const;

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function clampMaxOutputTokens(requested: unknown, modelInfo: DeepSeekModelInfo): number {
    const parsed = typeof requested === 'number' && Number.isFinite(requested)
        ? Math.trunc(requested)
        : DEEPSEEK_DEFAULT_MAX_OUTPUT_TOKENS;
    return Math.max(1, Math.min(parsed, modelInfo.maxOutput));
}

function normalizeAiSdkUsage(raw: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
}): Record<string, unknown> {
    return {
        promptTokenCount: Number(raw.inputTokens ?? 0),
        candidatesTokenCount: Number(raw.outputTokens ?? 0),
        totalTokenCount: Number(raw.totalTokens ?? 0),
    };
}

function buildAiSdkMessages(
    messages: LLMMessage[],
    images?: { data: string; mimeType: string }[],
): ModelMessage[] {
    const result: ModelMessage[] = [];
    const lastUserIdx = images?.length
        ? messages.reduce((acc, m, i) => (m.role === 'user' ? i : acc), -1)
        : -1;
    let pendingToolCalls: Array<{ id: string; name: string }> = [];

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        const isLastUserTurn = i === lastUserIdx && msg.role === 'user';

        if (msg.parts && msg.parts.length > 0) {
            const assistantContent: Array<{
                type: 'tool-call';
                toolCallId: string;
                toolName: string;
                input: unknown;
            }> = [];
            const toolContent: Array<{
                type: 'tool-result';
                toolCallId: string;
                toolName: string;
                output: { type: 'text'; value: string };
            }> = [];

            for (const part of msg.parts as any[]) {
                if (part.functionCall) {
                    const toolCallId = `call_${result.length}_${assistantContent.length}`;
                    const toolName = String(part.functionCall.name ?? '');
                    assistantContent.push({
                        type: 'tool-call',
                        toolCallId,
                        toolName,
                        input: part.functionCall.args ?? {},
                    });
                } else if (part.functionResponse) {
                    const pending = pendingToolCalls.shift();
                    const toolName = String(part.functionResponse.name ?? pending?.name ?? 'unknown_tool');
                    const responseContent = typeof part.functionResponse.response?.result === 'string'
                        ? part.functionResponse.response.result
                        : JSON.stringify(part.functionResponse.response?.result ?? '');
                    toolContent.push({
                        type: 'tool-result',
                        toolCallId: pending?.id ?? `call_${result.length}_fallback`,
                        toolName,
                        output: { type: 'text', value: responseContent },
                    });
                }
            }

            if (assistantContent.length > 0) {
                pendingToolCalls = assistantContent.map(part => ({ id: part.toolCallId, name: part.toolName }));
                result.push({ role: 'assistant', content: assistantContent });
            }
            if (toolContent.length > 0) {
                result.push({ role: 'tool', content: toolContent });
            }
            continue;
        }

        if (msg.role === 'tool') {
            result.push({
                role: 'tool',
                content: [{
                    type: 'tool-result',
                    toolCallId: msg.tool_call_id || 'call_unknown',
                    toolName: 'unknown_tool',
                    output: { type: 'text', value: msg.content },
                }],
            });
            continue;
        }

        const rawContent = String(msg.content ?? '');
        if (!rawContent.trim() && msg.role === 'assistant') continue;

        if (msg.role === 'assistant') {
            result.push({ role: 'assistant', content: rawContent });
            continue;
        }

        if (isLastUserTurn && images?.length) {
            result.push({
                role: 'user',
                content: [
                    ...images.map(image => ({
                        type: 'image' as const,
                        image: `data:${image.mimeType};base64,${image.data}`,
                    })),
                    ...(rawContent.trim() ? [{ type: 'text' as const, text: rawContent }] : []),
                ],
            } as ModelMessage);
        } else {
            result.push({ role: 'user', content: rawContent });
        }
    }

    return result;
}

function convertToolsToAiSdk(tools: unknown[] | undefined): ToolSet | undefined {
    if (!Array.isArray(tools) || tools.length === 0) return undefined;
    const result: ToolSet = {};

    for (const rawTool of tools) {
        const tool = rawTool as any;
        const name = String(tool.name ?? tool.function?.name ?? '').trim();
        if (!name) continue;
        const parameters = tool.function?.parameters ?? tool.parameters ?? { type: 'object', properties: {} };
        result[name] = {
            description: String(tool.description ?? tool.function?.description ?? ''),
            inputSchema: jsonSchema(parameters as any),
        } as ToolSet[string];
    }

    return Object.keys(result).length > 0 ? result : undefined;
}

function convertToolChoiceToAiSdk(toolChoice: unknown): ToolChoice<ToolSet> | undefined {
    if (toolChoice === undefined || toolChoice === null) return undefined;
    if (typeof toolChoice === 'string') {
        const normalized = toolChoice.toLowerCase();
        if (normalized === 'auto' || normalized === 'none' || normalized === 'required') return normalized;
        return undefined;
    }

    const tc = toolChoice as Record<string, unknown>;
    if (tc.mode) {
        const mode = String(tc.mode).toLowerCase();
        if (mode === 'auto') return 'auto';
        if (mode === 'none') return 'none';
        if (mode === 'required' || mode === 'any') {
            const allowed = tc.allowedFunctionNames as string[] | undefined;
            return allowed?.[0] ? { type: 'tool', toolName: allowed[0] } : 'required';
        }
    }
    if (tc.type === 'function' && typeof (tc.function as any)?.name === 'string') {
        return { type: 'tool', toolName: (tc.function as any).name };
    }
    if (tc.type === 'tool' && typeof tc.toolName === 'string') {
        return { type: 'tool', toolName: tc.toolName };
    }
    return undefined;
}

function parseToolInput(input: unknown): unknown {
    if (typeof input !== 'string') return input ?? {};
    try {
        return JSON.parse(input);
    } catch {
        return {};
    }
}

// ── Provider ───────────────────────────────────────────────────────────────────

export class DeepSeekProvider implements LLMProvider {
    private readonly model: DeepSeekModelId;

    constructor(
        private readonly apiKey?: string,
        model?: DeepSeekModelId,
    ) {
        this.model = model && DEEPSEEK_MODEL_CATALOG[model] ? model : DEEPSEEK_DEFAULT_MODEL;
    }

    getModel(): DeepSeekModelId {
        return this.model;
    }

    getModelInfo(): DeepSeekModelInfo {
        return DEEPSEEK_MODEL_CATALOG[this.model];
    }

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const apiKey = this.apiKey?.trim() || process.env.DEEPSEEK_API_KEY;
        if (!apiKey) {
            throw new Error(
                'DEEPSEEK_API_KEY no configurada. Añade tu API key de DeepSeek en Configuración o .env.local.',
            );
        }

        const includeThoughts = options?.includeThoughts !== false;
        const modelInfo = DEEPSEEK_MODEL_CATALOG[this.model];
        const hasImages = Boolean(options?.images?.length);
        if (hasImages && !modelInfo.supportsImages) {
            throw new Error(`DeepSeek: el modelo ${this.model} no soporta entrada de imágenes en la API actual. Usa Gemini/Z.AI para tareas con imágenes o elimina los adjuntos.`);
        }
        if (modelInfo.deprecated) {
            warn(`DeepSeek: ${this.model} es un alias heredado y será deprecado${modelInfo.deprecationDate ? ` el ${modelInfo.deprecationDate}` : ''}. Usa ${modelInfo.replacement ?? DEEPSEEK_DEFAULT_MODEL}.`);
        }

        const requestMessages = buildAiSdkMessages(messages, hasImages ? options!.images : undefined);
        const aiSdkTools = modelInfo.supportsTools ? convertToolsToAiSdk(options?.tools) : undefined;
        const toolChoice = aiSdkTools ? convertToolChoiceToAiSdk(options?.toolChoice) : undefined;
        const provider = createOpenAICompatible({
            name: 'deepseek',
            apiKey,
            baseURL: DEEPSEEK_AI_SDK_MIGRATION_TARGET.baseURL,
            includeUsage: true,
        });
        const providerOptions: Record<string, unknown> = {};

        if (typeof options?.thinkingBudget === 'number' && modelInfo.reasoning) {
            providerOptions.deepseek = {
                reasoningEffort:
                    options.thinkingBudget <= 0
                        ? 'none'
                        : options.thinkingBudget <= 1024
                          ? 'low'
                          : options.thinkingBudget <= 4096
                            ? 'medium'
                            : 'high',
            };
        }

        info(`[deepseek-ai-sdk] stream() model=${this.model} apiModel=${modelInfo.apiModel} msgs=${requestMessages.length} hasTools=${Boolean(aiSdkTools)} toolCount=${aiSdkTools ? Object.keys(aiSdkTools).length : 0}`);

        const result = streamText({
            model: provider.chatModel(modelInfo.apiModel),
            system: system.trim() || undefined,
            messages: requestMessages,
            tools: aiSdkTools,
            toolChoice,
            maxOutputTokens: clampMaxOutputTokens(options?.maxOutputTokens, modelInfo),
            abortSignal: options?.signal ?? AbortSignal.timeout(600_000),
            maxRetries: 0,
            providerOptions: providerOptions as any,
        });

        for await (const part of result.fullStream as AsyncIterable<any>) {
            if (part.type === 'reasoning-delta') {
                const text = part.text ?? part.delta;
                if (includeThoughts && isNonEmptyString(text)) {
                    yield `\x00THOUGHT\x00${text}`;
                }
                continue;
            }

            if (part.type === 'text-delta') {
                const text = part.text ?? part.delta;
                if (isNonEmptyString(text)) yield text;
                continue;
            }

            if (part.type === 'tool-call') {
                yield `\x00TOOL_CALL\x00${JSON.stringify({
                    id: part.toolCallId,
                    name: part.toolName,
                    args: parseToolInput(part.input),
                })}\n`;
                continue;
            }

            if (part.type === 'finish') {
                yield `\x00USAGE\x00${JSON.stringify({
                    model: this.model,
                    usage: normalizeAiSdkUsage(part.totalUsage ?? {}),
                })}`;
                continue;
            }

            if (part.type === 'error') {
                throw part.error instanceof Error ? part.error : new Error(String(part.error));
            }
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

export const deepseekDefinition = {
    id: 'deepseek' as const,
    label: 'DeepSeek',
    extractConfig: (body: Record<string, unknown>) => ({
        apiKey: body.apiKey,
        deepseekModel: body.deepseekModel,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider =>
        new DeepSeekProvider(
            config.apiKey as string | undefined,
            config.deepseekModel as DeepSeekModelId | undefined,
        ),
};
