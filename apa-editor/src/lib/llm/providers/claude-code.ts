import { streamClaudeCode } from '@/lib/claude-code';
import { messageImages } from '@/lib/media/messageImages';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';

export class ClaudeCodeProvider implements LLMProvider {
    constructor(
        private readonly claudeCodePath?: string,
        private readonly modelId?: string,
    ) {}

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        // Separar historial previo del prompt actual (último mensaje de usuario)
        const lastMsg = messages[messages.length - 1];
        const history = messages
            .slice(0, -1)
            .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));

        const commonOpts = {
            systemPrompt: system,
            prompt: lastMsg?.content ?? '',
            claudeCodePath: this.claudeCodePath,
            modelId: this.modelId,
            images: [...messages.flatMap(messageImages), ...(options?.images ?? [])],
            includeThoughts: options?.includeThoughts,
            signal: options?.signal,
            history,
            onSessionId: options?.onSessionId,
        };

        // Si usamos --resume y el proceso falla (sesión expirada/inválida), reintentar sin ella
        if (options?.resumeSessionId) {
            try {
                yield* streamClaudeCode({ ...commonOpts, resumeSessionId: options.resumeSessionId });
                return;
            } catch (e: any) {
                const isExitError = typeof e?.message === 'string' && e.message.includes('terminó con código');
                if (!isExitError) throw e;
                // Fallthrough: reintentar con sesión nueva
            }
        }

        yield* streamClaudeCode({ ...commonOpts, sessionId: options?.sessionId });
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }
}

export const claudeCodeDefinition = {
    id: 'claude-code' as const,
    label: 'Claude Code',
    extractConfig: (body: Record<string, unknown>) => ({
        claudeCodePath: body.claudeCodePath,
        claudeCodeModel: body.claudeCodeModel,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new ClaudeCodeProvider(
        config.claudeCodePath as string | undefined,
        config.claudeCodeModel as string | undefined,
    ),
};
