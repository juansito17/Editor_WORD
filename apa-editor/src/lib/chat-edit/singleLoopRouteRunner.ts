import { addStep, type ThinkingChain } from '@/lib/thinkingChain';
import type { WebSearchModelId } from '@/lib/referenceTools';
import type { EditScope, SectionInfo } from '@/lib/prompts';
import type { CitationStyle } from '@/lib/citationStyle';
import { isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';
import { buildSrsSkeleton } from '@/lib/srsTemplate';
import { runAndFinalizeSingleLoop } from './singleLoopFinalResponse';
import { buildSingleLoopRuntime, buildSingleLoopToolDispatcher } from './singleLoopRuntime';
import type { TaskType } from '@/lib/taskClassifier';

/**
 * An SRS is never invented from a blank canvas: when the user asks to create
 * one and the canvas is empty, the deterministic template is seeded first.
 */
export function shouldSeedSrsTemplate(params: {
    documentCreationRequested: boolean;
    hasDocument: boolean;
    reviewOnly: boolean;
    planOnly: boolean;
    documentFormat?: DocumentFormat;
    citationStyle?: CitationStyle;
}): boolean {
    return params.documentCreationRequested
        && !params.hasDocument
        && !params.reviewOnly
        && !params.planOnly
        && isSrsFormat(normalizeDocumentFormat(params.documentFormat, params.citationStyle));
}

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
    documentFormat?: DocumentFormat;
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

    // An SRS is never invented from a blank canvas: the deterministic template
    // is placed first and the model edits it by operations, so the structure is
    // always the template's. Marking the blocks as modified makes the final
    // response return the document even if the model adds nothing.
    const seedSrsTemplate = shouldSeedSrsTemplate(params);
    if (seedSrsTemplate) {
        currentBlocks = buildSrsSkeleton();
        params.setBlocks(currentBlocks);
        blocksModifiedByTools = true;
        params.info('[single-loop] plantilla IEEE 830 sembrada en el lienzo vacío');
    }
    const hasDocument = seedSrsTemplate ? true : params.hasDocument;
    const documentCreationRequested = seedSrsTemplate ? false : params.documentCreationRequested;
    const intentMessage = seedSrsTemplate
        ? `${params.intentMessage}

[Sistema: la plantilla IEEE 830 completa ya está insertada en el documento y su esquema con índices está en el contexto, así que no necesitas leerla bloque a bloque. Con UNA edición agrupada (edit_document, modify por índice) rellena la portada (project, revision, autor) y la ficha con los datos que el usuario dio, y las secciones para las que aportó información; los requisitos funcionales nuevos se añaden con add_srs_requirement. No escribas números en los títulos ni inventes requisitos o datos; lo demás conserva su marcador [Completar].]`
        : params.intentMessage;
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
        intentMessage,
        hasDocument,
        documentCreationRequested,
        sectionInfo: params.sectionInfo,
        editScope: params.editScope,
        blocks: currentBlocks,
        selectionContext: params.selectionContext,
        focalIndices: params.focalIndices,
        reviewOnly: params.reviewOnly,
        planOnly: params.planOnly,
        recentHistory: params.recentHistory,
        complexity: params.complexity,
        providerGenerationConfig: params.providerGenerationConfig,
        citationStyle: params.citationStyle,
        documentFormat: params.documentFormat,
    });

    const boundExecuteTool = buildSingleLoopToolDispatcher({
        provider: params.provider,
        providerGenerationConfig: params.providerGenerationConfig,
        attachmentIds: singleLoopRuntime.editorMessages.flatMap(message => message.attachments?.map(attachment => attachment.id) ?? []),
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
        documentFormat: params.documentFormat,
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
                onEvent: event => params.send({ llm_event: event }),
                signal: params.providerGenerationConfig.signal,
                includeThoughts: params.provider !== 'openai-codex',
                maxOutputTokens: 384_000,
            },
            blocks: currentBlocks!,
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
        hasDocument,
        documentCreationRequested,
        documentFormat: params.documentFormat,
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
