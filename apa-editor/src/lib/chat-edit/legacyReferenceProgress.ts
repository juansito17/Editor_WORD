import type { ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';
import { getFetchBatchEndIndex } from '@/lib/chat-edit/referenceToolCallFilters';

export type LegacyReferenceProgress = {
    recommendedNextReferenceIndex: number;
    fetchedReferenceEndIndex: number;
};

export function updateLegacyReferenceProgress(params: {
    call: ToolCall;
    result: string;
    referenceCount: number;
    current: LegacyReferenceProgress;
}): LegacyReferenceProgress {
    let recommendedNextReferenceIndex = params.current.recommendedNextReferenceIndex;
    let fetchedReferenceEndIndex = params.current.fetchedReferenceEndIndex;

    if (params.call.name === 'verify_reference_content_APA7' || params.call.name === 'fetch_batch_references') {
        const match = params.result.match(/Nuevo startIndex sugerido para la siguiente iteraci[oó]n: (\d+)/);
        if (match?.[1]) {
            recommendedNextReferenceIndex = Math.max(recommendedNextReferenceIndex, Number(match[1]));
        }
    }

    if (params.call.name === 'fetch_batch_references') {
        const batchEnd = getFetchBatchEndIndex(params.call, params.referenceCount);
        if (typeof batchEnd === 'number') {
            fetchedReferenceEndIndex = Math.max(fetchedReferenceEndIndex, batchEnd);
        }
    }

    return { recommendedNextReferenceIndex, fetchedReferenceEndIndex };
}
