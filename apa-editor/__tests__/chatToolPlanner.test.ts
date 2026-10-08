import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createMessageMock = vi.fn();
const clientOptionsMock: any[] = [];
const createCopilotChatCompletionMock = vi.fn();
const extractCopilotToolCallsMock = vi.fn();
const createProviderMock = vi.fn();
let actualCreateProvider: typeof import('@/lib/llm')['createProvider'];

vi.mock('@/lib/gemini-cli', () => ({
    GeminiCliClient: class {
        constructor(options?: any) {
            clientOptionsMock.push(options ?? {});
        }

        createMessage = createMessageMock;
    },
}));

vi.mock('@/lib/referenceTools', () => ({
    webSearch: vi.fn(),
    publicReferenceSearch: vi.fn(),
    fetchUrlText: vi.fn(),
    verifyUrls: vi.fn(),
    resolveDoi: vi.fn(),
    buildApaFromCrossRef: vi.fn(),
    searchCrossRefByBibliographicQuery: vi.fn(),
    isGeminiSearchCooldownActive: vi.fn(() => false),
    isGeminiQuotaExceededError: vi.fn((error: unknown) => {
        const status = (error as any)?.status;
        const message = String((error as any)?.message ?? '').toLowerCase();
        return status === 429 && /quota|billing|plan/.test(message);
    }),
}));


vi.mock('@/lib/citationAiTools', () => ({
    runCitationAuditWithAi: vi.fn(),
    runCitationCorrectionWithAi: vi.fn(),
}));

vi.mock('@/lib/referenceAiTools', () => ({
    runReferenceCorrectionWithAi: vi.fn(),
}));

vi.mock('@/lib/githubCopilot', () => ({
    createCopilotChatCompletion: createCopilotChatCompletionMock,
    extractCopilotToolCalls: extractCopilotToolCallsMock,
    streamCopilotTextCompletion: vi.fn(),
}));

vi.mock('@/lib/llm', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/llm')>();
    actualCreateProvider = actual.createProvider;
    return {
        ...actual,
        createProvider: createProviderMock,
    };
});

describe('chat tool planner', () => {
    beforeEach(() => {
        vi.resetModules();
        createMessageMock.mockReset();
        createCopilotChatCompletionMock.mockReset();
        extractCopilotToolCallsMock.mockReset();
        createProviderMock.mockReset();
        createProviderMock.mockImplementation((...args: Parameters<typeof actualCreateProvider>) => actualCreateProvider(...args));
        clientOptionsMock.length = 0;
        vi.stubEnv('VERBOSE', 'true');
        vi.stubEnv('GEMINI_API_KEY', '');
        vi.stubEnv('GEMINI_API_KEYS', '');
        vi.stubEnv('GOOGLE_API_KEY', '');
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it('should sanitize Gemini REST messages and keep image-only trailing user turns', async () => {
        const { buildGeminiContents, buildGeminiThinkingConfig } = await import('../src/lib/llm/providers/gemini-rest');

        const contents = buildGeminiContents(
            [
                { role: 'assistant', content: '  resumen previo  ' },
                { role: 'assistant', content: '   ' },
                { role: 'user', content: 'Consulta principal' },
                { role: 'user', content: 'Complemento' },
                { role: 'assistant', content: 'Respuesta parcial' },
            ],
            [{ data: 'abc123', mimeType: 'image/png' }],
        );

        expect(contents).toEqual([
            {
                role: 'user',
                parts: [{ text: 'resumen previo' }],
            },
            {
                role: 'user',
                parts: [{ text: 'Consulta principal\n\nComplemento' }],
            },
            {
                role: 'model',
                parts: [{ text: 'Respuesta parcial' }],
            },
            {
                role: 'user',
                parts: [{ inlineData: { data: 'abc123', mimeType: 'image/png' } }],
            },
        ]);

        expect(buildGeminiThinkingConfig('gemini-3.5-flash', 2048)).toEqual({ thinkingLevel: 'LOW', includeThoughts: true });
        expect(buildGeminiThinkingConfig('gemini-3.5-flash', 8192)).toEqual({ thinkingLevel: 'MEDIUM', includeThoughts: true });
        expect(buildGeminiThinkingConfig('gemini-2.5-flash', 2048)).toEqual({
            thinkingBudget: 2048,
            includeThoughts: true,
        });
    });

    it('should collect fallback Gemini API keys from env-compatible names', async () => {
        const { collectGeminiApiKeys, parseGeminiAuth } = await import('../src/lib/geminiAuth');

        const keys = collectGeminiApiKeys(undefined, {
            GEMINI_API_KEYS: 'key-a,key-b',
            GEMINI_API_KEY: 'key-c',
            GEMINI_API_KEY_1: 'key-d',
            GOOGLE_API_KEY: 'key-e',
        } as unknown as NodeJS.ProcessEnv);

        expect(keys).toEqual(['key-a', 'key-b', 'key-c', 'key-d', 'key-e']);
        expect(parseGeminiAuth('{"token":"oauth-token"}')).toEqual({
            headers: {
                Authorization: 'Bearer oauth-token',
                'Content-Type': 'application/json',
            },
        });
    });

    it('should pass current Gemini models to Gemini CLI fallback', async () => {
        const { buildGeminiCliOptions } = await import('../src/lib/llm/providers/gemini-cli');

        const cliOptions = buildGeminiCliOptions([
            'gemini-3.7-flash',
            'gemini-2.5-flash-lite',
        ] as any);

        expect(cliOptions).toEqual({
            apiModelId: 'gemini-3.7-flash',
            fallbackModelIds: ['gemini-2.5-flash-lite'],
        });
    });

    it('should use current Gemini REST fallback defaults', async () => {
        const { DEFAULT_GEMINI_REST_FALLBACK_MODELS } = await import('../src/lib/llm/types');

        expect(DEFAULT_GEMINI_REST_FALLBACK_MODELS.includes('gemini-3.7-flash')).toBe(true);
        expect(DEFAULT_GEMINI_REST_FALLBACK_MODELS.includes('gemini-3.5-pro' as any)).toBe(false);
    });

    it('should build complementary search queries from document context when adding references', async () => {
        const { buildSearchQueries } = await import('@/lib/searchService');

        const queries = buildSearchQueries('agrega referencias reales', [
            { type: 'Title', text: 'Comercio electrónico en Colombia' },
            { type: 'Paragraph', text: 'Análisis del crecimiento del comercio digital y adopción de pagos electrónicos.' },
        ]);

        expect(queries).toEqual([
            'agrega referencias reales',
            'referencias bibliográficas académicas Comercio electrónico en Colombia Análisis del crecimiento del comercio digital y adopción de pagos electrónicos.',
            'fuentes académicas Comercio electrónico en Colombia',
        ]);
    });

    it('should treat a local edit_document round as terminal after applying ops', async () => {
        const { isTerminalLocalEditRound: isTerminalLocalEditRoundForTest } = await import('@/lib/chat-edit/plannerRuntimeUtils');

        expect(isTerminalLocalEditRoundForTest(
            [{ name: 'edit_document', args: { ops: [{ op: 'patch_text_all', search: 'A', replace: 'B', type: 'Reference' }] } }],
            [{ op: 'patch_text_all', search: 'A', replace: 'B', type: 'Reference' }],
        )).toBe(true);
        expect(isTerminalLocalEditRoundForTest(
            [{ name: 'edit_document', args: {} }, { name: 'read_blocks', args: { from: 0, to: 3 } }],
            [{ op: 'patch_text_all', search: 'A', replace: 'B', type: 'Reference' }],
        )).toBe(false);
    });

    it('should summarize cumulative local patch ops without claiming external research', async () => {
        const { buildCumulativePlannerOpsExplanation: buildCumulativePlannerOpsExplanationForTest } = await import('@/lib/chat-edit/plannerRuntimeUtils');

        expect(buildCumulativePlannerOpsExplanationForTest([
            { op: 'patch_text_all', search: 'Recuperado de ', replace: '', type: 'Reference' },
        ])).toBe('Aplique 1 operacion local en bloques Reference. Los cambios ya quedaron integrados en el documento.');
    });

    it('should normalize Codex function_call item ids while preserving call ids for outputs', async () => {
        const { buildCodexFunctionCallItemIdForTest } = await import('@/lib/chat-edit/toolExecutionTracker');

        expect(buildCodexFunctionCallItemIdForTest('call_fpvuZlfSdTFvP2gYNWSj3QkJ')).toBe('fc_call_fpvuZlfSdTFvP2gYNWSj3QkJ');
        expect(buildCodexFunctionCallItemIdForTest('fc_existing')).toBe('fc_existing');
        expect(buildCodexFunctionCallItemIdForTest('call:bad/slash')).toBe('fc_call_bad_slash');
    });

    it('should keep whole-document style conversion out of references-only scope', async () => {
        const { classifyEditScopeLLM } = await import('../src/lib/chat-edit/taskIntentUtils');
        const callModel = vi.fn().mockResolvedValue('full');

        await expect(classifyEditScopeLLM('pasalo a IEEE', 235, callModel)).resolves.toBe('full');
        expect(callModel).toHaveBeenCalledOnce();
        expect(callModel.mock.calls[0][1]).toContain('pasalo a IEEE');
    });

    it('should not expose internal tool banners in user-facing correction summaries', async () => {
        const { stripInternalToolOutput } = await import('../src/lib/chat-edit/agentResponse');
        const toolOutput = [
            '━━━ HERRAMIENTA: correct_references ━━━',
            'Resultado: 12 referencias ajustadas.',
            'Explicacion: Se normalizo la bibliografia a IEEE.',
            '━━━━━━━━━━━━━━━━━━━━━━━━━━━━',
        ].join('\n');

        expect(stripInternalToolOutput(`Se aplicaron cambios:\n\n${toolOutput}`)).not.toContain('HERRAMIENTA');
    });

    it('should flag suspicious reference URL domain swaps when the original active URL is replaced', async () => {
        const { analyzeReferenceUrlDomainChanges, shouldBlockPersistentSuspiciousReferenceUrlChangesForTest } = await import('@/lib/chat-edit/referenceUrlUtils');

        const result = analyzeReferenceUrlDomainChanges({
            originalBlocks: [
                { type: 'Reference', text: 'Fenalco. https://www.fenalcoantioquia.com/blogs/post/el-67-9-de-la-empresas-de-uraba-pertenecen-al-cluster-comercio' },
            ],
            finalBlocks: [
                { type: 'Reference', text: 'Fenalco. https://momentoemprendedor.com/2025/04/23/uraba-se-consolida-como-zona-comercial-clave-segun-fenalco-antioquia/' },
            ],
            verifyContext: '✅ https://www.fenalcoantioquia.com/blogs/post/el-67-9-de-la-empresas-de-uraba-pertenecen-al-cluster-comercio → HTTP 200 (activa)',
            evidenceText: '',
        });

        expect(result.suspicious).toBe(true);
        expect(shouldBlockPersistentSuspiciousReferenceUrlChangesForTest(result.suspicious, 1)).toBe(false);
        expect(shouldBlockPersistentSuspiciousReferenceUrlChangesForTest(result.suspicious, 2)).toBe(true);
    });

    it('should merge and deduplicate sources across multiple web searches', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.webSearch)
            .mockResolvedValueOnce({
                text: 'Resultados de la primera búsqueda.',
                sources: [
                    { title: 'Fuente A', uri: 'https://example.com/a' },
                    { title: 'Fuente B', uri: 'https://example.com/b' },
                ],
            })
            .mockResolvedValueOnce({
                text: 'Resultados de la segunda búsqueda.',
                sources: [
                    { title: 'Fuente B repetida', uri: 'https://example.com/b' },
                    { title: 'Fuente C', uri: 'https://example.com/c' },
                ],
            });

        const { performWebSearch } = await import('@/lib/searchService');
        const result = await performWebSearch([
            'consulta uno',
            'consulta dos',
        ], 'test-key');

        expect(referenceTools.webSearch).toHaveBeenCalledTimes(2);
        expect(result.mode).toBe('google');
        expect(result.result.text).toContain('CONSULTA: consulta uno');
        expect(result.result.text).toContain('CONSULTA: consulta dos');
        expect(result.result.sources).toEqual([
            { title: 'Fuente A', uri: 'https://example.com/a' },
            { title: 'Fuente B', uri: 'https://example.com/b' },
            { title: 'Fuente C', uri: 'https://example.com/c' },
        ]);
    });

    it('should pass the preferred web search model to the Google search provider', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.webSearch).mockResolvedValue({
            text: 'Resultados principales.',
            sources: [],
        });

        const { performWebSearch } = await import('@/lib/searchService');
        await performWebSearch('consulta puntual', 'test-key', 'gemini-2.5-flash-lite');

        expect(referenceTools.webSearch).toHaveBeenCalledWith('consulta puntual', 'test-key', 'gemini-2.5-flash-lite');
    });

    it('should enrich search results with fetched source excerpts when available', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.webSearch).mockResolvedValue({
            text: 'Resultados principales.',
            sources: [
                { title: 'Fuente A', uri: 'https://example.com/a' },
                { title: 'Fuente B', uri: 'https://example.com/b' },
            ],
        });
        vi.mocked(referenceTools.fetchUrlText)
            .mockResolvedValueOnce({
                title: 'Fuente A ampliada',
                text: 'Contenido detallado de la fuente A con datos verificables y contexto academico.',
                resolvedUrl: 'https://example.com/a',
            })
            .mockRejectedValueOnce(new Error('timeout'));

        const { performWebSearch } = await import('@/lib/searchService');
        const result = await performWebSearch('fuente A datos verificables', 'test-key');

        expect(referenceTools.fetchUrlText).toHaveBeenCalledTimes(2);
        expect(result.result.sourceExcerpts).toEqual([
            {
                title: 'Fuente A ampliada',
                uri: 'https://example.com/a',
                excerpt: 'Contenido detallado de la fuente A con datos verificables y contexto academico.',
                metadata: undefined,
            },
        ]);
    });

    it('should reuse cached source excerpts for repeated searches', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.webSearch).mockResolvedValue({
            text: 'Resultados principales.',
            sources: [
                { title: 'Fuente A', uri: 'https://example.com/a' },
            ],
        });
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Fuente A ampliada',
            text: 'Contenido estable de la fuente A para cache local.',
            resolvedUrl: 'https://example.com/a',
            metadata: {
                author: 'Fuente A Org',
                date: '2024-02-03',
                siteName: 'Fuente A',
            },
        });

        const { performWebSearch } = await import('@/lib/searchService');
        const first = await performWebSearch('consulta 1', 'test-key');
        const second = await performWebSearch('consulta 2', 'test-key');

        expect(referenceTools.fetchUrlText).toHaveBeenCalledTimes(1);
        expect(first.result.sourceExcerpts).toEqual(second.result.sourceExcerpts);
        expect(second.result.sourceExcerpts?.[0]?.metadata).toEqual({
            author: 'Fuente A Org',
            date: '2024-02-03',
            siteName: 'Fuente A',
        });
    });

    it('should log the selected search mode', async () => {
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.publicReferenceSearch).mockResolvedValue({
            text: 'Resultados públicos.',
            sources: [{ title: 'Fuente pública', uri: 'https://example.com/public' }],
        });
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Fuente pública',
            text: 'Contenido de la fuente pública.',
            resolvedUrl: 'https://example.com/public',
        });

        const { performWebSearch } = await import('@/lib/searchService');
        await performWebSearch('consulta pública', undefined, undefined, undefined, 'crossref');

        expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('performWebSearch: mode=public'));
    });

    it('requires manual service selection when Gemini search quota is exhausted', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.webSearch).mockRejectedValue(Object.assign(new Error('quota exceeded'), { status: 429 }));
        const { performWebSearch } = await import('@/lib/searchService');
        await expect(performWebSearch('consulta con cuota agotada', 'test-key')).rejects.toThrow('manualmente');
        expect(referenceTools.publicReferenceSearch).not.toHaveBeenCalled();
    });

    it('should not fallback to CrossRef public search when enrichment is disabled', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.publicReferenceSearch).mockResolvedValue({
            text: 'Resultados públicos que no deben usarse.',
            sources: [{ title: 'Crossref', uri: 'https://doi.org/10.1000/disabled' }],
        });

        const { performWebSearch } = await import('@/lib/searchService');
        await expect(performWebSearch('consulta sin crossref', undefined, undefined, undefined, 'auto', false)).rejects.toThrow('manualmente');

        expect(referenceTools.publicReferenceSearch).not.toHaveBeenCalled();

    });

    it('should allow general web questions without a loaded document', async () => {
        const { buildDocumentPromptContext, buildTaskInstructions } = await import('../src/lib/prompts');

        const context = buildDocumentPromptContext({
            hasDocument: false,
            sectionInfo: null,
            editScope: 'full',
            blocksJson: null,
        });
        const instructions = buildTaskInstructions(null, 'full');

        expect(context).toContain('consulta general, factual, de actualidad o pide una búsqueda en internet');
        expect(context).toContain('respóndela normalmente con blocks=null');
        expect(instructions).toContain('D) CONSULTA GENERAL O BÚSQUEDA WEB');
        expect(instructions).toContain('NO digas que falta un documento');
        expect(instructions).toContain('NO digas que "no dispones de información actualizada"');
        expect(instructions).toContain('Solo incluye listas de referencias');
    });

    it('should require blocks for a blank-canvas document without imposing an APA template', async () => {
        const { buildDocumentPromptContext } = await import('../src/lib/prompts');

        const context = buildDocumentPromptContext({
            hasDocument: false,
            documentCreationRequested: true,
            sectionInfo: null,
            editScope: 'full',
            blocksJson: null,
        });

        expect(context).toContain('No respondas solo en el chat');
        expect(context).toContain('campo "blocks"');
        expect(context).toContain('TitlePage');
        expect(context).not.toContain('respóndela normalmente con blocks=null');
        expect(context).toContain('solo cuando correspondan');
        expect(context).toContain('no impone contenido, secciones ni decisiones');
    });

    it('should keep editorial guidance for document edits', async () => {
        const { buildTaskInstructions } = await import('../src/lib/prompts');

        const instructions = buildTaskInstructions({ section: [], start: 0, end: 0 }, 'references');

        expect(instructions).toContain('C) ACCIÓN EDITORIAL');
        expect(instructions).toContain('SOLO los bloques de esa sección');
        expect(instructions).toContain('sección "references"');
    });

    it('should build quantified long-form context from requested pages', async () => {
        const { buildLongFormToolContext } = await import('../src/lib/prompts');

        const context = buildLongFormToolContext({
            pages: 5,
            message: 'Escribe cinco páginas sobre transformación digital en pymes.',
            topic: 'Transformación digital en pymes',
        });

        expect(context).toContain('MODO REDACCIÓN EXTENSA ACTIVADO: 5 página(s) solicitadas.');
        expect(context).toContain('~1650 palabras');
        expect(context).toContain('Transformación digital en pymes');
    });

    it('should include page metrics in document context', async () => {
        const { buildDocumentPromptContext } = await import('../src/lib/prompts');

        const context = buildDocumentPromptContext({
            hasDocument: true,
            sectionInfo: null,
            editScope: 'full',
            blocksJson: null,
            blocks: [
                { type: 'TitlePage', metadata: { title: 'Trabajo' } },
                { type: 'Paragraph', text: 'Contenido de prueba para medir extension.' },
            ],
        });

        expect(context).toContain('METRICAS DE EXTENSION ACTUALES');
        expect(context).toContain('Paginas estimadas de cuerpo');
        expect(context).toContain('Calibracion APA');
    });

    it('should normalize an AI-created long-form subagent plan', async () => {
        const { normalizeLongFormSubagentPlan } = await import('@/lib/chat-edit/longFormSubagentUtils');

        const plan = normalizeLongFormSubagentPlan({
            enabled: true,
            pages: 5,
            rationale: 'El usuario pidió explícitamente cinco páginas.',
            subagents: [
                {
                    id: 'agent_1',
                    agentName: 'Arquitecto de Contenido',
                    role: 'planner',
                    heading: 'Introducción y marco del problema',
                    task: 'Definir el contexto y la pregunta central del documento.',
                    targetWords: 500,
                },
                {
                    id: 'agent_2',
                    agentName: 'Redactor Analítico',
                    role: 'writer',
                    heading: 'Desarrollo argumental',
                    task: 'Desarrollar argumentos y contraargumentos con cohesión.',
                    targetWords: 900,
                },
            ],
        });

        expect(plan).not.toBeNull();
        expect(plan?.pages).toBe(5);
        expect(plan?.sections).toHaveLength(2);
        expect(plan?.sections[0].agentName).toBe('Arquitecto de Contenido');
        expect(plan?.sections[1].role).toBe('writer');
        expect(plan?.totalWords).toBe(1400);
    });

    it('should reject invalid AI plans without executable subagents', async () => {
        const { normalizeLongFormSubagentPlan } = await import('@/lib/chat-edit/longFormSubagentUtils');

        const plan = normalizeLongFormSubagentPlan({
            enabled: true,
            pages: 4,
            subagents: [
                { id: 'broken', heading: 'X', targetWords: 500 },
            ],
        });

        expect(plan).toBeNull();
    });

    it('should rotate fallback models between retries for subagents', async () => {
        const { rotateFallbackModels } = await import('@/lib/chat-edit/longFormSubagentUtils');

        const models = ['gemini-3.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'] as const;
        const rotated = rotateFallbackModels([...models], 1);

        expect(rotated).toEqual([
            'gemini-2.5-flash-lite',
            'gemini-2.5-pro',
            'gemini-3.5-flash',
        ]);
    });

    it('should retry planner rest timeouts and dedupe fallback models', async () => {
        const { buildPlannerModelSequence, isRetryablePlannerRestError } = await import('@/lib/chat-edit/plannerRuntimeUtils');

        const timeoutError = Object.assign(new Error('request aborted by timeout'), { status: 408 });
        const authError = Object.assign(new Error('invalid api key'), { status: 401 });

        expect(isRetryablePlannerRestError(timeoutError)).toBe(true);
        expect(isRetryablePlannerRestError(authError)).toBe(false);
        expect(buildPlannerModelSequence(['gemma-4-31b-it', 'gemini-2.5-flash-lite', 'gemma-4-31b-it'] as any)).toEqual([
            'gemma-4-31b-it',
            'gemini-2.5-flash-lite',
        ]);
    });

    it('should classify timeout and overload as retryable subagent errors', async () => {
        const { isRetryableSubagentError } = await import('@/lib/chat-edit/longFormSubagentUtils');

        const timeoutError = Object.assign(new Error('request timeout from provider'), { status: 408 });
        const overloadError = Object.assign(new Error('resource_exhausted'), { status: 429 });
        const authError = Object.assign(new Error('invalid api key'), { status: 401 });

        expect(isRetryableSubagentError(timeoutError)).toBe(true);
        expect(isRetryableSubagentError(overloadError)).toBe(true);
        expect(isRetryableSubagentError(authError)).toBe(false);
    });

});
