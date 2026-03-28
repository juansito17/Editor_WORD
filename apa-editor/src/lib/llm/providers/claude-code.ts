import { streamClaudeCode } from '@/lib/claude-code';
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
            images: options?.images,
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
