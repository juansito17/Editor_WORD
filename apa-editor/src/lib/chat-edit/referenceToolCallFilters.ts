import { info } from '@/lib/logger';

type ToolCallLike = {
    name: string;
    args: Record<string, unknown>;
};

export function getFetchBatchEndIndex(call: ToolCallLike, totalReferences: number): number | null {
    if (call.name !== 'fetch_batch_references') return null;
    const startRaw = Number(call.args?.startIndex ?? call.args?.start ?? 0);
    const limitRaw = Number(call.args?.limit ?? 10);
    const startIndex = Number.isFinite(startRaw) ? Math.max(0, Math.floor(startRaw)) : 0;
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(10, Math.floor(limitRaw))) : 10;
    return Math.min(totalReferences, startIndex + limit);
}

function getReferenceRange(call: ToolCallLike, totalReferences: number): { startIndex: number; limit: number; endIndex: number } | null {
    if (call.name !== 'fetch_batch_references' && call.name !== 'verify_reference_content_APA7') return null;
    const startRaw = Number(call.args?.startIndex ?? call.args?.start ?? 0);
    const limitRaw = Number(call.args?.limit ?? 10);
    const startIndex = Number.isFinite(startRaw) ? Math.max(0, Math.floor(startRaw)) : 0;
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(10, Math.floor(limitRaw))) : 10;
    return {
        startIndex,
        limit,
        endIndex: Math.min(totalReferences, startIndex + limit),
    };
}

export function trimCoveredReferenceRangeCallsForTest<TCall extends ToolCallLike>(
    calls: TCall[],
    referenceCount: number,
    fetchedReferenceEndIndex: number,
): TCall[] {
    if (referenceCount <= 0 || fetchedReferenceEndIndex <= 0) return calls;
    return calls.flatMap(call => {
        if (call.name === 'verify_reference_content_APA7') return [call];
        if (call.name !== 'fetch_batch_references') return [call];
        const range = getReferenceRange(call, referenceCount);
        if (!range) return [call];
        if (range.endIndex <= fetchedReferenceEndIndex) {
            info(`[loop] Descartando ${call.name}(${range.startIndex}-${range.endIndex - 1}) - rango de referencias ya leido`);
            return [];
        }
        if (range.startIndex < fetchedReferenceEndIndex) {
            const trimmedLimit = Math.max(1, range.endIndex - fetchedReferenceEndIndex);
            info(`[loop] Recortando ${call.name}(${range.startIndex}-${range.endIndex - 1}) a ${fetchedReferenceEndIndex}-${range.endIndex - 1}`);
            return [{
                ...call,
                args: {
                    ...call.args,
                    startIndex: fetchedReferenceEndIndex,
                    start: undefined,
                    limit: trimmedLimit,
                },
            } as TCall];
        }
        return [call];
    });
}

function normalizeReferenceToolArgsForKey(call: ToolCallLike): Record<string, unknown> {
    const args = call.args && typeof call.args === 'object' ? call.args : {};
    if (call.name !== 'verify_reference_content_APA7' && call.name !== 'fetch_batch_references') return args;

    const normalized: Record<string, unknown> = { ...args };
    const startRaw = Number(args.startIndex ?? args.start ?? 0);
    const limitRaw = Number(args.limit ?? 10);
    normalized.startIndex = Number.isFinite(startRaw) ? Math.max(0, Math.floor(startRaw)) : 0;
    normalized.limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(10, Math.floor(limitRaw))) : 10;
    delete normalized.start;
    return normalized;
}

function stableStringifyForToolKey(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableStringifyForToolKey).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.entries(value as Record<string, unknown>)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, nested]) => `${JSON.stringify(key)}:${stableStringifyForToolKey(nested)}`)
            .join(',')}}`;
    }
    return JSON.stringify(value);
}

export function dedupeSameRoundToolCallsForTest<TCall extends ToolCallLike>(calls: TCall[]): TCall[] {
    const seen = new Set<string>();
    return calls.filter(call => {
        const key = `${call.name}:${stableStringifyForToolKey(normalizeReferenceToolArgsForKey(call))}`;
        if (seen.has(key)) {
            info(`[loop] Descartando llamada duplicada ${call.name}`);
            return false;
        }
        seen.add(key);
        return true;
    });
}
