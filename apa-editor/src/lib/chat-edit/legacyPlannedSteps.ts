import { addStep, type ReasoningStep, type ThinkingChain } from '@/lib/thinkingChain';
import type { ToolCall } from './plannerToolDeclarations';
import { recordToolExecution, type ToolExecutionRecord } from './toolExecutionTracker';
import { toolStepInfo } from './toolStepPresentation';

export type LegacyStepSender = (payload: { reasoning_step: ReasoningStep }) => Promise<void>;

export async function emitLegacyPlannedToolSteps(params: {
    callsToRun: ToolCall[];
    chain: ThinkingChain;
    loopNumber: number;
    toolExecutionRecords: ToolExecutionRecord[];
    toolExecutionByKey: Map<string, ToolExecutionRecord>;
    send: LegacyStepSender;
}): Promise<Map<object, ReasoningStep>> {
    const plannedSteps: Map<object, ReasoningStep> = new Map();
    for (const call of params.callsToRun) {
        recordToolExecution(params.toolExecutionRecords, params.toolExecutionByKey, call, 'planned', params.loopNumber);
        const { label, detail } = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
        const plannedStep = addStep(params.chain, { phase: 'execute', label, toolName: call.name, status: 'pending', detail });
        await params.send({ reasoning_step: plannedStep });
        plannedSteps.set(call, plannedStep);
    }
    return plannedSteps;
}

export async function markLegacyPlannedToolStep(params: {
    callRef: object;
    status: 'running' | 'completed';
    loopNumber: number;
    plannedSteps: Map<object, ReasoningStep>;
    toolExecutionRecords: ToolExecutionRecord[];
    toolExecutionByKey: Map<string, ToolExecutionRecord>;
    send: LegacyStepSender;
}): Promise<void> {
    const call = params.callRef as ToolCall;
    recordToolExecution(
        params.toolExecutionRecords,
        params.toolExecutionByKey,
        call,
        params.status === 'running' ? 'running' : 'succeeded',
        params.loopNumber,
    );
    const plannedStep = params.plannedSteps.get(params.callRef);
    if (!plannedStep) return;
    await params.send({
        reasoning_step: {
            ...plannedStep,
            status: params.status,
            outcome: params.status === 'completed' ? 'ok' : undefined,
        },
    });
}
