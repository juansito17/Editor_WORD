import { streamClaudeCode } from '@/lib/claude-code';
import { messageImages } from '@/lib/media/messageImages';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';

/**
 * Claude through the user's subscription. This provider answers single
 * prompts (summaries, classification, one-shot generation); the chat agent
 * drives Claude with native tools through `runClaudeAgentLoop` instead.
 */
export class ClaudeCodeProvider implements LLMProvider {
    constructor(
        readonly claudeCodePath?: string,
        readonly modelId?: string,
    ) {}

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const lastMsg = messages[messages.length - 1];
        yield* streamClaudeCode({
            systemPrompt: system,
            prompt: lastMsg?.content ?? '',
            history: messages.slice(0, -1).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
            claudeCodePath: this.claudeCodePath,
            modelId: this.modelId,
            images: [...messages.flatMap(messageImages), ...(options?.images ?? [])],
            includeThoughts: options?.includeThoughts,
            signal: options?.signal,
            onSessionId: options?.onSessionId,
        });
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }
}

export const claudeCodeDefinition = {
    id: 'claude-code' as const,
    label: 'Claude (suscripción)',
    extractConfig: (body: Record<string, unknown>) => ({
        claudeCodePath: body.claudeCodePath,
        claudeCodeModel: body.claudeCodeModel,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new ClaudeCodeProvider(
        config.claudeCodePath as string | undefined,
        config.claudeCodeModel as string | undefined,
    ),
};
