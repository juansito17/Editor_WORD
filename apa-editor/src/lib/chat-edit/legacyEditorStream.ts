import type { GeminiUsageMetadata } from '@/lib/geminiCostCalculator';
import { sendGeminiCostInfo } from './routeHttpUtils';

export async function collectLegacyEditorStream(params: {
    messageStream: AsyncIterable<string>;
    jsonSeparator: string;
    send: (data: object) => Promise<void>;
    info: (message: string) => void;
}): Promise<{
    buffer: string;
    sepMatchIdx: number;
    sepEndIdx: number;
}> {
    let buffer = '';
    let expDone = false;
    let sepMatchIdx = -1;
    let sepEndIdx = -1;
    let pendingThought = '';
    let thinkingStarted = false;
    let capturedUsageInfo: { model: string; usage: GeminiUsageMetadata } | null = null;

    for await (const text of params.messageStream) {
        if (text.startsWith('\x00THOUGHT\x00')) {
            const chunk = text.slice('\x00THOUGHT\x00'.length);
            pendingThought += chunk;
            if (!thinkingStarted) {
                thinkingStarted = true;
                await params.send({ thinking_start: true });
            }
            await params.send({ thinking_delta: chunk });
            continue;
        }

        if (text.startsWith('\x00USAGE\x00')) {
            try {
                const usagePayload = JSON.parse(text.slice('\x00USAGE\x00'.length));
                if (usagePayload.model && usagePayload.usage) {
                    const hasOutput = typeof usagePayload.usage.candidatesTokenCount === 'number' && usagePayload.usage.candidatesTokenCount > 0;
                    if (!capturedUsageInfo || hasOutput) {
                        capturedUsageInfo = usagePayload;
                        if (!hasOutput && usagePayload.usage.totalTokenCount && usagePayload.usage.promptTokenCount) {
                            const estimated = usagePayload.usage.totalTokenCount - usagePayload.usage.promptTokenCount;
                            if (estimated > 0) usagePayload.usage.candidatesTokenCount = estimated;
                        }
                        params.info(`[usage] model=${usagePayload.model} input=${usagePayload.usage.promptTokenCount} output=${usagePayload.usage.candidatesTokenCount} total=${usagePayload.usage.totalTokenCount}`);
                    }
                }
            } catch {
                // Ignore malformed usage side-channel chunks.
            }
            continue;
        }

        if (pendingThought) {
            await params.send({ thinking_end: pendingThought });
            pendingThought = '';
            thinkingStarted = false;
        }
        buffer += text;

        if (!expDone) {
            const index = buffer.indexOf(params.jsonSeparator);
            if (index !== -1) {
                sepMatchIdx = index;
                sepEndIdx = index + params.jsonSeparator.length;
                expDone = true;
            }
        }
    }

    await sendGeminiCostInfo({ capturedUsageInfo, send: params.send, info: params.info });

    return { buffer, sepMatchIdx, sepEndIdx };
}
