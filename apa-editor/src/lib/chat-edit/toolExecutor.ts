import { warn } from '@/lib/logger';
import type { WebSearchModelId } from '@/lib/referenceTools';
import type { WebSearchBackend } from '@/lib/searchService';
import type { CitationStyle } from '@/lib/citationStyle';
import type { DocumentFormat } from '@/lib/documentFormat';
import type { ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';
import type { ProviderGenerationConfig } from '@/lib/chat-edit/providerGeneration';
import { toCreateProviderConfig } from '@/lib/chat-edit/providerGeneration';
import { runGetDocumentStatsTool, runGrepSearchTool, runReadBlocksTool, runSearchDocumentTool } from '@/lib/chat-edit/localDocumentTools';
import { runAddCommentsTool, runAskClarificationTool, runEditChartTool, runEditCommentsTool, runEditDocumentConfirmationTool, runFixMergedWordsTool, runListDocumentVersionsTool, runPlanLongFormWritingTool, runReadVersionBlocksTool, runSkillTool } from '@/lib/chat-edit/workflowTools';
import { runWebFetchTool } from '@/lib/chat-edit/webFetchTool';
import { runLinkConnectivityTool, runReferenceContentTool, runResolveDoiTool } from '@/lib/chat-edit/referenceTools';
import { runWebSearchTool } from '@/lib/chat-edit/webSearchTool';
import { sanitizeBlockSrcsForAI } from '@/lib/chat-edit/blockImageTokens';
import { READ_TOOL_RESULT_TOOL, runReadToolResultTool } from '@/lib/chat-edit/toolResultGuards';
import { detectClaimMismatch, extractRefUrls } from '@/lib/chat-edit/referenceUrlUtils';
import { addStep, type ThinkingChain } from '@/lib/thinkingChain';
/** Ejecuta una herramienta y devuelve su resultado como string listo para inyectar en el prompt. */
export async function executeTool(
    call: ToolCall,
    blocks: any[],
    apiKey: string | undefined,
    webSearchPrimaryModel: WebSearchModelId | undefined,
    send: (data: object) => Promise<void>,
    userMessage: string = '',
    docTitle: string = '',
    chain?: ThinkingChain,
    disableEnrichment: boolean = false,
    runtimeOptions?: { provider?: string; codexManagedWebSearchEnabled?: boolean; sessionId?: string; webSearchBackend?: WebSearchBackend; zaiApiKey?: string; alternativeSearchApiKey?: string; aiProviderIsZai?: boolean; citationStyle?: CitationStyle; documentFormat?: DocumentFormat; providerGenerationConfig?: ProviderGenerationConfig },
): Promise<string> {
    if (call.name === 'grep_search') {
        return runGrepSearchTool(call, blocks);
    }

    if (call.name === 'web_search') {
        return runWebSearchTool({
            call,
            blocks,
            apiKey,
            webSearchPrimaryModel,
            send,
            userMessage,
            docTitle,
            chain,
            disableEnrichment,
            runtimeOptions,
            addStep,
        });
    }

    if (call.name === 'check_link_connectivity' || call.name === 'audit_all_links') {
        return runLinkConnectivityTool(call, blocks, { chain, addStep, send, extractRefUrls, detectClaimMismatch, citationStyle: runtimeOptions?.citationStyle });
    }

    if (call.name === 'verify_reference_content_APA7' || call.name === 'fetch_batch_references') {
        return runReferenceContentTool(call, blocks, { chain, addStep, send, extractRefUrls, detectClaimMismatch, citationStyle: runtimeOptions?.citationStyle });
    }

    if (call.name === 'resolve_doi') {
        return runResolveDoiTool(call, disableEnrichment, { chain, addStep, send, citationStyle: runtimeOptions?.citationStyle });
    }

    if (call.name === 'plan_long_form_writing') {
        return runPlanLongFormWritingTool(call, send, runtimeOptions?.documentFormat);
    }

    if (call.name === 'list_document_versions') {
        return runListDocumentVersionsTool(runtimeOptions?.sessionId);
    }

    if (call.name === 'read_version_blocks') {
        return runReadVersionBlocksTool(call, runtimeOptions?.sessionId, sanitizeBlockSrcsForAI);
    }

    if (call.name.startsWith('skill_')) {
        return runSkillTool(call, send);
    }

    if (call.name === 'search_document') {
        return runSearchDocumentTool(call, blocks, sanitizeBlockSrcsForAI);
    }

    if (call.name === READ_TOOL_RESULT_TOOL) {
        return runReadToolResultTool(call);
    }

    if (call.name === 'read_blocks') {
        return runReadBlocksTool(call, blocks, sanitizeBlockSrcsForAI, runtimeOptions?.documentFormat);
    }

    if (call.name === 'web_fetch') {
        return runWebFetchTool(call, send, runtimeOptions?.citationStyle);
    }

    if (call.name === 'ask_clarification') {
        return runAskClarificationTool(call);
    }

    if (call.name === 'get_document_stats') {
        return runGetDocumentStatsTool(blocks, runtimeOptions?.documentFormat);
    }

    if (call.name === 'add_comments') {
        return runAddCommentsTool(call);
    }

    if (call.name === 'edit_comments') {
        return runEditCommentsTool(call);
    }

    if (call.name === 'edit_chart') {
        return runEditChartTool(call, blocks);
    }

    if (call.name === 'edit_document') {
        return runEditDocumentConfirmationTool(call);
    }

    if (call.name === 'fix_merged_words') {
        return runFixMergedWordsTool(
            call,
            blocks,
            runtimeOptions?.providerGenerationConfig
                ? toCreateProviderConfig(runtimeOptions.providerGenerationConfig)
                : undefined,
        );
    }

    warn(`executeTool: herramienta desconocida "${call.name}"`);
    return `Error: herramienta desconocida "${call.name}".`;
}
