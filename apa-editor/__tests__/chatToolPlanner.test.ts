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

vi.mock('@/lib/embeddingCache', () => ({
    topKByRelevance: vi.fn(),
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

    it('should plan tool calls through Gemini API', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [
                                {
                                    functionCall: {
                                        name: 'web_search',
                                        args: { query: 'referencias bibliográficas comercio electrónico' },
                                    },
                                },
                            ],
                        },
                    },
                ],
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        const result = await planToolCalls('agrega referencias reales', 'Comercio electrónico en Colombia', {
            provider: 'gemini-api',
            apiKey: 'test-key',
        });

        expect(result).toEqual([
            {
                name: 'web_search',
                args: { query: 'referencias bibliográficas comercio electrónico' },
            },
        ]);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({
            headers: expect.objectContaining({ 'x-goog-api-key': 'test-key' }),
        }));
    }, 30000);

    it('should sanitize Gemini planner tool schemas before sending function declarations', async () => {
        const { normalizeGeminiPlannerTools } = await import('@/lib/chat-edit/plannerRuntimeUtils');

        const normalized = normalizeGeminiPlannerTools([
            {
                name: 'test_tool',
                description: 'Tool with Gemini-incompatible schema keywords',
                parameters: {
                    type: 'object',
                    properties: {
                        selection: {
                            anyOf: [
                                { const: 'before', type: 'string' },
                                { const: 'after', type: 'string' },
                            ],
                        },
                        payload: { $ref: '#/$defs/payload' },
                    },
                    required: ['selection', 'missing'],
                    $defs: {
                        payload: {
                            type: 'object',
                            properties: {
                                text: { type: 'string', minLength: 1 },
                            },
                            required: ['text'],
                        },
                    },
                } as any,
            },
        ] as any);

        expect(normalized).toEqual([
            {
                name: 'test_tool',
                description: 'Tool with Gemini-incompatible schema keywords',
                parameters: {
                    type: 'object',
                    properties: {
                        selection: { type: 'string', enum: ['before', 'after'] },
                        payload: {
                            type: 'object',
                            properties: {
                                text: { type: 'string' },
                            },
                            required: ['text'],
                        },
                    },
                    required: ['selection'],
                },
            },
        ]);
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

    it('should plan tool calls through Ollama and not fallback to Gemini REST', async () => {
        const ndjson = [
            JSON.stringify({
                model: 'glm-5:cloud',
                created_at: new Date().toISOString(),
                message: {
                    role: 'assistant',
                    content: '[{"name":"read_blocks","args":{"from":10,"to":12}}]',
                },
                done: false,
            }),
            JSON.stringify({
                model: 'glm-5:cloud',
                created_at: new Date().toISOString(),
                message: { role: 'assistant', content: '' },
                done: true,
            }),
        ].join('\n');

        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new TextEncoder().encode(ndjson));
                controller.close();
            },
        });
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            body: stream,
        });
        vi.stubGlobal('fetch', fetchMock);

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        const result = await planToolCalls('lee el rango relevante del documento', 'Documento de prueba', {
            provider: 'ollama',
            apiKey: 'test-key',
            ollamaBaseUrl: 'http://127.0.0.1:11434',
            ollamaModelId: 'glm-5:cloud',
        });

        expect(result).toEqual([
            {
                name: 'read_blocks',
                args: { from: 10, to: 12 },
            },
        ]);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(String(fetchMock.mock.calls[0][0])).toContain('/api/chat');
        expect(String(fetchMock.mock.calls[0][0])).not.toContain('generativelanguage.googleapis.com');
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

    it('should plan tool calls through Gemini CLI function calling', async () => {
        createMessageMock.mockImplementation(async function* () {
            yield {
                type: 'tool_calls',
                tool_call: {
                    function: {
                        name: 'audit_all_links',
                        arguments: JSON.stringify({}),
                    },
                },
            };
        });

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        const result = await planToolCalls('verifica los links de las referencias', 'Documento de prueba', {
            provider: 'gemini-cli',
        });

        expect(result).toEqual([
            {
                name: 'audit_all_links',
                args: {},
            },
        ]);
        expect(createMessageMock).toHaveBeenCalledTimes(1);
        expect(clientOptionsMock[0]).toEqual(expect.objectContaining({ enableGoogleSearch: false }));
    });

    it('should not expose web search to Gemini CLI planner when no REST api key is available', async () => {
        createMessageMock.mockImplementation(async function* () {
            yield {
                type: 'text',
                text: 'sin herramientas',
            };
        });

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        await planToolCalls('busca referencias reales', 'Documento de prueba', {
            provider: 'gemini-cli',
        });

        expect(createMessageMock).toHaveBeenCalledTimes(1);
        expect(clientOptionsMock[0]).toEqual(expect.objectContaining({ enableGoogleSearch: false }));
        const toolDefinitions = createMessageMock.mock.calls[0][2] as Array<{ name: string }>;
        expect(toolDefinitions.some(tool => tool.name === 'web_search')).toBe(true);
    });

    it('should expose web search to Gemini CLI planner when a REST api key is available', async () => {
        createMessageMock.mockImplementation(async function* () {
            yield {
                type: 'tool_calls',
                tool_call: {
                    function: {
                        name: 'web_search',
                        arguments: JSON.stringify({ query: 'fuentes reales sobre ecommerce' }),
                    },
                },
            };
        });

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        const result = await planToolCalls('busca referencias reales', 'Documento de prueba', {
            provider: 'gemini-cli',
            apiKey: 'test-key',
        });

        expect(result).toEqual([
            {
                name: 'web_search',
                args: { query: 'fuentes reales sobre ecommerce' },
            },
        ]);
        expect(clientOptionsMock[0]).toEqual(expect.objectContaining({ enableGoogleSearch: false }));
        const toolDefinitions = createMessageMock.mock.calls[0][2] as Array<{ name: string }>;
        expect(toolDefinitions.some(tool => tool.name === 'web_search')).toBe(true);
    });

    it('should treat an empty planner result as no plan so heuristics can still run', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [],
                        },
                    },
                ],
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        const result = await planToolCalls('busca en internet como van las votaciones hoy', '', {
            provider: 'gemini-api',
            apiKey: 'test-key',
        });

        expect(result).toBeNull();
    });

    it('does not replace the model plan with a keyword-based history heuristic', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [],
                        },
                    },
                ],
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        const result = await planToolCalls('Le quitaste las url que tenía antes, colócalas de nuevo', '', {
            provider: 'gemini-api',
            apiKey: 'test-key',
            sessionId: 'session-restore',
        });

        expect(result).toBeNull();
    });

    it('should plan tool calls through GitHub Copilot', async () => {
        createCopilotChatCompletionMock.mockResolvedValue({ id: 'copilot-planner-response' });
        extractCopilotToolCallsMock.mockReturnValue([
            {
                name: 'audit_all_links',
                args: {},
            },
        ]);

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        const result = await planToolCalls('verifica los links de las referencias', 'Documento de prueba', {
            provider: 'github-copilot',
            githubToken: 'ghu_test',
            copilotModel: 'gpt-4o',
        });

        expect(result).toEqual([
            {
                name: 'audit_all_links',
                args: {},
            },
        ]);
        expect(createCopilotChatCompletionMock).toHaveBeenCalledTimes(1);
        expect(createCopilotChatCompletionMock).toHaveBeenCalledWith(expect.objectContaining({
            githubToken: 'ghu_test',
            model: 'gpt-4o',
            toolChoice: 'auto',
        }));
        const toolDefinitions = createCopilotChatCompletionMock.mock.calls[0][0].tools as Array<{ function: { name: string } }>;
        expect(toolDefinitions.some(tool => tool.function.name === 'web_search')).toBe(true);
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

    it('should reconcile missing verification tools through AI judgment', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');

        const result = await reconcileToolPlanWithAi({
            message: 'Checa que todas las url de las referencias existan y apunten a donde deberian. busca en internet',
            plannedCalls: [{ name: 'grep_search', args: { type: 'Reference' } as any }],
            hasReferenceBlocks: true,
            hasDocument: true,
            editScope: 'full',
            availableToolNames: new Set(['web_search', 'audit_all_links', 'fetch_batch_references', 'correct_references']),
            callModel: vi.fn().mockResolvedValue('{"needWebSearch":true,"needVerifyLinks":true,"needVerifyReferenceContent":true,"needCorrectReferences":true}'),
        });

        expect(result).toEqual([
            { name: 'web_search', args: {} },
            {
                name: 'audit_all_links',
                args: {},
            },
            {
                name: 'fetch_batch_references',
                args: {
                    query: 'Checa que todas las url de las referencias existan y apunten a donde deberian. busca en internet',
                    startIndex: 0,
                    limit: 10,
                },
            },
            {
                name: 'correct_references',
                args: {},
            },
        ]);
    });

    it('should use AI judgment to prefer web search over concrete reference validation for new sourced content', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');
        const message = 'Lee todo el documento para que tengas contexto y extiendelo con un plan de mercadeo. Recuerda busca en internet la info que necesites para citar y referenciar en APA 7.';

        const result = await reconcileToolPlanWithAi({
            message,
            plannedCalls: [{ name: 'verify_reference_content_APA7', args: { query: 'plan de mercadeo' } }],
            hasReferenceBlocks: true,
            hasDocument: true,
            editScope: 'full',
            availableToolNames: new Set(['web_search', 'verify_reference_content_APA7', 'correct_references']),
            callModel: vi.fn().mockResolvedValue('{"keepToolNames":[],"needWebSearch":true,"needVerifyLinks":false,"needVerifyReferenceContent":false,"needCorrectReferences":false}'),
        });

        expect(result).toEqual([
            { name: 'web_search', args: {} },
        ]);
    });

    it('should use batch reference fetching instead of untargeted concrete reference validation', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');
        const message = 'Verifica que toda la info citada sea correcta y que las fuentes existan';

        const result = await reconcileToolPlanWithAi({
            message,
            plannedCalls: [{ name: 'verify_reference_content_APA7', args: { query: message } }],
            hasReferenceBlocks: true,
            hasDocument: true,
            editScope: 'references',
            availableToolNames: new Set(['verify_reference_content_APA7', 'fetch_batch_references']),
            callModel: vi.fn().mockResolvedValue('{"keepToolNames":["verify_reference_content_APA7"],"needVerifyReferenceContent":true}'),
        });

        expect(result).toEqual([
            {
                name: 'fetch_batch_references',
                args: { query: message, startIndex: 0, limit: 10 },
            },
        ]);
    });

    it('should not add heavy reference tools when AI reconciliation fails', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');

        const result = await reconcileToolPlanWithAi({
            message: 'Mensaje actual sin historial',
            plannedCalls: [{ name: 'edit_document', args: { ops: [{ op: 'patch_text_all', search: 'A', replace: 'B', type: 'Reference' }] } }],
            hasReferenceBlocks: true,
            hasDocument: true,
            editScope: 'references',
            availableToolNames: new Set(['edit_document', 'web_search', 'audit_all_links', 'fetch_batch_references', 'correct_references']),
            callModel: vi.fn().mockRejectedValue(new Error('model unavailable')),
        });

        expect(result).toEqual([
            { name: 'edit_document', args: { ops: [{ op: 'patch_text_all', search: 'A', replace: 'B', type: 'Reference' }] } },
        ]);
    });

    it('should drop heavy planned reference tools when AI reconciliation fails', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');

        const result = await reconcileToolPlanWithAi({
            message: "Cambia todos los 'Recuperado de' de la bibliografia para que sea APA 7 real.",
            plannedCalls: [
                { name: 'web_search', args: { query: 'stale history payload' } },
                { name: 'audit_all_links', args: {} },
                { name: 'fetch_batch_references', args: { query: 'stale history payload', start: 0, limit: 10 } },
                { name: 'correct_references', args: {} },
                { name: 'edit_document', args: { ops: [{ op: 'patch_text_all', search: 'Recuperado de ', replace: '', type: 'Reference' }] } },
            ],
            hasReferenceBlocks: true,
            hasDocument: true,
            editScope: 'references',
            availableToolNames: new Set(['edit_document', 'web_search', 'audit_all_links', 'fetch_batch_references', 'correct_references']),
            callModel: vi.fn().mockRejectedValue(new Error('model unavailable')),
        });

        expect(result).toEqual([
            { name: 'edit_document', args: { ops: [{ op: 'patch_text_all', search: 'Recuperado de ', replace: '', type: 'Reference' }] } },
        ]);
    });

    it('should return no plan when only heavy reference tools remain after AI reconciliation fails', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');

        const result = await reconcileToolPlanWithAi({
            message: "Cambia todos los 'Recuperado de' de la bibliografia para que sea APA 7 real.",
            plannedCalls: [
                { name: 'web_search', args: { query: 'stale history payload' } },
                { name: 'fetch_batch_references', args: { query: 'stale history payload', start: 0, limit: 10 } },
                { name: 'correct_references', args: {} },
            ],
            hasReferenceBlocks: true,
            hasDocument: true,
            editScope: 'references',
            availableToolNames: new Set(['web_search', 'fetch_batch_references', 'correct_references']),
            callModel: vi.fn().mockRejectedValue(new Error('model unavailable')),
        });

        expect(result).toBeNull();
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

    it('should route model-approved local reference patches to edit_document only', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');
        const callModel = vi.fn().mockResolvedValue(JSON.stringify({
            keepToolNames: [],
            needWebSearch: false,
            needVerifyLinks: false,
            needVerifyReferenceContent: false,
            needCorrectReferences: false,
            localTextPatch: {
                search: 'Recuperado de ',
                replace: '',
                blockType: 'Reference',
            },
        }));

        const result = await reconcileToolPlanWithAi({
            message: "Cambia todos los 'Recuperado de' de la bibliografía para que sea APA 7 real.",
            plannedCalls: [{ name: 'correct_references', args: {} }],
            hasReferenceBlocks: true,
            hasDocument: true,
            editScope: 'references',
            availableToolNames: new Set(['edit_document', 'correct_references', 'web_search']),
            callModel,
        });

        expect(result).toEqual([{
            name: 'edit_document',
            args: {
                ops: [{
                    op: 'patch_text_all',
                    search: 'Recuperado de ',
                    replace: '',
                    type: 'Reference',
                }],
            },
        }]);
        expect(callModel).toHaveBeenCalledTimes(1);
    });

    it('should accept planner-selected local reference patch tools', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [{
                    content: {
                        parts: [{
                            functionCall: {
                                name: 'edit_document',
                                args: {
                                    ops: [{
                                        op: 'patch_text_all',
                                        search: 'Recuperado de ',
                                        replace: '',
                                        type: 'Reference',
                                    }],
                                },
                            },
                        }],
                    },
                }],
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const { planToolCalls } = await import('@/lib/chat-edit/toolPlanningOrchestrator');
        const result = await planToolCalls("Quita Recuperado de en las referencias APA 7", 'Documento', {
            provider: 'gemini-api',
            apiKey: 'test-key',
        });

        expect(result).toEqual([{
            name: 'edit_document',
            args: {
                ops: [{
                    op: 'patch_text_all',
                    search: 'Recuperado de ',
                    replace: '',
                    type: 'Reference',
                }],
            },
        }]);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('should keep verify_reference_content_APA7 even when range already covered by batch fetching', async () => {
        const { trimCoveredReferenceRangeCallsForTest } = await import('@/lib/chat-edit/referenceToolCallFilters');

        // Fix #2: verify_reference_content_APA7 es validación semántica dirigida, no lectura masiva.
        // No debe descartarse aunque su rango se solape con fetch_batch_references ya ejecutado.
        const result = trimCoveredReferenceRangeCallsForTest([
            { name: 'fetch_batch_references', args: { start: 10, limit: 5 } },
            { name: 'verify_reference_content_APA7', args: { start: 0, limit: 5 } },
        ], 35, 20);

        expect(result).toEqual([
            { name: 'verify_reference_content_APA7', args: { start: 0, limit: 5 } },
        ]);
    });

    it('should trim partially overlapping reference batches to the unread range', async () => {
        const { trimCoveredReferenceRangeCallsForTest } = await import('@/lib/chat-edit/referenceToolCallFilters');

        const result = trimCoveredReferenceRangeCallsForTest([
            { name: 'fetch_batch_references', args: { startIndex: 15, limit: 10 } },
        ], 35, 20);

        expect(result).toEqual([
            { name: 'fetch_batch_references', args: { startIndex: 20, start: undefined, limit: 5 } },
        ]);
    });

    it('should keep explicit reference verification targets even when batch range was fetched', async () => {
        const { trimCoveredReferenceRangeCallsForTest } = await import('@/lib/chat-edit/referenceToolCallFilters');

        const result = trimCoveredReferenceRangeCallsForTest([
            { name: 'verify_reference_content_APA7', args: { start: 0, limit: 5, urls: ['https://example.com/source'] } },
            { name: 'verify_reference_content_APA7', args: { start: 0, limit: 5, blockIndices: [125] } },
        ], 35, 20);

        expect(result).toHaveLength(2);
    });

    it('should dedupe identical same-round reference verification calls', async () => {
        const { dedupeSameRoundToolCallsForTest } = await import('@/lib/chat-edit/referenceToolCallFilters');

        const result = dedupeSameRoundToolCallsForTest([
            { name: 'verify_reference_content_APA7', args: { start: 0, limit: 5 } },
            { name: 'verify_reference_content_APA7', args: { startIndex: 0, limit: 5 } },
            { name: 'web_search', args: { query: 'CCCE informe 2025 ventas' } },
        ]);

        expect(result).toEqual([
            { name: 'verify_reference_content_APA7', args: { start: 0, limit: 5 } },
            { name: 'web_search', args: { query: 'CCCE informe 2025 ventas' } },
        ]);
    });

    it('should normalize Codex function_call item ids while preserving call ids for outputs', async () => {
        const { buildCodexFunctionCallItemIdForTest } = await import('@/lib/chat-edit/toolExecutionTracker');

        expect(buildCodexFunctionCallItemIdForTest('call_fpvuZlfSdTFvP2gYNWSj3QkJ')).toBe('fc_call_fpvuZlfSdTFvP2gYNWSj3QkJ');
        expect(buildCodexFunctionCallItemIdForTest('fc_existing')).toBe('fc_existing');
        expect(buildCodexFunctionCallItemIdForTest('call:bad/slash')).toBe('fc_call_bad_slash');
    });

    it('should add in-text citation tools from AI judgment', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');
        const message = 'Revisa el documento con criterio académico completo';

        const result = await reconcileToolPlanWithAi({
            message,
            plannedCalls: [{ name: 'correct_references', args: {} }],
            hasReferenceBlocks: true,
            hasDocument: true,
            editScope: 'full',
            availableToolNames: new Set(['correct_references', 'correct_in_text_citations', 'audit_in_text_citations']),
            callModel: vi.fn().mockResolvedValue('{"keepToolNames":["correct_references"],"needCorrectInTextCitations":true,"needAuditInTextCitations":true}'),
        });

        expect(result).toEqual([
            { name: 'correct_references', args: {} },
            { name: 'correct_in_text_citations', args: {} },
            { name: 'audit_in_text_citations', args: {} },
        ]);
    });

    it('should build no-tools retry hints through AI judgment', async () => {
        const { buildNoToolsRetryHintWithAi } = await import('@/lib/chat-edit/plannerRetryHint');

        const hint = await buildNoToolsRetryHintWithAi({
            message: 'Checa que todas las url de las referencias existan y apunten a donde deberian. busca en internet',
            hasDocument: true,
            availableToolNames: new Set(['web_search', 'read_blocks', 'search_document']),
            callModel: vi.fn().mockResolvedValue('{"retry":true,"needDocumentRead":true,"needWebSearch":true}'),
        });

        expect(hint).toContain('web_search');
        expect(hint).toContain('read_blocks');
        expect(hint).toContain('search_document');
    });

    it('should sanitize invalid search queries while preserving type-only document scans', async () => {
        const { reconcileToolPlanWithAi } = await import('@/lib/chat-edit/toolPlanReconciliation');

        const result = await reconcileToolPlanWithAi({
            message: 'Revisa las referencias',
            plannedCalls: [{ name: 'search_document', args: { query: 'undefined', type: 'Reference' } as any }],
            hasReferenceBlocks: false,
            hasDocument: true,
            editScope: 'references',
            availableToolNames: new Set(['search_document']),
            callModel: vi.fn(),
        });

        expect(result).toEqual([
            {
                name: 'search_document',
                args: { type: 'Reference' },
            },
        ]);
    });

    it('should not change edit scope from tool names alone', async () => {
        const { shouldPromoteEditScopeToReferences } = await import('@/lib/chat-edit/editScopeUtils');

        expect(shouldPromoteEditScopeToReferences(
            'full',
            [{ name: 'audit_all_links', args: {} }],
            true,
        )).toBe(false);
    });

    it('should not narrow body section edits to references just because sources are requested', async () => {
        const { shouldPromoteEditScopeToReferences } = await import('@/lib/chat-edit/editScopeUtils');

        expect(shouldPromoteEditScopeToReferences(
            'full',
            [{ name: 'verify_reference_content_APA7', args: { query: 'plan de mercadeo' } }],
            true,
        )).toBe(false);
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

    it('should keep long-form subagents running when progress sends fail', async () => {
        const { runLongFormSubagents } = await import('@/lib/chat-edit/longFormRunner');
        createProviderMock.mockReturnValue({
            complete: vi.fn(async () => 'Contenido generado por subagente.'),
        });
        const send = vi.fn()
            .mockImplementationOnce(() => { throw new Error('client disconnected'); })
            .mockRejectedValueOnce(new Error('stream closed'))
            .mockResolvedValue(undefined);

        const result = await runLongFormSubagents({
            plan: {
                enabled: true,
                pages: 1,
                totalWords: 300,
                sections: [
                    {
                        id: 'section_1',
                        agentName: 'Redactor',
                        role: 'writer',
                        heading: 'Desarrollo',
                        task: 'Redactar el desarrollo.',
                        targetWords: 300,
                    },
                ],
            },
            userMessage: 'Redacta una pagina sobre el tema.',
            provider: 'gemini-api',
            fallbackModels: ['gemini-2.5-flash-lite'],
            cliFallbackToApiEnabled: false,
            send,
        });

        expect(createProviderMock).toHaveBeenCalledTimes(1);
        expect(result.failedSections).toBe(0);
        expect(result.draft).toContain('## Desarrollo');
        expect(result.draft).toContain('Contenido generado por subagente.');
    });
});
