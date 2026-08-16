import { addStep, type ThinkingChain } from '@/lib/thinkingChain';
import type { WebSearchModelId } from '@/lib/referenceTools';
import type { EditScope, SectionInfo } from '@/lib/prompts';
import type { CitationStyle } from '@/lib/citationStyle';
import { runAndFinalizeSingleLoop } from './singleLoopFinalResponse';
import { buildSingleLoopRuntime, buildSingleLoopToolDispatcher } from './singleLoopRuntime';
import type { TaskType } from '@/lib/taskClassifier';

export async function runSingleLoopRoutePath(params: {
    provider: string;
    effectiveApiKey?: string;
    codexManagedWebSearchEnabled: unknown;
    sessionId: unknown;
    intentMessage: string;
    message: string;
    hasDocument: boolean;
    documentCreationRequested: boolean;
    sectionInfo: SectionInfo | null;
    editScope: EditScope;
    blocks: any[] | null | undefined;
    setBlocks: (blocks: any[]) => void;
    selectionContext?: { blockIndices: number[]; selectedText: string };
    focalIndices: Set<number>;
    reviewOnly: boolean;
    planOnly: boolean;
    recentHistory: Array<{ role: string; content: string }>;
    complexity: string;
    providerGenerationConfig: any;
    citationStyle: CitationStyle;
    bodyApiKey?: string;
    send: (data: object) => Promise<void>;
    disableEnrichment: boolean;
    referenceContentContext: string;
    webSearchPrimaryModel?: WebSearchModelId;
    executeTool: any;
    docTitle?: string;
    chain: ThinkingChain;
    webSearchBackend: unknown;
    taskType: TaskType;
    furSummary: any;
    loopCount: number;
    dynamicMaxLoops: number;
    chatImages: any[];
    warn: (...args: unknown[]) => void;
    info: (message: string) => void;
    setFurSummary: (summary: any) => void;
}): Promise<void> {
    params.info('[single-loop] Starting single-LLM-loop path');
    let blocksModifiedByTools = false;
    let currentBlocks = params.blocks;
    const setCurrentBlocks = (nextBlocks: any[]) => {
        currentBlocks = nextBlocks;
        params.setBlocks(nextBlocks);
    };
    const loopStep = addStep(params.chain, { phase: 'plan', label: 'Iniciando loop unificado', detail: 'El LLM decidira herramientas y generara la respuesta final' });
    await params.send({ reasoning_step: loopStep });

    const singleLoopRuntime = buildSingleLoopRuntime({
        provider: params.provider,
        effectiveApiKey: params.effectiveApiKey,
        codexManagedWebSearchEnabled: params.codexManagedWebSearchEnabled,
        sessionId: params.sessionId,
        intentMessage: params.intentMessage,
        hasDocument: params.hasDocument,
        documentCreationRequested: params.documentCreationRequested,
        sectionInfo: params.sectionInfo,
        editScope: params.editScope,
        blocks: params.blocks,
        selectionContext: params.selectionContext,
        focalIndices: params.focalIndices,
        reviewOnly: params.reviewOnly,
        planOnly: params.planOnly,
        recentHistory: params.recentHistory,
        complexity: params.complexity,
        providerGenerationConfig: params.providerGenerationConfig,
        citationStyle: params.citationStyle,
    });

    const boundExecuteTool = buildSingleLoopToolDispatcher({
        provider: params.provider,
        providerGenerationConfig: params.providerGenerationConfig,
        bodyApiKey: params.bodyApiKey,
        getBlocks: () => currentBlocks!,
        setBlocks: setCurrentBlocks,
        markModified: () => { blocksModifiedByTools = true; },
        setFurSummary: params.setFurSummary,
        intentMessage: params.intentMessage,
        originalMessage: params.message,
        send: params.send,
        sessionId: params.sessionId,
        effectiveApiKey: params.effectiveApiKey,
        disableEnrichment: params.disableEnrichment,
        referenceContentContext: params.referenceContentContext,
        citationStyle: params.citationStyle,
        webSearchPrimaryModel: params.webSearchPrimaryModel,
        executeTool: params.executeTool,
        docTitle: params.docTitle,
        chain: params.chain,
        codexManagedWebSearchEnabled: params.codexManagedWebSearchEnabled,
        webSearchBackend: params.webSearchBackend,
        warn: params.warn,
        info: params.info,
    });

    const loopResult = await runAndFinalizeSingleLoop({
        runParams: {
            provider: params.provider,
            systemPrompt: singleLoopRuntime.systemPrompt,
            messages: singleLoopRuntime.editorMessages,
            tools: singleLoopRuntime.allToolDeclarations,
            llmProvider: singleLoopRuntime.llmProviderForLoop,
            llmOptions: {
                thinkingBudget: singleLoopRuntime.thinkingBudgetForLoop,
                images: params.chatImages,
                includeThoughts: params.provider !== 'openai-codex',
                maxOutputTokens: 384_000,
            },
            blocks: params.blocks!,
            maxLoops: params.dynamicMaxLoops,
            send: params.send,
            executeTool: boundExecuteTool,
            mode: singleLoopRuntime.loopMode,
            reviewOnly: params.reviewOnly,
            planOnly: params.planOnly,
            citationStyle: params.citationStyle,
        },
        getBlocks: () => currentBlocks!,
        getBlocksModifiedByTools: () => blocksModifiedByTools,
        markBlocksModifiedByTools: () => { blocksModifiedByTools = true; },
        reviewOnly: params.reviewOnly,
        hasDocument: params.hasDocument,
        documentCreationRequested: params.documentCreationRequested,
        taskType: params.taskType,
        sectionInfo: params.sectionInfo,
        sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
        snapshotMessage: params.intentMessage || params.message || '',
        furSummary: params.furSummary,
        chain: params.chain,
        loopCount: params.loopCount,
        send: params.send,
    });
    params.info(`[single-loop] exit=${loopResult.exitReason} loops=${loopResult.loopCount} toolCalls=${loopResult.toolCalls.map(tc => tc.name).join(',') || 'none'}`);
}
