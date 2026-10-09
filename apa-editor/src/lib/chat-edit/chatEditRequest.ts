import { type CitationStyle } from '@/lib/citationStyle';
import { resolveFormatSelection, type DocumentFormat } from '@/lib/documentFormat';
import { resolveCodexToken, resolveGithubToken } from './requestContextUtils';
import { automaticAccessConfig } from '@/lib/media/selectedAccess';
import { ensureBlockIds } from '@/lib/blockIds';
import { normalizePendingComments, type PendingComment } from './agentSessionTools';

export async function parseChatEditRequest(req: Request): Promise<{
    body: any;
    blocks: any;
    message: any;
    history: any;
    provider: any;
    bodyApiKey: any;
    githubToken: string | undefined;
    copilotModel: any;
    copilotReasoningEffort: any;
    rawFallbackModels: any;
    webSearchPrimaryModel: any;
    cliFallbackToApiEnabled: any;
    streaming: any;
    chatImages: any;
    claudeCodePath: any;
    claudeCodeModel: any;
    selectionContext: any;
    userMemory: any;
    solvingComment: any;
    relatedComments: any;
    compressedComments: any;
    pendingComments: PendingComment[];
    disableEnrichment: any;
    sessionId: any;
    claudeCodeSessionId: any;
    codexSessionId: any;
    zaiModels: any;
    webSearchApiKey: any;
    webSearchBackend: any;
    codexToken: string | undefined;
    codexModel: any;
    codexReasoningEffort: any;
    codexTextVerbosity: any;
    codexManagedWebSearchEnabled: any;
    codexNativeWebSearchEnabled: any;
    codexNativeWebSearchMode: any;
    codexNativeWebSearchAllowedDomains: any;
    codexNativeWebSearchContextSize: any;
    ollamaBaseUrl: any;
    ollamaModelId: any;
    deepseekModel: any;
    chatMode: any;
    approvedPlan: any;
    citationStyle: CitationStyle;
    documentFormat: DocumentFormat;
}> {
    const body = automaticAccessConfig(await req.json());
    const {
        message,
        history,
        provider,
        apiKey: bodyApiKey,
        githubToken: requestGithubToken,
        copilotModel,
        copilotReasoningEffort,
        fallbackModels: rawFallbackModels,
        webSearchPrimaryModel,
        cliFallbackToApiEnabled = false,
        streaming = true,
        chatImage: chatImages,
        claudeCodePath,
        claudeCodeModel,
        selectionContext,
        userMemory,
        solvingComment,
        relatedComments,
        compressedComments,
        disableEnrichment = false,
        sessionId,
        claudeCodeSessionId,
        codexSessionId,
        zaiModels,
        webSearchApiKey,
        webSearchBackend,
        codexToken: bodyCodexToken,
        codexModel,
        codexReasoningEffort,
        codexTextVerbosity,
        codexManagedWebSearchEnabled = true,
        codexNativeWebSearchEnabled = false,
        codexNativeWebSearchMode = 'cached',
        codexNativeWebSearchAllowedDomains,
        codexNativeWebSearchContextSize,
        ollamaBaseUrl,
        ollamaModelId,
        deepseekModel,
        chatMode,
        approvedPlan,
        citationStyle: rawCitationStyle,
        documentFormat: rawDocumentFormat,
    } = body;
    // The format owns structure; the citation style is the one it declares.
    const { documentFormat, citationStyle } = resolveFormatSelection({
        documentFormat: rawDocumentFormat,
        citationStyle: rawCitationStyle,
    });

    const codexToken = resolveCodexToken(bodyCodexToken);
    const githubToken = resolveGithubToken(requestGithubToken);

    return {
        body,
        // Every block gets a stable id before any model sees the document; ids then survive edits.
        blocks: Array.isArray(body.blocks) ? ensureBlockIds(body.blocks) : body.blocks,
        message,
        history,
        provider,
        bodyApiKey,
        githubToken,
        copilotModel,
        copilotReasoningEffort,
        rawFallbackModels,
        webSearchPrimaryModel,
        cliFallbackToApiEnabled,
        streaming,
        chatImages,
        claudeCodePath,
        claudeCodeModel,
        selectionContext,
        userMemory,
        solvingComment,
        relatedComments,
        compressedComments,
        pendingComments: normalizePendingComments(body.comments),
        disableEnrichment,
        sessionId,
        claudeCodeSessionId,
        codexSessionId,
        zaiModels,
        webSearchApiKey,
        webSearchBackend,
        codexToken,
        codexModel,
        codexReasoningEffort,
        codexTextVerbosity,
        codexManagedWebSearchEnabled,
        codexNativeWebSearchEnabled,
        codexNativeWebSearchMode,
        codexNativeWebSearchAllowedDomains,
        codexNativeWebSearchContextSize,
        ollamaBaseUrl,
        ollamaModelId,
        deepseekModel,
        chatMode,
        approvedPlan,
        citationStyle,
        documentFormat,
    };
}
