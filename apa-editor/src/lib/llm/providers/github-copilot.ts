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
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const prompt = messagesToPrompt(messages);
        yield* streamCopilotTextCompletion({
            githubToken: this.githubToken,
            model: this.model,
            systemPrompt: system,
            prompt,
            temperature: 0.3,
            maxTokens: 8192,
            signal: options?.signal ?? AbortSignal.timeout(300_000),
        });
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        return collectStream(this.stream(system, messages, options));
    }
}

export const githubCopilotDefinition = {
    id: 'github-copilot' as const,
    label: 'GitHub Copilot',
    extractConfig: (body: Record<string, unknown>) => ({
        githubToken: body.githubToken,
        copilotModel: body.copilotModel,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new GitHubCopilotProvider(
        (config.githubToken as string | undefined) ?? '',
        config.copilotModel as string | undefined,
    ),
};
