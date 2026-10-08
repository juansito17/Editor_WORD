
import type { GeminiRestModelId } from '@/lib/llm/types';
import { parsePositiveIntEnv } from '@/lib/chat-edit/longFormSubagentUtils';
import type { ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';

export function isTerminalLocalEditRound(callsToRun: ToolCall[], cumulativePlannerOps: any[]): boolean {
    if (cumulativePlannerOps.length === 0) return false;
    if (callsToRun.length === 0) return false;
    return callsToRun.every(call => call.name === 'edit_document');
}

export function buildCumulativePlannerOpsExplanation(ops: any[]): string {
    const count = ops.length;
    const plural = count === 1 ? 'operacion local' : 'operaciones locales';
    const patchOps = ops.filter(op => op?.op === 'patch_text_all');
    if (patchOps.length > 0 && patchOps.length === count) {
        const targetTypes = Array.from(new Set(
            patchOps
                .map(op => typeof op?.type === 'string' && op.type.trim() ? op.type.trim() : null)
                .filter((value): value is string => Boolean(value)),
        ));
        const scope = targetTypes.length === 1 ? ` en bloques ${targetTypes[0]}` : '';
        return `Aplique ${count} ${plural}${scope}. Los cambios ya quedaron integrados en el documento.`;
    }

    return `Aplique ${count} ${plural}. Los cambios ya quedaron integrados en el documento.`;
}

export const PLANNER_REST_TIMEOUT_MS = parsePositiveIntEnv('PLANNER_REST_TIMEOUT_MS', 120_000);
export const PLANNER_RECONCILIATION_TIMEOUT_MS = parsePositiveIntEnv('PLANNER_RECONCILIATION_TIMEOUT_MS', 90_000);
export const CLASSIFY_SCOPE_TIMEOUT_MS = parsePositiveIntEnv('CLASSIFY_SCOPE_TIMEOUT_MS', 30_000);

export function buildPlannerModelSequence(fallbackModels: GeminiRestModelId[]): GeminiRestModelId[] {
    return Array.from(new Set(fallbackModels));
}

export function isRetryablePlannerRestError(error: unknown): boolean {
    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '').toLowerCase();

    if (status === 408 || status === 429 || status === 503) return true;

    return [
        'timeout',
        'aborted',
        'rate limit',
        'resource_exhausted',
        'unavailable',
        'network',
        'econnreset',
        'etimedout',
    ].some(keyword => message.includes(keyword));
}
