import { streamCopilotMessages } from '@/lib/githubCopilot';
import type { GitHubCopilotReasoningEffort } from '@/lib/githubCopilotModels';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';
import { buildCompatibleMessages, normalizeFunctionTools } from '../toolPayloads';

export class GitHubCopilotProvider implements LLMProvider {
    constructor(
        private readonly githubToken: string,
        private readonly model?: string,
        private readonly reasoningEffort?: GitHubCopilotReasoningEffort,
    ) {}

    async *stream(
        system: string,
        messages: LLMMessage[],
        options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const tools = normalizeFunctionTools(options?.tools);
        yield* streamCopilotMessages({
            githubToken: this.githubToken,
            model: this.model,
            reasoningEffort: this.reasoningEffort,
            messages: buildCompatibleMessages(system, messages, options?.images),
            tools: tools.map(tool => ({ type: 'function', function: tool })),
            toolChoice: tools.length ? 'auto' : undefined,
            temperature: 0.3,
            maxTokens: Math.min(options?.maxOutputTokens ?? 8192, 128000),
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
        copilotReasoningEffort: body.copilotReasoningEffort,
    }),
    instantiate: (config: Record<string, unknown>): LLMProvider => new GitHubCopilotProvider(
        (config.githubToken as string | undefined) ?? '',
        config.copilotModel as string | undefined,
        config.copilotReasoningEffort as GitHubCopilotReasoningEffort | undefined,
    ),
};
