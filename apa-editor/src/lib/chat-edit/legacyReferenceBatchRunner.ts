import type { ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';
import { guardToolResult } from '@/lib/chat-edit/toolResultGuards';
import {
    updateLegacyReferenceProgress,
    type LegacyReferenceProgress,
} from '@/lib/chat-edit/legacyReferenceProgress';
import { shouldContinueReferenceBatch } from './legacyLoopContinuation';

export async function runLegacyNextReferenceBatch(params: {
    fetchedReferenceEndIndex: number;
    referenceCount: number;
    progress: LegacyReferenceProgress;
    referenceContentContext: string;
    execute: (call: ToolCall) => Promise<string | null | undefined>;
    logToolCall: (toolName: string, durationMs: number, resultSize: number, args?: Record<string, unknown>) => void;
}): Promise<{
    progress: LegacyReferenceProgress;
    referenceContentContext: string;
    executed: boolean;
}> {
    const nextBatchCall: ToolCall = {
        name: 'fetch_batch_references',
        args: { startIndex: params.fetchedReferenceEndIndex, limit: 10 },
    };

    const rawBatchResult = await params.execute(nextBatchCall);
    if (!rawBatchResult) {
        return {
            progress: params.progress,
            referenceContentContext: params.referenceContentContext,
            executed: false,
        };
    }

    const batchResult = guardToolResult(rawBatchResult, 'fetch_batch_references');
    params.logToolCall('fetch_batch_references', 0, batchResult.length, nextBatchCall.args);

    return {
        progress: updateLegacyReferenceProgress({
            call: nextBatchCall,
            result: batchResult,
            referenceCount: params.referenceCount,
            current: params.progress,
        }),
        referenceContentContext: `${params.referenceContentContext}\n\n${batchResult}`,
        executed: true,
    };
}

export async function runLegacyReferenceBatchContinuation(params: {
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    loopCount: number;
    dynamicMaxLoops: number;
    availablePlannerToolNames: Set<string>;
    progress: LegacyReferenceProgress;
    referenceContentContext: string;
    execute: (call: ToolCall) => Promise<string | null | undefined>;
    logToolCall: (toolName: string, durationMs: number, resultSize: number, args?: Record<string, unknown>) => void;
    info: (message: string) => void;
}): Promise<{
    shouldContinue: boolean;
    progress: LegacyReferenceProgress;
    referenceContentContext: string;
}> {
    if (!shouldContinueReferenceBatch({
        referenceCount: params.referenceCount,
        fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
        loopCount: params.loopCount,
        dynamicMaxLoops: params.dynamicMaxLoops,
    })) {
        return {
            shouldContinue: false,
            progress: params.progress,
            referenceContentContext: params.referenceContentContext,
        };
    }

    params.info(`[loop] Posponiendo correcciones finales hasta completar lotes de referencias (${params.fetchedReferenceEndIndex}/${params.referenceCount})`);
    let progress = params.progress;
    let referenceContentContext = params.referenceContentContext;
    if (params.availablePlannerToolNames.has('fetch_batch_references')) {
        const batchRun = await runLegacyNextReferenceBatch({
            fetchedReferenceEndIndex: params.fetchedReferenceEndIndex,
            referenceCount: params.referenceCount,
            progress,
            referenceContentContext,
            logToolCall: params.logToolCall,
            execute: params.execute,
        });
        referenceContentContext = batchRun.referenceContentContext;
        progress = batchRun.progress;
    }

    return {
        shouldContinue: true,
        progress,
        referenceContentContext,
    };
}
