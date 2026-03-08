import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createMessageMock = vi.fn();
const clientOptionsMock: any[] = [];
const createCopilotChatCompletionMock = vi.fn();
const extractCopilotToolCallsMock = vi.fn();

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
    verifyUrls: vi.fn(),
    resolveDoi: vi.fn(),
    buildApaFromCrossRef: vi.fn(),
    searchCrossRefByBibliographicQuery: vi.fn(),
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

describe('chat tool planner', () => {
    beforeEach(() => {
        vi.resetModules();
        createMessageMock.mockReset();
        createCopilotChatCompletionMock.mockReset();
        extractCopilotToolCallsMock.mockReset();
        clientOptionsMock.length = 0;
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

        const { planToolCalls } = await import('../src/app/api/chat-edit/route');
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
    });

    it('should plan tool calls through Gemini CLI function calling', async () => {
        createMessageMock.mockImplementation(async function* () {
            yield {
                type: 'tool_calls',
                tool_call: {
                    function: {
                        name: 'verify_links',
                        arguments: JSON.stringify({ urls: [] }),
                    },
                },
            };
        });

        const { planToolCalls } = await import('../src/app/api/chat-edit/route');
        const result = await planToolCalls('verifica los links de las referencias', 'Documento de prueba', {
            provider: 'gemini-cli',
        });

        expect(result).toEqual([
            {
                name: 'verify_links',
                args: { urls: [] },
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

        const { planToolCalls } = await import('../src/app/api/chat-edit/route');
        await planToolCalls('busca referencias reales', 'Documento de prueba', {
            provider: 'gemini-cli',
        });

        expect(createMessageMock).toHaveBeenCalledTimes(1);
        expect(clientOptionsMock[0]).toEqual(expect.objectContaining({ enableGoogleSearch: false }));
        const toolDefinitions = createMessageMock.mock.calls[0][2] as Array<{ name: string }>;
        expect(toolDefinitions.some(tool => tool.name === 'web_search')).toBe(false);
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

        const { planToolCalls } = await import('../src/app/api/chat-edit/route');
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

    it('should plan tool calls through GitHub Copilot', async () => {
        createCopilotChatCompletionMock.mockResolvedValue({ id: 'copilot-planner-response' });
        extractCopilotToolCallsMock.mockReturnValue([
            {
                name: 'verify_links',
                args: { urls: [] },
            },
        ]);

        const { planToolCalls } = await import('../src/app/api/chat-edit/route');
        const result = await planToolCalls('verifica los links de las referencias', 'Documento de prueba', {
            provider: 'github-copilot',
            githubToken: 'ghu_test',
            copilotModel: 'gpt-4o',
        });

        expect(result).toEqual([
            {
                name: 'verify_links',
                args: { urls: [] },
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

    it('should fall back to Gemini API planner when Gemini CLI planner is exhausted and fallback is enabled', async () => {
        createMessageMock.mockImplementation(async function* () {
            throw Object.assign(new Error('Rate Limit Exceeded'), { status: 429 });
        });

        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [
                                {
                                    functionCall: {
                                        name: 'verify_links',
                                        args: { urls: [] },
                                    },
                                },
                            ],
                        },
                    },
                ],
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const { planToolCalls } = await import('../src/app/api/chat-edit/route');
        const result = await planToolCalls('verifica los links de las referencias', 'Documento de prueba', {
            provider: 'gemini-cli',
            apiKey: 'test-key',
            cliFallbackToApiEnabled: true,
            fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'],
        });

        expect(result).toEqual([
            {
                name: 'verify_links',
                args: { urls: [] },
            },
        ]);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});