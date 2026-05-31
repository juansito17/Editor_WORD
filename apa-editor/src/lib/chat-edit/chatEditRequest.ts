import { warn } from '@/lib/logger';
import { normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';
import { resolveCodexToken, resolveGithubToken } from './requestContextUtils';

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
}> {
    const body = await req.json();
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
    } = body;
    const citationStyle = normalizeCitationStyle(rawCitationStyle);

    const codexToken = resolveCodexToken(bodyCodexToken);
    const githubToken = resolveGithubToken(requestGithubToken);
    if (!githubToken) {
        warn('[setup] No se encontro githubToken en el request ni en variables de entorno (COPILOT_GITHUB_TOKEN, GH_TOKEN, GITHUB_TOKEN, GITHUB_PAT). fix_merged_words usara el cache de Copilot si existe.');
    }

    return {
        body,
        blocks: body.blocks,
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
    };
}
