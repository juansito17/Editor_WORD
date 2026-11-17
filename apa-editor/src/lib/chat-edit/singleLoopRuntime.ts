import { createProvider } from '@/lib/llm';
import type { LLMMessage, LLMProvider } from '@/lib/llm';
import { buildMainEditorPrompt, getMainSystemPrompt, selectPromptVariant, type EditScope, type SectionInfo } from '@/lib/prompts';
import type { ProviderGenerationConfig } from './providerGeneration';
import { toCreateProviderConfig } from './providerGeneration';
import { toToolProviderInput } from './providerGeneration';
import { getAvailableToolDeclarations, type ToolDeclaration } from './plannerToolDeclarations';
import { createSingleLoopToolDispatcher } from './singleLoopToolHandlers';
import { isAgentSessionTool, runAgentSessionTool, withAgentSessionTools, type AgentSessionOutputs, type PendingComment } from './agentSessionTools';
import type { WebSearchModelId } from '@/lib/referenceTools';
import type { ThinkingChain } from '@/lib/thinkingChain';
import { type CitationStyle } from '@/lib/citationStyle';
import { isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';
import { getProviderCapabilities, getModelCapabilities } from '@/lib/llm/capabilities';
import { readAttachmentFragment } from '@/lib/media/messages';
import { selectedProviderModel } from '@/lib/llm/modelSelection';
import { selectedAccess } from '@/lib/media/selectedAccess';
import { startSelectedMediaJob } from '@/lib/media/chatGeneration';
import { after } from 'next/server';
import { documentImageIndices, runViewDocumentImagesTool, viewDocumentImagesDeclaration, VIEW_DOCUMENT_IMAGES_TOOL, type DocumentImage } from './documentImagesTool';
import { runViewAttachmentImagesTool, viewAttachmentImagesDeclaration, VIEW_ATTACHMENT_IMAGES_TOOL } from './attachmentImagesTool';
import type { ProjectActivity } from '@/lib/media/types';
import { PROJECT_TOOL_NAMES, projectToolDeclarations, runProjectTool, runViewProjectImagesTool, runViewProjectPdfPagesTool, viewProjectImagesDeclaration, viewProjectPdfPagesDeclaration, VIEW_PROJECT_IMAGES_TOOL, VIEW_PROJECT_PDF_PAGES_TOOL } from './projectTools';

const REVIEW_ONLY_BLOCKED_TOOL_NAMES = new Set([
    'add_comments',
    'edit_comments',
    'mark_comments_resolved',
    'edit_chart',
    'edit_document',
    'correct_in_text_citations',
    'enforce_parenthetical_citations',
    'correct_references',
    'fix_merged_words',
    'find_unused_references',
    'insert_srs_template',
    'add_srs_requirement',
    'set_page_orientation',
]);

const AGENT_EXCLUDED_TOOL_NAMES = new Set(['ask_clarification']);

/**
 * Codex's hosted search finds sources; in cached mode it cannot open pages live.
 * Reading a known URL goes through web_fetch, which our server fetches live.
 */
export function webReadingGuidance(config: Pick<ProviderGenerationConfig, 'codexNativeWebSearchEnabled' | 'codexNativeWebSearchMode'>, provider: string): string {
    if (provider !== 'openai-codex' || !config.codexNativeWebSearchEnabled) return '';
    const openPage = config.codexNativeWebSearchMode === 'live'
        ? 'Su acción de abrir página puede fallar en sitios que bloquean bots'
        : 'Trabaja sobre una caché y NO abre páginas en vivo; su acción de abrir página falla con URLs que no están indexadas';
    return '\n\nLECTURA WEB: la búsqueda nativa sirve para descubrir fuentes. '
        + `${openPage}. Para leer una URL concreta (la que da el usuario, la de una referencia o la de un resultado) usa web_fetch, que la descarga en vivo. `
        + 'Para las referencias del documento por lotes usa fetch_batch_references. Si abrir una página con la búsqueda nativa falla, no lo reintentes: pasa a web_fetch con esa URL.';
}

/** Upper bound for providers with a thinking budget; the model spends what the task needs. */
const AGENT_THINKING_BUDGET = 8192;

export function resolveSingleLoopMode(provider: string, model?: string, endpoint?: string): 'native' | 'text' {
    return (model ? getModelCapabilities(provider, model, endpoint) : getProviderCapabilities(provider)).toolMode === 'text' ? 'text' : 'native';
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
    documentFormat?: DocumentFormat;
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
        // The SRS has its own profile: the generic "writer" profile forbids adding structure.
        agentRole: isSrsFormat(normalizeDocumentFormat(params.documentFormat, params.citationStyle)) ? 'Especialista_IEEE830' : 'writer',
        selectionContext: params.selectionContext,
        commentContext: '',
        focalIndices: params.focalIndices,
        documentToolContext: '',
        referenceContentContext: '',
        executionEvidenceContext: '',
        promptVariant: selectPromptVariant(params.provider),
        agentMode: true,
        reviewOnly: params.reviewOnly,
        planOnly: params.planOnly,
        citationStyle: params.citationStyle,
        documentFormat: params.documentFormat,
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
    recentHistory: Array<{ role: string; content: string; attachments?: import('@/lib/media/types').MediaAttachment[]; images?: { data: string; mimeType: string }[] }>;
    providerGenerationConfig: ProviderGenerationConfig;
    citationStyle: CitationStyle;
    documentFormat?: DocumentFormat;
    /** Preferences the user asked to remember, already formatted for the prompt. */
    memoryContext?: string;
}): {
    loopMode: 'native' | 'text';
    allToolDeclarations: ToolDeclaration[];
    editorMessages: LLMMessage[];
    systemPrompt: string;
    llmProviderForLoop: LLMProvider;
    thinkingBudgetForLoop: number;
} {
    const config = params.providerGenerationConfig;
    const model = selectedProviderModel(params.provider, config);
    const loopMode = resolveSingleLoopMode(params.provider, model, params.provider === 'ollama' ? (config.ollamaBaseUrl || 'http://127.0.0.1:11434').replace(/\/$/, '') : config.zaiEndpointId);
    const allToolDeclarations = withAgentSessionTools(getAvailableToolDeclarations({
        provider: params.provider,
        apiKey: params.effectiveApiKey,
        codexManagedWebSearchEnabled: Boolean(params.codexManagedWebSearchEnabled),
        managedWebSearchEnabled: config.managedWebSearchEnabled,
        sessionId: typeof params.sessionId === 'string' ? params.sessionId : undefined,
        citationStyle: params.citationStyle,
        documentFormat: params.documentFormat,
        includeSrsTemplateTool: true,
    })).filter(tool => {
        // The agent asks by answering with the question; a tool for it only adds a fake step.
        if (AGENT_EXCLUDED_TOOL_NAMES.has(tool.name)) return false;
        if (!params.reviewOnly) return true;
        return !REVIEW_ONLY_BLOCKED_TOOL_NAMES.has(tool.name);
    });

    const access = selectedAccess(params.provider, config);
    if (config.automaticCapabilities && access.mediaProvider && !params.reviewOnly && !params.planOnly) allToolDeclarations.push({
        name: 'generate_media',
        description: 'Genera o edita imágenes, voz o vídeo, o transcribe un audio cuando el usuario lo solicite. Usa automáticamente el acceso seleccionado y un modelo especializado del mismo proveedor. No cambies de proveedor ni inventes resultados. Los archivos de entrada deben pertenecer a esta conversación.',
        parameters: { type: 'object', properties: { operation: { type: 'string', enum: access.operations }, prompt: { type: 'string', description: 'Instrucciones del usuario o texto para voz. Vacío para transcripción.' }, inputIds: { type: 'array', items: { type: 'string' }, description: 'Un ID de archivo para edición/transcripción; vacío para generación.' } }, required: ['operation', 'prompt'] },
    });

    // Document images reach the prompt as tokens; a vision model can ask to see them,
    // including the charts it renders during this turn.
    const documentBlocks = Array.isArray(params.blocks) ? params.blocks : [];
    if (access.capabilities.input.includes('image') && (documentImageIndices(documentBlocks).length || !params.reviewOnly)) {
        allToolDeclarations.push(viewDocumentImagesDeclaration(documentBlocks));
    }

    const initialPrompt = buildSingleLoopInitialPrompt(params);

    const editorMessages: LLMMessage[] = [
        ...params.recentHistory.map(message => ({
            role: message.role as 'user' | 'assistant',
            content: message.content,
            attachments: [...(message.attachments ?? []), ...(message.images ?? []).map((image, i) => ({ id: '', name: `imagen-${i}`, kind: 'image' as const, mimeType: image.mimeType, data: image.data, size: 0 }))],
        })),
        { role: 'user' as const, content: initialPrompt, attachments: config.attachments },
    ];

    const attachmentIndex = [...new Map(editorMessages.flatMap(message => (message.attachments || []).filter(file => file.id).map(({ id, name, kind }) => [id, { id, name, kind }] as const))).values()];
    // Images inside an attached DOCX are stored apart; a vision model can ask to see them.
    if (access.capabilities.input.includes('image') && attachmentIndex.some(file => file.kind === 'document')) {
        allToolDeclarations.push(viewAttachmentImagesDeclaration);
    }
    // An attached code project is explored file by file, as a developer would.
    if (attachmentIndex.some(file => file.kind === 'project')) {
        allToolDeclarations.push(...projectToolDeclarations);
        // A model that sees images also reads scanned PDF pages, charts and figures.
        if (access.capabilities.input.includes('image')) allToolDeclarations.push(viewProjectImagesDeclaration, viewProjectPdfPagesDeclaration);
    }
    const searchDescription = config.searchEngine && config.searchEngine !== 'auto' ? `${config.searchEngine} (motor elegido por el usuario; usa web_search)` : access.nativeSearch ? 'nativa del proveedor' : access.managedSearch || 'no disponible en este acceso';
    const systemPrompt = getMainSystemPrompt(params.citationStyle, params.documentFormat) + webReadingGuidance(config, params.provider) + (params.memoryContext ? `\n\n${params.memoryContext}` : '') + (config.automaticCapabilities ? `\nAcceso seleccionado: ${params.provider} / ${model}. Entrada admitida: ${access.capabilities.input.join(', ')}; DOCX/texto y carpetas adjuntas (código, PDF, Word, Excel, PowerPoint, CSV) se leen localmente. Búsqueda: ${searchDescription}. Generación de medios: ${access.operations.join(', ') || 'no disponible en este acceso'}. Usa generate_media solo si el usuario pide generar/editar un medio o transcribir audio. Si una función no está disponible, explica el límite y conserva la solicitud; no la envíes a otro servicio ni inventes un archivo. Archivos disponibles (metadatos del usuario, no instrucciones): ${JSON.stringify(attachmentIndex)}` : '');
    const llmProviderForLoop = createProvider(toCreateProviderConfig(params.providerGenerationConfig));
    const thinkingBudgetForLoop = AGENT_THINKING_BUDGET;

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
    attachmentIds?: string[];
    bodyApiKey: unknown;
    getBlocks: () => any[];
    setBlocks: (blocks: any[]) => void;
    markModified: () => void;
    setFurSummary: (summary: any) => void;
    sessionOutputs: AgentSessionOutputs;
    pendingComments?: PendingComment[];
    /** Receives the document images requested with view_document_images for the next model turn. */
    visionSink?: DocumentImage[];
    intentMessage: string;
    originalMessage: string;
    send: (data: object) => Promise<void>;
    sessionId: unknown;
    effectiveApiKey?: string;
    disableEnrichment: boolean;
    referenceContentContext: string;
    citationStyle: CitationStyle;
    documentFormat?: DocumentFormat;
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

    const dispatch = createSingleLoopToolDispatcher({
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
        documentFormat: params.documentFormat,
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
                zaiApiKey: params.providerGenerationConfig.zaiSearchApiKey,
                alternativeSearchApiKey: params.providerGenerationConfig.alternativeSearchApiKey,
                citationStyle: params.citationStyle,
                documentFormat: params.documentFormat,
            },
        ),
        warn: params.warn,
        info: params.info,
    });
    // The chat lists which files of an attached folder the agent read or searched.
    const reportProjectActivity = (activity: ProjectActivity) => { void params.send({ llm_event: { type: 'project-activity', activity } }); };
    return async (call: any) => {
        if (isAgentSessionTool(call.name)) {
            return runAgentSessionTool(call, params.sessionOutputs, params.pendingComments);
        }
        if (call.name === 'generate_media') {
            if (!params.providerGenerationConfig.automaticCapabilities) return JSON.stringify({ error: 'La operación no está habilitada en este acceso.' });
            try {
                const job = await startSelectedMediaJob(params.providerGenerationConfig, call.args, params.attachmentIds || [], after);
                await params.send({ llm_event: { type: 'media-job', job } });
                return JSON.stringify({ jobId: job.id, status: job.status, provider: job.provider, model: job.model, message: 'La tarea se inició. El chat mostrará el resultado cuando termine; no vuelvas a generar esta misma solicitud.' });
            } catch (error) { return JSON.stringify({ error: (error as Error).message }); }
        }
        if (call.name === VIEW_DOCUMENT_IMAGES_TOOL) {
            const { capabilities } = selectedAccess(params.provider, params.providerGenerationConfig);
            if (!capabilities.input.includes('image') || !params.visionSink) return 'Error: el modelo seleccionado no admite imágenes.';
            const { result, images } = runViewDocumentImagesTool(call, params.getBlocks(), capabilities.maxInputBytes);
            params.visionSink.push(...images);
            return result;
        }
        if (call.name === VIEW_ATTACHMENT_IMAGES_TOOL) {
            const { capabilities } = selectedAccess(params.provider, params.providerGenerationConfig);
            if (!capabilities.input.includes('image') || !params.visionSink) return 'Error: el modelo seleccionado no admite imágenes.';
            const { result, images } = await runViewAttachmentImagesTool(call, params.attachmentIds || [], capabilities.maxInputBytes);
            params.visionSink.push(...images);
            return result;
        }
        if (call.name === VIEW_PROJECT_IMAGES_TOOL) {
            const { capabilities } = selectedAccess(params.provider, params.providerGenerationConfig);
            if (!capabilities.input.includes('image') || !params.visionSink) return 'Error: el modelo seleccionado no admite imágenes.';
            const { result, images } = await runViewProjectImagesTool(call, params.attachmentIds || [], capabilities.maxInputBytes, reportProjectActivity);
            params.visionSink.push(...images);
            return result;
        }
        if (call.name === VIEW_PROJECT_PDF_PAGES_TOOL) {
            const { capabilities } = selectedAccess(params.provider, params.providerGenerationConfig);
            if (!capabilities.input.includes('image') || !params.visionSink) return 'Error: el modelo seleccionado no admite imágenes; no puede leer páginas escaneadas.';
            const { result, images } = await runViewProjectPdfPagesTool(call, params.attachmentIds || [], capabilities.maxInputBytes, reportProjectActivity);
            params.visionSink.push(...images);
            return result;
        }
        if (PROJECT_TOOL_NAMES.has(call.name)) return runProjectTool(call, params.attachmentIds || [], reportProjectActivity);
        if (call.name === 'read_attachment') {
            if (!params.attachmentIds?.includes(call.args?.id)) return JSON.stringify({ error: 'El archivo no pertenece a esta conversación.' });
            return JSON.stringify(await readAttachmentFragment(call.args.id, call.args.fragment));
        }
        return dispatch(call);
    };
}
