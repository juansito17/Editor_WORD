import { guardAggregateToolContext } from './toolResultGuards';
import type { ToolCall } from './plannerToolDeclarations';
import type { CitationStyle } from '@/lib/citationStyle';

export type LegacyNoToolsExitReason = 'no_tools_after_retry' | 'no_tools_after_hint' | 'no_tools_planned';

export async function resolveLegacyNoToolsRetry(params: {
    callsToRun: ToolCall[];
    loopCount: number;
    intentMessage: string;
    selectedText: string;
    docTitle: string;
    plannerOptions: Record<string, unknown>;
    toolContextStr: string;
    hasDocument: boolean;
    blockCount?: number;
    availablePlannerToolNames: Set<string>;
    callModelForSummary: any;
    hasReferenceBlocks: boolean;
    editScope: any;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    buildToolExecutionKey: (call: ToolCall) => string;
    buildNoToolsRetryHintWithAi: (params: {
        message: string;
        hasDocument: boolean;
        blockCount?: number;
        availableToolNames: Set<string>;
        callModel: any;
    }) => Promise<string | null>;
    planToolCalls: (
        message: string,
        selectedText: string,
        docTitle: string,
        options: any,
        toolContext: string,
    ) => Promise<ToolCall[] | null>;
    reconcileToolPlanWithAi: (params: {
        message: string;
        plannedCalls: ToolCall[] | null | undefined;
        hasReferenceBlocks: boolean;
        hasDocument: boolean;
        editScope: any;
        citationStyle?: CitationStyle;
        availableToolNames: Set<string>;
        callModel: any;
    }) => Promise<ToolCall[] | null | undefined>;
    filterAlreadyExecutedLegacyCalls: (
        calls: ToolCall[] | null | undefined,
        executedToolNames: string[],
        executedToolKeys: Set<string>,
        buildToolExecutionKey: (call: ToolCall) => string,
    ) => ToolCall[];
}): Promise<{
    callsToRun: ToolCall[];
    exitReason?: LegacyNoToolsExitReason;
}> {
    if (params.callsToRun.length > 0) {
        return { callsToRun: params.callsToRun };
    }

    if (params.loopCount !== 0) {
        return { callsToRun: params.callsToRun, exitReason: 'no_tools_planned' };
    }

    const hint = await params.buildNoToolsRetryHintWithAi({
        message: params.intentMessage,
        hasDocument: params.hasDocument,
        blockCount: params.blockCount,
        availableToolNames: params.availablePlannerToolNames,
        callModel: params.callModelForSummary,
    });

    if (!hint) {
        return { callsToRun: params.callsToRun, exitReason: 'no_tools_after_hint' };
    }

    const retriedCalls = await params.planToolCalls(
        params.intentMessage,
        params.selectedText,
        params.docTitle,
        { ...params.plannerOptions, disableEnrichment: undefined, history: undefined },
        guardAggregateToolContext(params.toolContextStr + hint, 'planner-retry'),
    );
    const reconciledRetry = await params.reconcileToolPlanWithAi({
        message: params.intentMessage,
        plannedCalls: retriedCalls,
        hasReferenceBlocks: params.hasReferenceBlocks,
        hasDocument: params.hasDocument,
        editScope: params.editScope,
        citationStyle: params.plannerOptions?.citationStyle as CitationStyle | undefined,
        availableToolNames: params.availablePlannerToolNames,
        callModel: params.callModelForSummary,
    });
    const filteredRetry = params.filterAlreadyExecutedLegacyCalls(
        reconciledRetry,
        params.executedToolNames,
        params.executedToolKeys,
        params.buildToolExecutionKey,
    );

    if (filteredRetry.length > 0) {
        return { callsToRun: filteredRetry };
    }

    return { callsToRun: params.callsToRun, exitReason: 'no_tools_after_retry' };
}
