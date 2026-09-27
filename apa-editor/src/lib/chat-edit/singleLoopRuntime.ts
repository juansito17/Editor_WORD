import { createProvider } from '@/lib/llm';
import type { LLMMessage, LLMProvider } from '@/lib/llm';
import { findSkill } from '@/lib/skills';
import { buildMainEditorPrompt, selectPromptVariant, type EditScope, type SectionInfo } from '@/lib/prompts';
import type { ProviderGenerationConfig } from './providerGeneration';
import { toCreateProviderConfig } from './providerGeneration';
import { toToolProviderInput } from './providerGeneration';
import { getAvailableToolDeclarations, type ToolDeclaration } from './plannerToolDeclarations';
import { createSingleLoopToolDispatcher } from './singleLoopToolHandlers';
import type { WebSearchModelId } from '@/lib/referenceTools';
import type { ThinkingChain } from '@/lib/thinkingChain';
import { getCitationStyleProfile, type CitationStyle } from '@/lib/citationStyle';
import { getProviderCapabilities } from '@/lib/llm/capabilities';

export const SINGLE_LOOP_NATIVE_PROVIDERS = new Set(['gemini-api', 'gemini-cli', 'github-copilot', 'deepseek', 'openai-codex']);
export const SINGLE_LOOP_TEXT_PROVIDERS = new Set(['ollama', 'zai', 'claude-code']);
export const SINGLE_LOOP_ALL_PROVIDERS = new Set([
    ...SINGLE_LOOP_NATIVE_PROVIDERS,
    ...SINGLE_LOOP_TEXT_PROVIDERS,
]);

const REVIEW_ONLY_BLOCKED_TOOL_NAMES = new Set([
    'add_comments',
    'edit_comments',
    'resolve_comments',
    'edit_chart',
    'edit_document',
    'correct_in_text_citations',
    'enforce_parenthetical_citations',
    'correct_references',
    'fix_merged_words',
    'find_unused_references',
]);

const THINKING_BUDGET_MAP: Record<string, number> = {
    trivial: 0,
    simple: 4096,
    moderate: 8192,
    complex: 16384,
};

export function shouldUseSingleLoop(provider: string): boolean {
    return process.env.SINGLE_LOOP_ENABLED !== 'false' && SINGLE_LOOP_ALL_PROVIDERS.has(provider);
}

export function resolveSingleLoopMode(provider: string): 'native' | 'text' {
    return getProviderCapabilities(provider).toolMode === 'text' ? 'text' : 'native';
}

export function buildSingleLoopInitialPrompt(params: {
    provider: string;
    intentMessage: string;
    hasDocument: boolean;
    documentCreationRequested: boolean;
    sectionInfo?: SectionInfo | null;
    editScope: EditScope;
    blocks: any[] | null | undefined;
    selectionContext?: { blockIndices: number[]; selectedText: string };
    focalIndices: Set<number>;
    reviewOnly: boolean;
    planOnly: boolean;
    citationStyle: CitationStyle;
}): string {
    return buildMainEditorPrompt({
        webContext: '',
        verifyContext: '',
        doiContext: '',
        skillContext: '',
        longFormContext: '',
        longFormDraftContext: '',
        intentMessage: params.intentMessage,
        effectiveMessage: params.intentMessage,
        hasDocument: params.hasDocument,
        documentCreationRequested: params.documentCreationRequested,
        sectionInfo: params.sectionInfo ?? null,
        editScope: params.editScope,
        blocksJson: params.sectionInfo ? JSON.stringify(params.sectionInfo.section) : null,
        blocks: params.blocks ?? undefined,
        agentRole: 'writer',
        selectionContext: params.selectionContext,
        commentContext: '',
        focalIndices: params.focalIndices,
        documentToolContext: '',
        referenceContentContext: '',
        executionEvidenceContext: '',
        promptVariant: selectPromptVariant(params.provider),
        singleLoopMode: true,
        reviewOnly: params.reviewOnly,
        planOnly: params.planOnly,
        citationStyle: params.citationStyle,
    });
}

export function buildSingleLoopRuntime(params: {
    provider: string;
    effectiveApiKey?: string;
    codexManagedWebSearchEnabled: unknown;
    sessionId: unknown;
    intentMessage: string;
    hasDocument: boolean;
    documentCreationRequested: boolean;
    sectionInfo?: SectionInfo | null;
    editScope: EditScope;
    blocks: any[] | null | undefined;
    selectionContext?: { blockIndices: number[]; selectedText: string };
    focalIndices: Set<number>;
    reviewOnly: boolean;
    planOnly: boolean;
    recentHistory: Array<{ role: string; content: string }>;
    complexity: string;
    providerGenerationConfig: ProviderGenerationConfig;
    citationStyle: CitationStyle;
}): {
    loopMode: 'native' | 'text';
    allToolDeclarations: ToolDeclaration[];
    editorMessages: LLMMessage[];
    systemPrompt: string;
    llmProviderForLoop: LLMProvider;
    thinkingBudgetForLoop: number;
} {
    const loopMode: 'native' | 'text' = resolveSingleLoopMode(params.provider);
    const allToolDeclarations = getAvailableToolDeclarations({
        provider: params.provider,
        apiKey: params.effectiveApiKey,
        codexManagedWebSearchEnabled: Boolean(params.codexManagedWebSearchEnabled),
        sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
        citationStyle: params.citationStyle,
    }).filter(tool => {
        if (!params.reviewOnly) return true;
        return !REVIEW_ONLY_BLOCKED_TOOL_NAMES.has(tool.name);
    });

    const initialPrompt = buildSingleLoopInitialPrompt(params);

    const editorMessages: LLMMessage[] = [
        ...params.recentHistory.map(message => ({
            role: message.role as 'user' | 'assistant',
            content: message.content,
        })),
        { role: 'user' as const, content: initialPrompt },
    ];

    const styleProfile = getCitationStyleProfile(params.citationStyle);
    const systemPrompt = params.citationStyle === 'ieee'
        ? `Eres un editor asistente experto en ${styleProfile.promptLabel}. Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, busquedas o capacidades del sistema. ${styleProfile.promptRules}`
        : (findSkill('main_editor')?.body
            ?? 'Eres un editor asistente experto en APA 7. Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, busquedas o capacidades del sistema.');
    const llmProviderForLoop = createProvider(toCreateProviderConfig(params.providerGenerationConfig));
    const thinkingBudgetForLoop = THINKING_BUDGET_MAP[params.complexity] ?? 4096;

    return {
        loopMode,
        allToolDeclarations,
        editorMessages,
        systemPrompt,
        llmProviderForLoop,
        thinkingBudgetForLoop,
    };
}

export function buildSingleLoopToolDispatcher(params: {
    provider: string;
    providerGenerationConfig: ProviderGenerationConfig;
    bodyApiKey: unknown;
    getBlocks: () => any[];
    setBlocks: (blocks: any[]) => void;
    markModified: () => void;
    setFurSummary: (summary: any) => void;
    intentMessage: string;
    originalMessage: string;
    send: (data: object) => Promise<void>;
    sessionId: unknown;
    effectiveApiKey?: string;
    disableEnrichment: boolean;
    referenceContentContext: string;
    citationStyle: CitationStyle;
    webSearchPrimaryModel?: WebSearchModelId;
    executeTool: (
        call: any,
        currentBlocks: any[],
        apiKey: string | undefined,
        model: WebSearchModelId | undefined,
        send: (data: object) => Promise<void>,
        intentMessage: string,
        docTitle: string | undefined,
        chain: ThinkingChain,
        disableEnrichment: boolean,
        options: any,
    ) => Promise<any>;
    docTitle?: string;
    chain: ThinkingChain;
    codexManagedWebSearchEnabled: unknown;
    webSearchBackend: unknown;
    warn: (...args: any[]) => void;
    info: (...args: any[]) => void;
}) {
    const providerInput = toToolProviderInput(params.providerGenerationConfig, {
        deepseekApiKey: params.provider === 'deepseek' ? (params.bodyApiKey as string | undefined) : undefined,
    });

    return createSingleLoopToolDispatcher({
        getBlocks: params.getBlocks,
        setBlocks: params.setBlocks,
        markModified: params.markModified,
        setFurSummary: params.setFurSummary,
        providerInput,
        intentMessage: params.intentMessage,
        originalMessage: params.originalMessage,
        send: params.send,
        sessionId: params.sessionId,
        effectiveApiKey: params.effectiveApiKey,
        disableEnrichment: params.disableEnrichment,
        referenceContentContext: params.referenceContentContext,
        citationStyle: params.citationStyle,
        webSearchPrimaryModel: params.webSearchPrimaryModel,
        delegate: (call, currentBlocks, model) => params.executeTool(
            call,
            currentBlocks,
            params.effectiveApiKey,
            model,
            params.send,
            params.intentMessage,
            params.docTitle,
            params.chain,
            params.disableEnrichment,
            {
                provider: params.provider,
                codexManagedWebSearchEnabled: Boolean(params.codexManagedWebSearchEnabled),
                sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
                webSearchBackend: (params.webSearchBackend as string) || 'auto',
                zaiApiKey: typeof params.bodyApiKey === 'string' ? params.bodyApiKey : undefined,
                citationStyle: params.citationStyle,
            },
        ),
        warn: params.warn,
        info: params.info,
    });
}
