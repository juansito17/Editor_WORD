import { buildVisibleTaskSteps } from '@/lib/taskClassifier';
import type { TaskComplexity, TaskType } from '@/lib/taskClassifier';
import type { EditScope } from '@/lib/prompts';
import { buildTaskPlanPayload } from '@/lib/thinkingChain';
import type { ToolCall } from './plannerToolDeclarations';

export function buildLegacyInitialTaskPlanUpdate(params: {
    callsToRun: ToolCall[];
    loopCount: number;
    dynamicMaxLoops: number;
    taskType: TaskType;
    complexity: TaskComplexity;
    editScope: EditScope;
    hasDocument: boolean;
}) {
    const plannedNames = params.callsToRun.map(call => call.name);
    const visibleMaxLoops = params.callsToRun.every(call => call.name === 'edit_document')
        ? params.loopCount + 1
        : params.dynamicMaxLoops;

    return buildTaskPlanPayload(
        params.taskType,
        buildVisibleTaskSteps(params.taskType, params.complexity, plannedNames, [], params.editScope, params.hasDocument),
        visibleMaxLoops,
        [],
    );
}
