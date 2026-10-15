import { assertPersonalEdition } from '@/lib/edition';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { query, type Options, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { normalizeClaudeCodeModel } from './claudeCodeModels';
export { CLAUDE_CODE_MODEL_OPTIONS, DEFAULT_CLAUDE_CODE_MODEL, normalizeClaudeCodeModel } from './claudeCodeModels';
export type { ClaudeCodeModelId } from './claudeCodeModels';

/**
 * Claude through the user's Claude subscription (the Claude Code login), via
 * the Claude Agent SDK. Every query runs isolated from the user's own Claude
 * Code setup: no claude.ai connectors, MCP servers, skills, subagents,
 * settings files or built-in tools reach the model; only what this app passes.
 * That keeps each request small (the user's connectors alone add tens of
 * thousands of tokens) and keeps the editor from acting on the user's accounts.
 */

export interface ClaudeQueryConfig {
    systemPrompt: string;
    claudeCodePath?: string;
    modelId?: string;
    signal?: AbortSignal;
}

/** Only an existing absolute path overrides the CLI bundled with the SDK. */
function resolveExecutable(claudeCodePath?: string): string | undefined {
    const value = claudeCodePath?.trim();
    return value && path.isAbsolute(value) && existsSync(value) ? value : undefined;
}

export function buildClaudeQueryOptions(config: ClaudeQueryConfig, abortController: AbortController): Options {
    const env: Record<string, string | undefined> = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'apa-editor' };
    // With an API key in the environment the CLI would bill the API instead of the subscription.
    delete env.ANTHROPIC_API_KEY;
    return {
        model: normalizeClaudeCodeModel(config.modelId),
        systemPrompt: config.systemPrompt,
        tools: [],
        strictMcpConfig: true,
        settings: { disableClaudeAiConnectors: true },
        settingSources: [],
        skills: [],
        agents: {},
        persistSession: false,
        includePartialMessages: true,
        abortController,
        env,
        pathToClaudeCodeExecutable: resolveExecutable(config.claudeCodePath),
    };
}

/** Earlier turns as context for a fresh, stateless query. */
export function formatClaudeHistory(history: Array<{ role: string; content: string }>): string {
    const turns = history
        .filter(turn => turn.content?.trim())
        .map(turn => `${turn.role === 'assistant' ? 'Asistente' : 'Usuario'}:\n${turn.content.trim()}`);
    return turns.length > 0 ? `<historial_de_conversacion>\n${turns.join('\n\n')}\n</historial_de_conversacion>\n\n` : '';
}

export function buildClaudeUserMessage(text: string, images: { data: string; mimeType: string }[] = []): SDKUserMessage {
    return {
        type: 'user',
        parent_tool_use_id: null,
        message: {
            role: 'user',
            content: images.length === 0 ? text : [
                ...images.map(image => ({
                    type: 'image' as const,
                    source: { type: 'base64' as const, media_type: image.mimeType as 'image/png', data: image.data },
                })),
                { type: 'text' as const, text },
            ],
        },
    };
}

/**
 * Runs a query and yields its messages. The prompt stays open until the result
 * arrives: in-process MCP tools talk to the CLI over the same channel, so the
 * input must not end while the agent may still call them.
 */
export async function* runClaudeQuery(params: {
    config: ClaudeQueryConfig;
    message: SDKUserMessage;
    options?: Partial<Options>;
}): AsyncGenerator<SDKMessage> {
    // Runs on the server owner's Claude subscription: personal edition only.
    assertPersonalEdition('Claude (suscripción)');
    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    if (params.config.signal?.aborted) throw new Error('Claude cancelado antes de iniciar.');
    params.config.signal?.addEventListener('abort', onAbort, { once: true });

    let finishInput: () => void = () => {};
    const inputDone = new Promise<void>(resolve => { finishInput = resolve; });
    async function* input(): AsyncGenerator<SDKUserMessage> {
        yield params.message;
        await inputDone;
    }

    const q = query({
        prompt: input(),
        options: { ...buildClaudeQueryOptions(params.config, abortController), ...params.options },
    });
    try {
        for await (const message of q) {
            yield message;
            if (message.type === 'result') break;
        }
    } finally {
        finishInput();
        params.config.signal?.removeEventListener('abort', onAbort);
        q.close();
    }
}

export function claudeResultError(message: Extract<SDKMessage, { type: 'result' }>): Error | null {
    if (message.subtype === 'success' && !message.is_error) return null;
    const detail = 'errors' in message && message.errors?.length ? message.errors.join('; ') : message.subtype;
    return new Error(`Claude Code: ${detail}`);
}

/**
 * One answer without tools, streamed as it is written. Thoughts are yielded
 * with the \x00THOUGHT\x00 prefix used by every provider.
 */
export async function* streamClaudeCode(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath?: string;
    modelId?: string;
    signal?: AbortSignal;
    images?: { data: string; mimeType: string }[];
    includeThoughts?: boolean;
    history?: { role: 'user' | 'assistant'; content: string }[];
    onSessionId?: (sessionId: string) => void;
}): AsyncGenerator<string> {
    const text = formatClaudeHistory(options.history ?? []) + options.prompt;
    let yieldedText = false;
    for await (const message of runClaudeQuery({
        config: options,
        message: buildClaudeUserMessage(text, options.images),
        options: { maxTurns: 1 },
    })) {
        if (message.type === 'stream_event' && message.event.type === 'content_block_delta') {
            const delta = message.event.delta;
            if (delta.type === 'text_delta' && delta.text) {
                yieldedText = true;
                yield delta.text;
            } else if (delta.type === 'thinking_delta' && delta.thinking && options.includeThoughts !== false) {
                yield `\x00THOUGHT\x00${delta.thinking}`;
            }
        } else if (message.type === 'result') {
            const error = claudeResultError(message);
            if (error) throw error;
            options.onSessionId?.(message.session_id);
            if (!yieldedText && message.subtype === 'success' && message.result) yield message.result;
        }
    }
}

export async function invokeClaudeCode(options: {
    systemPrompt: string;
    prompt: string;
    claudeCodePath?: string;
    modelId?: string;
    signal?: AbortSignal;
}): Promise<string> {
    let result = '';
    for await (const chunk of streamClaudeCode({ ...options, includeThoughts: false })) result += chunk;
    return result;
}
