import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const generateContentMock = vi.fn();
const clientOptionsMock: any[] = [];
const enrichReferenceMock = vi.fn();
const getFromCacheMock = vi.fn();
const setToCacheMock = vi.fn();
const runReferenceCorrectionWithAiMock = vi.fn();
const runCitationCorrectionWithAiMock = vi.fn();
const invokeCopilotTextCompletionMock = vi.fn();

vi.mock('@/lib/gemini-cli', () => ({
    GeminiCliClient: class {
        constructor(options?: any) {
            clientOptionsMock.push(options ?? {});
        }

        generateContent = generateContentMock;
    },
}));

vi.mock('@/lib/crossrefAgent', () => ({
    enrichReference: enrichReferenceMock,
}));

vi.mock('@/lib/cacheManager', () => ({
    generateHash: vi.fn(() => 'chunk-hash'),
    getFromCache: getFromCacheMock,
    setToCache: setToCacheMock,
}));

vi.mock('@/lib/citationAiTools', () => ({
    runCitationCorrectionWithAi: runCitationCorrectionWithAiMock,
}));

vi.mock('@/lib/referenceAiTools', () => ({
    runReferenceCorrectionWithAi: runReferenceCorrectionWithAiMock,
}));

vi.mock('@/lib/githubCopilot', () => ({
    invokeCopilotTextCompletion: invokeCopilotTextCompletionMock,
}));

function extractSsePayloads(raw: string): any[] {
    return raw
        .split('\n')
        .filter(line => line.startsWith('data: '))
        .map(line => JSON.parse(line.slice(6)));
}

describe('format-apa route', () => {
    beforeEach(() => {
        vi.resetModules();
        generateContentMock.mockReset();
        clientOptionsMock.length = 0;
        enrichReferenceMock.mockReset();
        getFromCacheMock.mockReset();
        setToCacheMock.mockReset();
        runReferenceCorrectionWithAiMock.mockReset();
        runCitationCorrectionWithAiMock.mockReset();
        getFromCacheMock.mockReturnValue(null);
        enrichReferenceMock.mockImplementation(async (metadata: any) => ({ ...metadata, publisher: metadata.publisher ?? 'Editorial verificada' }));
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it('should run the specialized AI reference and citation review after structuring and enrichment', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Hallazgo relevante (Laudon y Traver,2021).' },
                        { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Hallazgo relevante (Laudon y Traver,2021).' },
                        { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
                    ],
                }),
            });

        runReferenceCorrectionWithAiMock.mockResolvedValue({
            blocks: [
                { type: 'Paragraph', text: 'Hallazgo relevante (Laudon y Traver,2021).' },
                { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce*. Pearson.', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021', publisher: 'Pearson' } },
            ],
            explanation: 'La IA corrigió la referencia.',
            modifiedBlocks: 1,
            updates: [{ blockIndex: 1, newText: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce*. Pearson.' }],
        });

        runCitationCorrectionWithAiMock.mockResolvedValue({
            blocks: [
                { type: 'Paragraph', text: 'Hallazgo relevante (Laudon & Traver, 2021).' },
                { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce*. Pearson.', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021', publisher: 'Pearson' } },
            ],
            explanation: 'La IA corrigió la cita intratextual.',
            modifiedBlocks: 1,
            updates: [{ blockIndex: 0, newText: 'Hallazgo relevante (Laudon & Traver, 2021).' }],
        });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Texto con referencia' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(runReferenceCorrectionWithAiMock).toHaveBeenCalledTimes(1);
        expect(runCitationCorrectionWithAiMock).toHaveBeenCalledTimes(1);
        expect(finalPayload.blocks[0].text).toBe('Hallazgo relevante (Laudon & Traver, 2021).');
        expect(finalPayload.blocks[1].text).toContain('Pearson.');
        expect(payloads.some(payload => payload.status === 'Revisando referencias con IA especializada...')).toBe(true);
        expect(payloads.some(payload => payload.status === 'Revisando citas con IA especializada...')).toBe(true);
    });

    it('should fall back to enriched blocks if the specialized AI reference review fails', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Hallazgo relevante (Laudon y Traver,2021).' },
                        { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Hallazgo relevante (Laudon y Traver,2021).' },
                        { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
                    ],
                }),
            });

        runReferenceCorrectionWithAiMock.mockRejectedValue(new Error('ai reference review failed'));
        runCitationCorrectionWithAiMock.mockResolvedValue({
            blocks: [
                { type: 'Paragraph', text: 'Hallazgo relevante (Laudon & Traver, 2021).' },
                { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021', publisher: 'Editorial verificada' } },
            ],
            explanation: 'La IA corrigió la cita intratextual.',
            modifiedBlocks: 1,
            updates: [{ blockIndex: 0, newText: 'Hallazgo relevante (Laudon & Traver, 2021).' }],
        });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Texto con referencia' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(runReferenceCorrectionWithAiMock).toHaveBeenCalledTimes(1);
        expect(runCitationCorrectionWithAiMock).toHaveBeenCalledTimes(1);
        expect(finalPayload.blocks[0].text).toBe('Hallazgo relevante (Laudon & Traver, 2021).');
        expect(finalPayload.blocks[1].metadata.publisher).toBe('Editorial verificada');
    });

    it('should fall back to reference-reviewed blocks if the specialized AI citation review fails', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Hallazgo relevante (Laudon y Traver,2021).' },
                        { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Hallazgo relevante (Laudon y Traver,2021).' },
                        { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
                    ],
                }),
            });

        runReferenceCorrectionWithAiMock.mockResolvedValue({
            blocks: [
                { type: 'Paragraph', text: 'Hallazgo relevante (Laudon y Traver,2021).' },
                { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce*. Pearson.', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021', publisher: 'Pearson' } },
            ],
            explanation: 'La IA corrigió la referencia.',
            modifiedBlocks: 1,
            updates: [{ blockIndex: 1, newText: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce*. Pearson.' }],
        });
        runCitationCorrectionWithAiMock.mockRejectedValue(new Error('ai citation review failed'));

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Texto con referencia' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(runReferenceCorrectionWithAiMock).toHaveBeenCalledTimes(1);
        expect(runCitationCorrectionWithAiMock).toHaveBeenCalledTimes(1);
        expect(finalPayload.blocks[0].text).toBe('Hallazgo relevante (Laudon y Traver,2021).');
        expect(finalPayload.blocks[1].text).toContain('Pearson.');
    });

    it('should honor gemini-api provider for structuring and specialized reviews', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    candidates: [
                        {
                            content: {
                                parts: [
                                    {
                                        text: JSON.stringify({
                                            blocks: [
                                                { type: 'Paragraph', text: 'Texto corregido.' },
                                                { type: 'Reference', text: 'Referencia base.', metadata: { author: 'Autor, A.', year: '2024' } },
                                            ],
                                        }),
                                    },
                                ],
                            },
                        },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    candidates: [
                        {
                            content: {
                                parts: [
                                    {
                                        text: JSON.stringify({
                                            blocks: [
                                                { type: 'Paragraph', text: 'Texto corregido.' },
                                                { type: 'Reference', text: 'Referencia base.', metadata: { author: 'Autor, A.', year: '2024' } },
                                            ],
                                        }),
                                    },
                                ],
                            },
                        },
                    ],
                }),
            });
        vi.stubGlobal('fetch', fetchMock);

        runReferenceCorrectionWithAiMock.mockResolvedValue({
            blocks: [
                { type: 'Paragraph', text: 'Texto corregido.' },
                { type: 'Reference', text: 'Referencia revisada.', metadata: { author: 'Autor, A.', year: '2024' } },
            ],
            explanation: 'Referencias revisadas.',
            modifiedBlocks: 1,
            updates: [{ blockIndex: 1, newText: 'Referencia revisada.' }],
        });
        runCitationCorrectionWithAiMock.mockResolvedValue({
            blocks: [
                { type: 'Paragraph', text: 'Texto final corregido.' },
                { type: 'Reference', text: 'Referencia revisada.', metadata: { author: 'Autor, A.', year: '2024' } },
            ],
            explanation: 'Citas revisadas.',
            modifiedBlocks: 1,
            updates: [{ blockIndex: 0, newText: 'Texto final corregido.' }],
        });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: 'Texto con referencia',
                provider: 'gemini-api',
                apiKey: 'test-key',
                fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'],
            }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(String(fetchMock.mock.calls[0][0])).toContain('gemini-2.5-flash-lite');
        expect(String(fetchMock.mock.calls[1][0])).toContain('gemini-2.5-flash-lite');
        expect(generateContentMock).not.toHaveBeenCalled();
        expect(clientOptionsMock).toHaveLength(0);
        expect(runReferenceCorrectionWithAiMock).toHaveBeenCalledWith(expect.objectContaining({ provider: 'gemini-api', apiKey: 'test-key', fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'] }));
        expect(runCitationCorrectionWithAiMock).toHaveBeenCalledWith(expect.objectContaining({ provider: 'gemini-api', apiKey: 'test-key', fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'] }));
        expect(finalPayload.blocks[0].text).toBe('Texto final corregido.');
    });

    it('should pass custom fallback order to Gemini CLI when provider is gemini-cli', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [{ type: 'Paragraph', text: 'Texto estructurado.' }],
                }),
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [{ type: 'Paragraph', text: 'Texto evaluado.' }],
                }),
            });

        runReferenceCorrectionWithAiMock.mockResolvedValue({
            blocks: [{ type: 'Paragraph', text: 'Texto evaluado.' }],
            explanation: 'Sin cambios en referencias.',
            modifiedBlocks: 0,
            updates: [],
        });

        runCitationCorrectionWithAiMock.mockResolvedValue({
            blocks: [{ type: 'Paragraph', text: 'Texto evaluado.' }],
            explanation: 'Sin cambios en citas.',
            modifiedBlocks: 0,
            updates: [],
        });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: 'Texto con referencia',
                provider: 'gemini-cli',
                fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'],
            }),
        });

        const response = await POST(req);

        expect(response.status).toBe(200);
        expect(clientOptionsMock[0]).toEqual(expect.objectContaining({
            apiModelId: 'gemini-2.5-flash-lite',
            fallbackModelIds: ['gemini-2.5-pro'],
        }));
    });

    it('should fall back from Gemini CLI to Gemini API when enabled', async () => {
        const cliError = Object.assign(new Error('Rate Limit Exceeded'), { status: 429 });
        generateContentMock.mockRejectedValue(cliError);

        const fetchMock = vi.fn()
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    candidates: [
                        { content: { parts: [{ text: JSON.stringify({ blocks: [{ type: 'Paragraph', text: 'Texto actor por REST.' }] }) }] } },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    candidates: [
                        { content: { parts: [{ text: JSON.stringify({ blocks: [{ type: 'Paragraph', text: 'Texto verificado por REST.' }] }) }] } },
                    ],
                }),
            });
        vi.stubGlobal('fetch', fetchMock);

        runReferenceCorrectionWithAiMock.mockResolvedValue({
            blocks: [{ type: 'Paragraph', text: 'Texto verificado por REST.' }],
            explanation: 'Sin referencias.',
            modifiedBlocks: 0,
            updates: [],
        });
        runCitationCorrectionWithAiMock.mockResolvedValue({
            blocks: [{ type: 'Paragraph', text: 'Texto verificado por REST.' }],
            explanation: 'Sin citas.',
            modifiedBlocks: 0,
            updates: [],
        });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: 'Texto con referencia',
                provider: 'gemini-cli',
                apiKey: 'test-key',
                cliFallbackToApiEnabled: true,
                fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'],
            }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(generateContentMock).toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(finalPayload.blocks[0].text).toBe('Texto verificado por REST.');
    });

    it('should tolerate fenced JSON and extra prose from the actor and evaluator', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: [
                    'Aqui tienes el resultado solicitado:',
                    '```json',
                    '{',
                    '  "blocks": [',
                    '    { "type": "Paragraph", "text": "Texto actor con ruido." }',
                    '  ]',
                    '}',
                    '```',
                ].join('\n'),
            })
            .mockResolvedValueOnce({
                text: [
                    'Revision completa.',
                    '{',
                    '  "blocks": [',
                    '    { "type": "Paragraph", "text": "Texto evaluado con ruido." }',
                    '  ]',
                    '}',
                    'Fin.',
                ].join('\n'),
            });

        runReferenceCorrectionWithAiMock.mockResolvedValue({
            blocks: [{ type: 'Paragraph', text: 'Texto evaluado con ruido.' }],
            explanation: 'Sin referencias.',
            modifiedBlocks: 0,
            updates: [],
        });

        runCitationCorrectionWithAiMock.mockResolvedValue({
            blocks: [{ type: 'Paragraph', text: 'Texto evaluado con ruido.' }],
            explanation: 'Sin citas.',
            modifiedBlocks: 0,
            updates: [],
        });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: 'Texto con formato libre',
                provider: 'gemini-cli',
            }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(finalPayload.blocks[0].text).toBe('Texto evaluado con ruido.');
    });
});
