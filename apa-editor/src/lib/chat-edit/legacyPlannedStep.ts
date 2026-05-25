import type { ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';
import { normalizePlannerTextArg } from '@/lib/chat-edit/plannerToolDeclarations';
import {
    formatEditDocumentDetail,
    formatReadBlocksRange,
} from '@/lib/chat-edit/toolStepPresentation';
import type { ReasoningStep } from '@/lib/thinkingChain';

export async function markLegacyPlannedStepRunning(params: {
    call: ToolCall;
    plannedSteps: Map<object, ReasoningStep>;
    send: (data: object) => Promise<void>;
    markStep: (callRef: object, status: 'running' | 'completed') => Promise<void>;
}): Promise<ReasoningStep | undefined> {
    let plannedStep = params.plannedSteps.get(params.call);
    let dynamicDetail: string | undefined;

    if (params.call.name === 'search_document' || params.call.name === 'grep_search') {
        const sqQuery = normalizePlannerTextArg(params.call.args.query ?? params.call.args.regex);
        dynamicDetail = sqQuery
            ? `"${sqQuery.slice(0, 50)}"${params.call.args.type ? ` · tipo: ${params.call.args.type}` : ''}`
            : (params.call.args.type ? `tipo: ${params.call.args.type}` : '');
    } else if (params.call.name === 'read_blocks') {
        dynamicDetail = formatReadBlocksRange(params.call.args as Record<string, unknown> | undefined);
    } else if (params.call.name === 'edit_document') {
        dynamicDetail = formatEditDocumentDetail(params.call.args as Record<string, unknown> | undefined);
    }

    if (dynamicDetail !== undefined && plannedStep) {
        plannedStep = { ...plannedStep, detail: dynamicDetail };
        params.plannedSteps.set(params.call, plannedStep);
        await params.send({ reasoning_step: { ...plannedStep, status: 'running' } });
        return plannedStep;
    }

    if (dynamicDetail === undefined) {
        await params.markStep(params.call, 'running');
    }
    return plannedStep;
}
