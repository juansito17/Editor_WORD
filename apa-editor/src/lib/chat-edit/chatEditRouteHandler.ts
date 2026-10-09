import { warn } from '@/lib/logger';
import type { WebSearchModelId } from '@/lib/referenceTools';
import { executeTool } from './toolExecutor';
import { attachElapsedTimeToCostInfo, isStreamAbortError, sse } from './routeHttpUtils';
import { chatJobStreamResponse, startChatJob, subscribeChatJob } from './chatJobs';
import { parseChatEditRequest } from './chatEditRequest';
import { buildChatEditRuntimeBootstrap } from './chatEditRuntimeBootstrap';
import { runChatAgent } from './agentRunner';
import { sendChatEditStreamError } from './streamErrorHandling';
import { preflightChatMedia } from '@/lib/media/preflight';
import { mediaHttpError } from '@/lib/media/store';

const MAX_HISTORY_TURNS = 20;
const HISTORY_TOKEN_BUDGET = 64_000;

/**
 * POST /api/chat-edit. Streams one chat turn as Server-Sent Events:
 * thinking, tool steps, answer deltas and the final { blocks, explanation }.
 */
export async function createChatEditResponse(req: Request) {
    const requestStartedAtMs = Date.now();
    const request = await parseChatEditRequest(req);
    const { body, message, chatImages } = request;

    try { await preflightChatMedia(body); }
    catch (error) { return mediaHttpError(error); }

    if (!message && !(Array.isArray(chatImages) && chatImages.length) && !body.attachments?.length) {
        return new Response(sse({ error: 'Message is required' }), {
            status: 400,
            headers: { 'Content-Type': 'text/event-stream' },
        });
    }

    // The turn runs as a job: it survives the client switching chats, starting another turn or
    // reloading the page. This response is just the first reader of the job's event stream.
    const job = startChatJob({
        id: typeof body.jobId === 'string' ? body.jobId : undefined,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
        context: body.jobContext,
        run: async ({ send: rawSend, signal, markFailed }) => {
            const send = (data: object) => {
                if ((data as { error?: unknown }).error) markFailed();
                return rawSend(attachElapsedTimeToCostInfo(data, requestStartedAtMs));
            };
            try {
                const runtime = await buildChatEditRuntimeBootstrap({
                    request,
                    signal,
                    blocks: request.blocks,
                    send,
                    maxHistoryTurns: MAX_HISTORY_TURNS,
                    historyTokenBudget: HISTORY_TOKEN_BUDGET,
                });
                runtime.providerGenerationConfig.signal = signal;

                await runChatAgent({
                    provider: request.provider,
                    providerGenerationConfig: runtime.providerGenerationConfig,
                    effectiveApiKey: runtime.effectiveApiKey,
                    bodyApiKey: request.bodyApiKey as string | undefined,
                    codexManagedWebSearchEnabled: request.codexManagedWebSearchEnabled,
                    webSearchBackend: request.webSearchBackend,
                    webSearchPrimaryModel: request.webSearchPrimaryModel as WebSearchModelId | undefined,
                    sessionId: request.sessionId,
                    message,
                    intentMessage: runtime.intentMessage,
                    blocks: request.blocks,
                    hasDocument: runtime.hasDocument,
                    selectionContext: request.selectionContext as { blockIndices: number[]; selectedText: string } | undefined,
                    pendingComments: request.pendingComments,
                    focalIndices: runtime.focalIndices,
                    planOnly: runtime.planOnly,
                    recentHistory: runtime.recentHistory,
                    memoryContext: runtime.memoryContext,
                    chatImages,
                    citationStyle: request.citationStyle,
                    documentFormat: request.documentFormat,
                    disableEnrichment: request.disableEnrichment,
                    docTitle: runtime.docTitle,
                    chain: runtime.chain,
                    claudeEffortLevel: body.claudeEffortLevel,
                    executeTool,
                    send,
                    warn,
                });
            } catch (err: any) {
                // Cancelled by the user: the job already recorded it.
                if (signal.aborted || isStreamAbortError(err)) return;
                markFailed();
                await sendChatEditStreamError({ error: err, send });
            }
        },
    });

    return chatJobStreamResponse(subscribeChatJob(job.id)!, job.id);
}
