import { jsonrepair } from 'jsonrepair';
import { warn, info } from '@/lib/logger';
import { collectGeminiApiKeys, parseGeminiAuth } from '@/lib/geminiAuth';
import { GeminiCliClient } from '@/lib/gemini-cli';
import { createCopilotChatCompletion, extractCopilotToolCalls } from '@/lib/githubCopilot';
import { invokeClaudeCode } from '@/lib/claude-code';
import { buildGeminiContents } from '@/lib/llm/providers/gemini-rest';
import { createProvider, DEFAULT_GEMINI_REST_FALLBACK_MODELS, buildGeminiCliOptions, canFallbackFromCliToApi } from '@/lib/llm';
import { ensureCodexAuthFileCredentials } from '@/lib/llm/providers/codex/auth-file';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import { DEEPSEEK_DEFAULT_MODEL, normalizeDeepSeekModelId } from '@/lib/llm/modelCatalog';
import { findSkill } from '@/lib/skills';
import { buildPlanningPrompt } from '@/lib/prompts';
import {
    buildPlannerModelSequence,
    buildStaticJsonPlannerPrompt,
    CLAUDE_CODE_STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT,
    isRetryablePlannerRestError,
    normalizeGeminiPlannerTools,
    parsePlannedCallsFromJson,
    PLANNER_REST_TIMEOUT_MS,
    STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT,
} from '@/lib/chat-edit/plannerRuntimeUtils';
import type { ToolCall, ToolDeclaration } from '@/lib/chat-edit/plannerToolDeclarations';
export async function planToolCallsWithRest(
    message: string,
    selectedText: string,
    docTitle: string,
    apiKey: string,
    availableTools: ToolDeclaration[],
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    zaiModels?: ZaiModelId[],
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
    citationStyle: import('@/lib/citationStyle').CitationStyle = 'apa7',
): Promise<ToolCall[] | null> {

    const contents = buildGeminiContents([
        ...history,
        { role: 'user', content: buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills, citationStyle) }
    ]);

    const modelSequence = buildPlannerModelSequence(fallbackModels);
    const geminiApiKeys = collectGeminiApiKeys(apiKey);
    const normalizedTools = normalizeGeminiPlannerTools(availableTools);

    for (let keyIndex = 0; keyIndex < geminiApiKeys.length; keyIndex++) {
        const authHeaders = parseGeminiAuth(geminiApiKeys[keyIndex]!).headers;

        for (let index = 0; index < modelSequence.length; index++) {
            const modelId = modelSequence[index];
            const isLastAttempt = keyIndex === geminiApiKeys.length - 1 && index === modelSequence.length - 1;
            info(`[planner] REST model=${modelId}`);

            try {
                const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`, {
                    method: 'POST',
                    headers: authHeaders,
                    body: JSON.stringify({
                        contents,
                        tools: [{ functionDeclarations: normalizedTools }],
                        toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
                        generationConfig: { temperature: 0.0, maxOutputTokens: 1024 },
                    }),
                    signal: AbortSignal.timeout(PLANNER_REST_TIMEOUT_MS),
                });


                if (!res.ok) {
                    warn(`planToolCalls: HTTP ${res.status} for ${modelId}`);
                    if ((res.status === 401 || res.status === 403 || res.status === 429) && keyIndex < geminiApiKeys.length - 1) {
                        break;
                    }
                    if (!isRetryablePlannerRestError({ status: res.status }) || isLastAttempt) {
                        return null;
                    }
                    continue;
                }

                const json = await res.json();
                const parts: any[] = json.candidates?.[0]?.content?.parts ?? [];
                return parts
                    .filter((p: any) => p.functionCall)
                    .map((p: any) => ({
                        name: p.functionCall.name as string,
                        args: (p.functionCall.args ?? {}) as Record<string, unknown>,
                    }));
            } catch (e) {
                if (!isRetryablePlannerRestError(e) || isLastAttempt) {
                    warn('planToolCallsWithRest failed, skipping planner:', e);
                    return null;
                }
                warn(`planToolCallsWithRest failed for ${modelId}, trying next model:`, e);
            }
        }
    }

    return null;
}

export async function planToolCallsWithCli(
    message: string,
    selectedText: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    apiKey?: string,
    cliFallbackToApiEnabled = false,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    zaiModels?: ZaiModelId[],
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
    citationStyle: import('@/lib/citationStyle').CitationStyle = 'apa7',
): Promise<ToolCall[] | null> {

    const cliModels = buildGeminiCliOptions(fallbackModels);
    info(`[planner] CLI model=${cliModels.apiModelId} fallbacks=[${(cliModels.fallbackModelIds ?? []).join(', ')}]`);
    const client = new GeminiCliClient({
        apiModelId: cliModels.apiModelId,
        fallbackModelIds: cliModels.fallbackModelIds,
        temperature: 0,
        maxOutputTokens: 256,
        enableGoogleSearch: false,
        failFastOnRateLimit: cliFallbackToApiEnabled,
    });
    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills, citationStyle);

    try {
        const toolCalls: ToolCall[] = [];
        for await (const chunk of client.createMessage(
            findSkill('tool_planner')?.body ?? 'Eres un planificador de herramientas. Si no necesitas herramientas, responde sin function calls.',
            [...history as any[], { role: 'user' as const, content: planningPrompt }],

            availableTools.map(tool => ({
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
            })),
        )) {
            if (chunk.type !== 'tool_calls') continue;

            const functionCall = chunk.tool_call?.function;
            if (!functionCall?.name) continue;

            let args: Record<string, unknown> = {};
            const rawArgs = functionCall.arguments;
            if (typeof rawArgs === 'string' && rawArgs.trim()) {
                try {
                    args = JSON.parse(rawArgs) as Record<string, unknown>;
                } catch {
                    args = {};
                }
            }

            toolCalls.push({
                name: String(functionCall.name),
                args,
            });
        }

        return toolCalls;
    } catch (e) {
        if (canFallbackFromCliToApi(e, cliFallbackToApiEnabled, apiKey) && apiKey) {
            warn('planToolCallsWithCli failed. Falling back to Gemini API planner.');
            return planToolCallsWithRest(message, selectedText, docTitle, apiKey!, availableTools, fallbackModels, toolContext, memoryContext, executedTools, docHeadings, blockCount, zaiModels, disableEnrichment, skills, history);
        }

        warn('planToolCallsWithCli failed, skipping planner:', e);
        return null;
    }
}

export async function planToolCallsWithCopilot(
    message: string,
    selectedText: string,
    docTitle: string,
    githubToken: string,
    availableTools: ToolDeclaration[],
    copilotModel?: string,
    copilotReasoningEffort?: string,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    zaiModels?: ZaiModelId[],
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
    citationStyle: import('@/lib/citationStyle').CitationStyle = 'apa7',
): Promise<ToolCall[] | null> {

    const planningPrompt = buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills, citationStyle);

    try {
        const payload = await createCopilotChatCompletion({
            githubToken,
            model: copilotModel,
            reasoningEffort: copilotReasoningEffort as any,
            messages: [
                {
                    role: 'system',
                    content: findSkill('tool_planner')?.body ?? 'Eres un planificador de herramientas. Si no necesitas herramientas, responde sin tool calls.',
                },
                ...history,
                { role: 'user', content: planningPrompt },
            ],

            tools: availableTools.map(tool => ({
                type: 'function',
                function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                },
            })),
            toolChoice: 'auto',
            temperature: 0,
            maxTokens: 256,
            signal: AbortSignal.timeout(PLANNER_REST_TIMEOUT_MS),
        });

        return extractCopilotToolCalls(payload);
    } catch (e) {
        warn('planToolCallsWithCopilot failed, skipping planner:', e);
        return null;
    }
}

export async function planToolCallsWithClaudeCode(
    message: string,
    selectedText: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    claudeCodePath?: string,
    claudeCodeModel?: string,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
    citationStyle: import('@/lib/citationStyle').CitationStyle = 'apa7',
): Promise<ToolCall[] | null> {

    const planningPrompt = buildStaticJsonPlannerPrompt(
        buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills, citationStyle),
        availableTools,
    ) + '\nSin bloques de codigo, sin comillas envolventes, sin comentarios.';
    const systemPrompt = CLAUDE_CODE_STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT;
    try {
        const raw = await invokeClaudeCode({
            systemPrompt,
            prompt: `CONTEXTO HISTÓRICO:\n${history.map(m => `${m.role}: ${m.content}`).join('\n')}\n\nMENSAJE ACTUAL:\n${planningPrompt}`,
            claudeCodePath,
            modelId: claudeCodeModel,
            signal: AbortSignal.timeout(45_000),
        });

        const jsonMatch = raw.match(/\[[\s\S]*\]/);
        if (!jsonMatch) return null;
        const parsed = JSON.parse(jsonMatch[0]);
        if (!Array.isArray(parsed)) return null;
        return parsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
    } catch (e) {
        warn('planToolCallsWithClaudeCode failed:', e);
        return null;
    }
}

export async function planToolCallsWithZai(
    message: string,
    selectedText: string,
    docTitle: string,
    apiKey: string,
    availableTools: ToolDeclaration[],
    zaiModels?: ZaiModelId[],
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
    citationStyle: import('@/lib/citationStyle').CitationStyle = 'apa7',
): Promise<ToolCall[] | null> {

    const planningPrompt = buildStaticJsonPlannerPrompt(
        buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills, citationStyle),
        availableTools,
    );
    const systemPrompt = STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT;
    try {
        info(`[planner] ZAI model=${zaiModels?.[0] ?? 'default'}`);
        const { createProvider } = await import('@/lib/llm/factory');
        const llm = createProvider({ type: 'zai', apiKey, zaiModels });
        const raw = await llm.complete(systemPrompt, [
            ...history,
            { role: 'user', content: planningPrompt }
        ]);

        const jsonMatch = raw.match(/\[[\s\S]*\]/);
        if (!jsonMatch) return null;

        try {
            const repaired = jsonrepair(jsonMatch[0]);
            const parsed = JSON.parse(repaired);
            if (!Array.isArray(parsed)) return null;
            return parsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
        } catch (repairError) {
            // Fallback: try to extract valid JSON array more robustly
            warn('jsonrepair failed, attempting fallback extraction:', repairError);
            try {
                // Try direct JSON parse first
                const directParsed = JSON.parse(jsonMatch[0]);
                if (Array.isArray(directParsed)) {
                    return directParsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
                }
            } catch {
                // Try manual JSON array extraction
                const start = raw.indexOf('[');
                const end = raw.lastIndexOf(']');
                if (start !== -1 && end !== -1 && end > start) {
                    try {
                        const extracted = raw.slice(start, end + 1);
                        // Remove problematic characters that commonly cause JSON parsing issues
                        const cleaned = extracted.replace(/[^[\]{}":,a-zA-Z0-9.\-_\s]/g, ' ');
                        const fallbackParsed = JSON.parse(cleaned);
                        if (Array.isArray(fallbackParsed)) {
                            return fallbackParsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
                        }
                    } catch (fallbackError) {
                        warn('All JSON extraction methods failed:', fallbackError);
                    }
                }
            }
            return null;
        }
    } catch (e) {
        warn('planToolCallsWithZai failed, skipping planner:', e);
        return null;
    }
}

export async function planToolCallsWithCodex(
    message: string,
    selectedText: string,
    docTitle: string,
    codexToken: string | undefined,
    codexModel: string | undefined,
    codexReasoningEffort: string | undefined,
    codexNativeWebSearchEnabled: boolean,
    codexNativeWebSearchMode: 'cached' | 'live',
    availableTools: ToolDeclaration[],
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
    citationStyle: import('@/lib/citationStyle').CitationStyle = 'apa7',
): Promise<ToolCall[] | null> {

    const planningPrompt = buildStaticJsonPlannerPrompt(
        buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills, citationStyle),
        availableTools,
    );
    const systemPrompt = STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT;
    const plannerAttempts = [
        { reasoningEffort: codexReasoningEffort },
        { reasoningEffort: 'low' as const },
    ];

    for (let attempt = 0; attempt < plannerAttempts.length; attempt++) {
        try {
            info(`[planner] Codex model=${codexModel ?? 'default'} attempt=${attempt + 1}/${plannerAttempts.length}`);
            ensureCodexAuthFileCredentials();
            const { OpenAICodexProvider } = await import('@/lib/llm/providers/openai-codex');
            const llm = new OpenAICodexProvider(
                codexToken,
                codexModel as any,
                plannerAttempts[attempt]!.reasoningEffort as any,
                'low',
                codexNativeWebSearchEnabled,
                codexNativeWebSearchMode,
                undefined,
                undefined,
            );
            const raw = await llm.complete(systemPrompt, [
                ...history,
                { role: 'user', content: planningPrompt }
            ], { codexTextVerbosity: 'low' });

            const start = raw.indexOf('[');
            const end = raw.lastIndexOf(']');
            if (start === -1 || end === -1 || end < start) return null;
            let repaired: string;
            try {
                repaired = jsonrepair(raw.slice(start, end + 1));
            } catch {
                try { repaired = jsonrepair(raw); } catch { return null; }
            }
            const parsed = JSON.parse(repaired);
            if (!Array.isArray(parsed)) return null;
            return parsed.filter((p: any) => p?.name).map((p: any) => ({ name: String(p.name), args: (p.args ?? {}) as Record<string, unknown> }));
        } catch (e) {
            const { getCodexFailureInfo } = await import('@/lib/llm/providers/openai-codex');
            const failure = getCodexFailureInfo(e);
            const isLastAttempt = attempt >= plannerAttempts.length - 1;
            warn(`[planner] Codex failed kind=${failure.kind} retryable=${failure.retryable} attempt=${attempt + 1}/${plannerAttempts.length}: ${failure.message}`);
            if (isLastAttempt || !failure.retryable) {
                warn('planToolCallsWithCodex failed, skipping planner:', e);
                return null;
            }
            await new Promise(resolve => setTimeout(resolve, 400));
        }
    }
    return null;
}

export async function planToolCallsWithOllama(
    message: string,
    selectedText: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    ollamaBaseUrl?: string,
    ollamaModelId?: string,
    deepseekModel?: string,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
    citationStyle: import('@/lib/citationStyle').CitationStyle = 'apa7',
): Promise<ToolCall[] | null> {

    const planningPrompt = buildStaticJsonPlannerPrompt(
        buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills, citationStyle),
        availableTools,
    );
    const systemPrompt = STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT;
    try {
        info(`[planner] Ollama model=${ollamaModelId?.trim() || 'default'}`);
        const llm = createProvider('ollama', {
            baseUrl: ollamaBaseUrl,
            modelId: ollamaModelId,
        });
        const raw = await llm.complete(systemPrompt, [
            ...history,
            { role: 'user', content: planningPrompt }
        ]);

        return parsePlannedCallsFromJson(raw);
    } catch (e) {
        warn('planToolCallsWithOllama failed, skipping planner:', e);
        return null;
    }
}

export async function planToolCallsWithDeepSeek(
    message: string,
    selectedText: string,
    docTitle: string,
    availableTools: ToolDeclaration[],
    deepseekApiKey?: string,
    deepseekModel?: string,
    toolContext: string = '',
    memoryContext: string = '',
    executedTools: string[] = [],
    docHeadings: string[] = [],
    blockCount?: number,
    disableEnrichment: boolean = false,
    skills?: import('@/lib/skills').Skill[],
    history: import('@/lib/llm').LLMMessage[] = [],
    citationStyle: import('@/lib/citationStyle').CitationStyle = 'apa7',
): Promise<ToolCall[] | null> {

    const planningPrompt = buildStaticJsonPlannerPrompt(
        buildPlanningPrompt(message, docTitle, toolContext, memoryContext, executedTools, docHeadings, blockCount, selectedText, disableEnrichment, skills, citationStyle),
        availableTools,
    );
    const systemPrompt = STATIC_JSON_TOOL_PLANNER_SYSTEM_PROMPT;
    try {
        const modelName = normalizeDeepSeekModelId(deepseekModel?.trim() || DEEPSEEK_DEFAULT_MODEL);
        info(`[planner] DeepSeek model=${modelName}`);
        const llm = createProvider({ type: 'deepseek', apiKey: deepseekApiKey, deepseekModel: modelName });
        const raw = await llm.complete(systemPrompt, [
            ...history,
            { role: 'user', content: planningPrompt }
        ], { maxOutputTokens: 2048, includeThoughts: false });

        return parsePlannedCallsFromJson(raw);
    } catch (e) {
        warn('planToolCallsWithDeepSeek failed, skipping planner:', e);
        return null;
    }
}

