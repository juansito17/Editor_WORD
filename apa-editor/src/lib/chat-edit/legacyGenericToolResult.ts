import { finalizeStep } from '@/lib/thinkingChain';
import type { ReasoningStep, ThinkingChain } from '@/lib/thinkingChain';
import { guardToolResult } from './toolResultGuards';
import { logToolCall } from './toolLogger';
import { appendLegacyDocumentToolContext } from './legacyDocumentToolContext';
import { getLegacyToolResultBucket } from './legacyToolResultRouting';
import { updateLegacyReferenceProgress } from './legacyReferenceProgress';
import type { ToolCall } from './plannerToolDeclarations';
import type { TaskComplexity } from '@/lib/taskClassifier';
import {
    appendLegacyToolFailureContext,
    appendLegacyToolContext,
    formatLegacyToolContextEntry,
    recordToolExecution,
    type ToolExecutionRecord,
} from './toolExecutionTracker';

export type LegacyGenericToolContexts = {
    toolContextStr: string;
    documentToolContext: string;
    webContext: string;
    verifyContext: string;
    referenceContentContext: string;
    doiContext: string;
    longFormContext: string;
    skillContext: string;
    longFormToolApplied: boolean;
    activatedSkillRole?: string | null;
    complexity?: TaskComplexity;
};

export type LegacyReferenceProgress = {
    recommendedNextReferenceIndex: number;
    fetchedReferenceEndIndex: number;
};

export function handleLegacyEmptyToolResult(params: {
    call: ToolCall;
    startedAt: number;
    loopNumber: number;
    chain: ThinkingChain;
    toolExecStep: ReasoningStep;
    toolExecutionRecords: ToolExecutionRecord[];
    toolExecutionByKey: Map<string, ToolExecutionRecord>;
}): void {
    logToolCall(params.call.name, Date.now() - params.startedAt, 0, params.call.args, 'resultado vacio');
    recordToolExecution(
        params.toolExecutionRecords,
        params.toolExecutionByKey,
        params.call,
        'skipped',
        params.loopNumber,
        { error: 'resultado vacio' },
    );
    finalizeStep(params.chain, params.toolExecStep.stepIndex, 'skipped');
}

export async function handleLegacyGenericToolResult(params: {
    call: ToolCall;
    rawResult: string;
    startedAt: number;
    plannedStep: ReasoningStep | undefined;
    markStep: (call: object, status: 'running' | 'completed') => Promise<void>;
    send: (data: Record<string, unknown>) => Promise<void>;
    referenceCount: number;
    referenceProgress: LegacyReferenceProgress;
    contexts: LegacyGenericToolContexts;
    documentToolKeys: Set<string>;
    documentReadRanges: Set<string>;
    fetchedBlockIndices: Set<number>;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    loopDetectionState: unknown;
    recordToolCallResults: (state: any, calls: ToolCall[], results: string[]) => void;
    getSkillComplexity: (role: string) => TaskComplexity | undefined;
    info: (message: string) => void;
}): Promise<{
    result: string;
    contexts: LegacyGenericToolContexts;
    referenceProgress: LegacyReferenceProgress;
}> {
    const result = guardToolResult(params.rawResult, params.call.name);
    logToolCall(params.call.name, Date.now() - params.startedAt, result.length, params.call.args);

    const toolResultEntry = formatLegacyToolContextEntry({
        toolName: params.call.name,
        lines: [
            `Parametros: ${JSON.stringify(params.call.args).slice(0, 200)}`,
            'Resultado:',
            result,
        ],
    });
    const contexts: LegacyGenericToolContexts = {
        ...params.contexts,
        toolContextStr: appendLegacyToolContext({
            toolContextStr: params.contexts.toolContextStr,
            call: params.call,
            entry: toolResultEntry,
            executedToolNames: params.executedToolNames,
            executedToolKeys: params.executedToolKeys,
        }),
    };

    const referenceProgress = updateLegacyReferenceProgress({
        call: params.call,
        result,
        referenceCount: params.referenceCount,
        current: params.referenceProgress,
    });

    contexts.documentToolContext = appendLegacyDocumentToolContext({
        call: params.call,
        result,
        toolResultEntry,
        documentToolContext: contexts.documentToolContext,
        documentToolKeys: params.documentToolKeys,
        documentReadRanges: params.documentReadRanges,
        fetchedBlockIndices: params.fetchedBlockIndices,
    });

    const resultBucket = getLegacyToolResultBucket(params.call.name);
    if (resultBucket === 'web') {
        contexts.webContext += `\n\n${result}`;
    } else if (resultBucket === 'verify') {
        contexts.verifyContext += `\n\n${result}`;
    } else if (resultBucket === 'referenceContent') {
        contexts.referenceContentContext += `\n\n${result}`;
    } else if (resultBucket === 'doi') {
        contexts.doiContext += `\n\n${result}`;
    } else if (resultBucket === 'longForm') {
        contexts.longFormContext += `\n\n${result}`;
        contexts.longFormToolApplied = true;
    } else if (resultBucket === 'skill') {
        contexts.skillContext += `\n\n${result}`;
        if (params.call.name.startsWith('skill_')) {
            contexts.activatedSkillRole = params.call.name.replace(/^skill_/, '');
            const skillTier = params.getSkillComplexity(contexts.activatedSkillRole);
            if (skillTier) {
                contexts.complexity = skillTier;
                params.info(`[task] complexity actualizada por skill=${contexts.activatedSkillRole} -> ${skillTier}`);
            }
        }
    }

    if (resultBucket === 'web' && params.plannedStep) {
        const resultLen = params.rawResult?.length ?? 0;
        const webDetail = resultLen > 0 ? `${resultLen.toLocaleString()} chars` : '';
        await params.send({
            reasoning_step: {
                ...params.plannedStep,
                detail: webDetail || params.plannedStep.detail,
                status: 'completed',
                outcome: 'ok' as const,
            },
        });
    } else {
        await params.markStep(params.call, 'completed');
    }

    params.recordToolCallResults(params.loopDetectionState, [params.call], [result]);

    return {
        result,
        contexts,
        referenceProgress,
    };
}

export async function handleLegacyGenericToolError(params: {
    error: unknown;
    call: ToolCall;
    loopNumber: number;
    plannedSteps: Map<object, ReasoningStep>;
    toolContextStr: string;
    toolExecutionRecords: ToolExecutionRecord[];
    toolExecutionByKey: Map<string, ToolExecutionRecord>;
    loopDetectionState: unknown;
    send: (data: Record<string, unknown>) => Promise<void>;
    recordToolCallResults: (state: any, calls: ToolCall[], results: string[]) => void;
    warn: (message: string) => void;
}): Promise<{
    toolContextStr: string;
}> {
    const detail = String((params.error as any)?.message ?? params.error ?? 'error desconocido');
    params.warn(`[tool] ${params.call.name} failed: ${detail}`);
    logToolCall(params.call.name, 0, 0, params.call.args, detail);
    recordToolExecution(
        params.toolExecutionRecords,
        params.toolExecutionByKey,
        params.call,
        'failed',
        params.loopNumber,
        { error: detail },
    );
    const toolContextStr = appendLegacyToolFailureContext({
        toolContextStr: params.toolContextStr,
        toolName: params.call.name,
        detail,
    });
    params.recordToolCallResults(params.loopDetectionState, [params.call], [`ERROR: ${detail}`]);
    const planned = params.plannedSteps.get(params.call);
    if (planned) {
        await params.send({ reasoning_step: { ...planned, status: 'completed', outcome: 'failed' } });
    }
    await params.send({ status: 'thinking' });

    return { toolContextStr };
}
