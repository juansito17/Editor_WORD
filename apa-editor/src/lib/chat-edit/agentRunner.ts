import type { WebSearchModelId } from '@/lib/referenceTools';
import type { ThinkingChain } from '@/lib/thinkingChain';
import type { CitationStyle } from '@/lib/citationStyle';
import type { DocumentFormat } from '@/lib/documentFormat';
import { info } from '@/lib/logger';
import { ensureBlockIds } from '@/lib/blockIds';
import { EDIT_TOOL_NAMES, runAgentLoop, type AgentLoopResult } from './agentLoop';
import { buildResumeSummary, type ExecutedToolCall } from './resumeSummary';
import { resultLooksLikeToolError } from './toolStepPresentation';
import { isStreamAbortError } from './routeHttpUtils';
import { selectedAccess } from '@/lib/media/selectedAccess';
import { runClaudeAgentLoop } from './claudeAgentLoop';
import { sendAgentFinalResponse } from './agentResponse';
import { createAgentSessionOutputs, type PendingComment } from './agentSessionTools';
import { buildSingleLoopRuntime, buildSingleLoopToolDispatcher } from './singleLoopRuntime';
import type { DocumentImage } from './documentImagesTool';
import { resolveDocImageTokens } from './attachmentImagesTool';
import { resolveProjectImageTokens } from './projectTools';

const FORWARDED_LLM_EVENTS = new Set(['sources', 'media', 'media-job']);
/** Settings values of the Claude effort selector. */
const CLAUDE_EFFORT: Record<string, 'low' | 'medium' | 'high' | undefined> = { low: 'low', normal: 'medium', medium: 'medium', high: 'high' };

/**
 * Runs one chat turn: builds the prompt and tools, lets the agent work and
 * sends the final response. Tools update `blocks` as they run; the document is
 * returned to the client only when a tool changed it.
 */
export async function runChatAgent(params: {
    provider: string;
    providerGenerationConfig: any;
    effectiveApiKey?: string;
    bodyApiKey?: string;
    codexManagedWebSearchEnabled: unknown;
    webSearchBackend: unknown;
    webSearchPrimaryModel?: WebSearchModelId;
    sessionId: unknown;
    message: string;
    intentMessage: string;
    blocks: any[] | null | undefined;
    hasDocument: boolean;
    selectionContext?: { blockIndices: number[]; selectedText: string };
    /** Review comments still pending in the editor; read_comments hands them to the model. */
    pendingComments?: PendingComment[];
    focalIndices: Set<number>;
    planOnly: boolean;
    recentHistory: Array<{ role: string; content: string }>;
    memoryContext?: string;
    chatImages: any[];
    citationStyle: CitationStyle;
    documentFormat?: DocumentFormat;
    disableEnrichment: boolean;
    docTitle?: string;
    chain: ThinkingChain;
    /** Effort chosen in the settings for Claude through the subscription. */
    claudeEffortLevel?: unknown;
    executeTool: any;
    send: (data: object) => Promise<void>;
    warn: (...args: unknown[]) => void;
}): Promise<void> {
    let blocks: any[] = Array.isArray(params.blocks) ? ensureBlockIds(params.blocks) : [];
    let blocksModified = false;
    let furSummary: { deletedCount: number; total: number; details: string[] } | null = null;
    const sessionOutputs = createAgentSessionOutputs();
    // Document images a tool asked to show; the loop hands them to the model on its next turn.
    const toolImages: DocumentImage[] = [];
    const takeToolImages = () => toolImages.splice(0);
    const snapshotMessage = params.intentMessage || params.message || '';

    const runtime = buildSingleLoopRuntime({
        provider: params.provider,
        effectiveApiKey: params.effectiveApiKey,
        codexManagedWebSearchEnabled: params.codexManagedWebSearchEnabled,
        sessionId: params.sessionId,
        intentMessage: params.intentMessage,
        hasDocument: params.hasDocument,
        documentCreationRequested: false,
        sectionInfo: null,
        editScope: 'full',
        blocks,
        selectionContext: params.selectionContext,
        focalIndices: params.focalIndices,
        reviewOnly: params.planOnly,
        planOnly: params.planOnly,
        recentHistory: params.recentHistory,
        providerGenerationConfig: params.providerGenerationConfig,
        citationStyle: params.citationStyle,
        documentFormat: params.documentFormat,
        memoryContext: params.memoryContext,
    });

    const attachmentIds = runtime.editorMessages.flatMap(message => message.attachments?.map(attachment => attachment.id).filter(Boolean) ?? []);
    const executeTool = buildSingleLoopToolDispatcher({
        provider: params.provider,
        providerGenerationConfig: params.providerGenerationConfig,
        attachmentIds,
        bodyApiKey: params.bodyApiKey,
        getBlocks: () => blocks,
        // Blocks created by a tool (insertions, templates, generated charts) get an id right away.
        setBlocks: next => { blocks = ensureBlockIds(next); },
        markModified: () => { blocksModified = true; },
        setFurSummary: summary => { furSummary = summary; },
        sessionOutputs,
        pendingComments: params.pendingComments ?? [],
        visionSink: toolImages,
        intentMessage: params.intentMessage,
        originalMessage: params.message,
        // The loop draws one step per tool call; steps a tool publishes on its
        // own would collide with those numbers, so only its other events pass.
        send: data => ('reasoning_step' in data || 'thought' in data ? Promise.resolve() : params.send(data)),
        sessionId: params.sessionId,
        effectiveApiKey: params.effectiveApiKey,
        disableEnrichment: params.disableEnrichment,
        referenceContentContext: '',
        citationStyle: params.citationStyle,
        documentFormat: params.documentFormat,
        webSearchPrimaryModel: params.webSearchPrimaryModel,
        executeTool: params.executeTool,
        docTitle: params.docTitle,
        chain: params.chain,
        codexManagedWebSearchEnabled: params.codexManagedWebSearchEnabled,
        webSearchBackend: params.webSearchBackend,
        warn: params.warn,
        info,
    });

    const toolCalls: AgentLoopResult['toolCalls'] = [];
    const executedCalls: ExecutedToolCall[] = [];
    const trackedExecuteTool = async (call: AgentLoopResult['toolCalls'][number]) => {
        toolCalls.push(call);
        try {
            const output = await executeTool(call);
            executedCalls.push({ call, failed: resultLooksLikeToolError(output) });
            return output;
        } catch (error) {
            executedCalls.push({ call, failed: true });
            throw error;
        }
    };
    let result: AgentLoopResult;
    try {
        result = params.provider === 'claude-code'
            // Claude through the subscription runs its own loop with native tools.
            ? await runClaudeAgentLoop({
                systemPrompt: runtime.systemPrompt,
                messages: runtime.editorMessages,
                tools: runtime.allToolDeclarations,
                send: params.send,
                executeTool: trackedExecuteTool,
                takeToolImages,
                claudeCodePath: params.providerGenerationConfig.claudeCodePath,
                modelId: params.providerGenerationConfig.claudeCodeModel,
                signal: params.providerGenerationConfig.signal,
                images: params.chatImages,
                effort: CLAUDE_EFFORT[String(params.claudeEffortLevel)],
            })
            : await runAgentLoop({
                provider: params.provider,
                systemPrompt: runtime.systemPrompt,
                messages: runtime.editorMessages,
                tools: runtime.allToolDeclarations,
                llmProvider: runtime.llmProviderForLoop,
                llmOptions: {
                    thinkingBudget: runtime.thinkingBudgetForLoop,
                    images: params.chatImages,
                    // Text, thoughts and tool calls already reach the client as delta,
                    // thinking_* and reasoning_step events; only forward what has no equivalent.
                    onEvent: event => FORWARDED_LLM_EVENTS.has(event.type) ? params.send({ llm_event: event }) : undefined,
                    signal: params.providerGenerationConfig.signal,
                    includeThoughts: true,
                    maxOutputTokens: 384_000,
                    // One cache key per chat, so every turn reuses the cached prompt prefix (Codex).
                    sessionId: typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : undefined,
                },
                send: params.send,
                executeTool: trackedExecuteTool,
                takeToolImages,
                mode: runtime.loopMode,
                citationStyle: params.citationStyle,
                contextWindowTokens: selectedAccess(params.provider, params.providerGenerationConfig).capabilities.contextWindowTokens,
            });
    } catch (error) {
        // A provider error after tools changed the document must not discard
        // those changes (and an automatic retry would apply them twice).
        if (!blocksModified || isStreamAbortError(error) || params.providerGenerationConfig.signal?.aborted) throw error;
        params.warn(`[agent] el proveedor falló tras editar el documento: ${(error as Error)?.message ?? error}`);
        result = {
            text: '',
            toolCalls,
            turns: 0,
            exitReason: 'interrupted',
            unresolvedEditWarnings: [],
            nativeWebSearchCitations: [],
            interruption: (error as Error)?.message ?? String(error),
        };
    }
    info(`[agent] fin: ${result.exitReason}, ${result.turns} turno(s), herramientas: ${result.toolCalls.map(call => call.name).join(', ') || 'ninguna'}`);

    await sendAgentFinalResponse({
        result,
        blocks,
        blocksModified,
        hasDocument: params.hasDocument,
        readOnly: params.planOnly,
        provider: params.provider,
        sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
        snapshotMessage,
        sessionOutputs,
        furSummary,
        // An unfinished turn tells the next one what it already did, so «Continuar» neither repeats nor skips work.
        resumeSummary: result.exitReason !== 'completed' && !params.planOnly ? buildResumeSummary(executedCalls, EDIT_TOOL_NAMES) : undefined,
        // Images placed from a DOCX attachment or a code project travel as tokens until the document is returned.
        resolveImages: async next => resolveProjectImageTokens(await resolveDocImageTokens(next, attachmentIds), attachmentIds),
        send: params.send,
    });
}
