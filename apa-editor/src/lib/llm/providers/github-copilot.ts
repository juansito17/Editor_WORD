import { streamCopilotTextCompletion } from '@/lib/githubCopilot';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { messagesToPrompt, collectStream } from '../types';

export class GitHubCopilotProvider implements LLMProvider {
    constructor(
        private readonly githubToken: string,
        private readonly model?: string,
    ) {}

    async *stream(
        system: string,
        messages: LLMMessage[],
        _options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const prompt = messagesToPrompt(messages);
        yield* streamCopilotTextCompletion({
            githubToken: this.githubToken,
            model: this.model,
            systemPrompt: system,
            prompt,
            temperature: 0.3,
            maxTokens: 8192,
            signal: AbortSignal.timeout(120_000),
        });
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }
}
