import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

// Tests import these after vi.resetModules(); loading them once here keeps the first cold
// transform (slow while the suite runs in parallel) out of the test timeout.
beforeAll(() => Promise.all([import('../src/app/api/format-apa/route')]));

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

    it('should run the specialized AI reference and citation review after structuring and evidence lookup', async () => {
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
        expect(generateContentMock.mock.calls[0][0]).toContain('ConferenceProceedings');
        expect(generateContentMock.mock.calls[0][0]).toContain('Patent');
        expect(generateContentMock.mock.calls[0][0]).toContain('ElectronicSource');
        expect(generateContentMock.mock.calls[1][0]).toContain('APASeventhEdition.xsl');
        expect(generateContentMock.mock.calls[1][0]).toContain('caseNumber');
        expect(finalPayload.blocks[0].text).toBe('Hallazgo relevante (Laudon & Traver, 2021).');
        expect(finalPayload.blocks[1].text).toContain('Pearson.');
        expect(payloads.some(payload => payload.status === 'Revisando referencias con IA especializada...')).toBe(true);
        expect(payloads.some(payload => payload.status === 'Revisando citas con IA especializada...')).toBe(true);
    });

    it('should continue with citation review if the specialized AI reference review fails', async () => {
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

    it('should preserve evaluated metadata and leave CrossRef suggestions unapplied when specialized AI reviews return no result', async () => {
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        generateContentMock
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Texto evaluado.' },
                        { type: 'Reference', text: 'Autor, A. (2024). Titulo. Editorial.', metadata: { author: 'Autor, A.', year: '2024' } },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Paragraph', text: 'Texto evaluado.' },
                        { type: 'Reference', text: 'Autor, A. (2024). Titulo. Editorial.', metadata: { author: 'Autor, A.', year: '2024' } },
                    ],
                }),
            });

        runReferenceCorrectionWithAiMock.mockReturnValue(undefined);
        runCitationCorrectionWithAiMock.mockReturnValue(undefined);

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Texto con referencia' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));
        const loggedErrors = consoleErrorSpy.mock.calls.map(call => call.map(String).join(' ')).join('\n');

        expect(response.status).toBe(200);
        expect(finalPayload.blocks[0].text).toBe('Texto evaluado.');
        expect(enrichReferenceMock).toHaveBeenCalledWith({ author: 'Autor, A.', year: '2024' });
        expect(runReferenceCorrectionWithAiMock).toHaveBeenCalledWith(expect.objectContaining({
            lookupContext: expect.stringContaining('Editorial verificada'),
        }));
        expect(finalPayload.blocks[1].metadata).toEqual({ author: 'Autor, A.', year: '2024' });
        expect(runCitationCorrectionWithAiMock).toHaveBeenCalledWith(expect.objectContaining({
            blocks: finalPayload.blocks,
        }));
        expect(loggedErrors).not.toContain("Cannot read properties of undefined (reading 'then')");
        consoleErrorSpy.mockRestore();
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

    it('requires manual access selection after a CLI quota failure', async () => {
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
        expect(fetchMock).not.toHaveBeenCalled();
        expect(finalPayload).toBeUndefined();
        expect(payloads.some(payload => String(payload.error).includes('Rate Limit Exceeded'))).toBe(true);
    });

    it('should preserve complete title page metadata and normalize aliases from AI output', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        {
                            type: 'TitlePage',
                            metadata: {
                                title: 'UrabáGo',
                                author: ['Jean Pierre Muñoz Roldan', 'Juan Manuel Peña Úsuga'],
                                institution: ['Politécnico Colombiano Jaime Isaza Cadavid', 'Ingeniería Informática'],
                                course: 'Formulación y evaluación de proyectos TI',
                                instructor: 'Nosliu Zeley Velez Llanos',
                                date: '24 de febrero de 2026',
                            },
                        },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        {
                            type: 'TitlePage',
                            metadata: {
                                title: 'UrabáGo',
                                author: ['Jean Pierre Muñoz Roldan', 'Juan Manuel Peña Úsuga'],
                                institution: ['Politécnico Colombiano Jaime Isaza Cadavid', 'Ingeniería Informática'],
                                course: 'Formulación y evaluación de proyectos TI',
                                instructor: 'Nosliu Zeley Velez Llanos',
                                date: '24 de febrero de 2026',
                            },
                        },
                    ],
                }),
            });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Portada académica' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(finalPayload.blocks).toHaveLength(1);
        expect(finalPayload.blocks[0]).toMatchObject({
            type: 'TitlePage',
            metadata: {
                title: 'UrabáGo',
                author: ['Jean Pierre Muñoz Roldan', 'Juan Manuel Peña Úsuga'],
                institution: ['Politécnico Colombiano Jaime Isaza Cadavid', 'Ingeniería Informática'],
                course: 'Formulación y evaluación de proyectos TI',
                instructor: 'Nosliu Zeley Velez Llanos',
                date: '24 de febrero de 2026',
            },
        });
    });

    it('should preserve a metadata-only HeaderImage through APA normalization', async () => {
        const blocks = [
            { type: 'TitlePage', metadata: { title: 'Documento con membrete' } },
            { type: 'HeaderImage', metadata: { src: '__ATTACHED_IMAGE_0__', excludeFirstPage: true } },
        ];
        generateContentMock
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) })
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Documento con un logo en el encabezado' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(finalPayload.blocks).toContainEqual({
            type: 'HeaderImage',
            text: '',
            metadata: { src: '__ATTACHED_IMAGE_0__', excludeFirstPage: true },
        });
    });

    it('uses IEEE-only actor and evaluator instructions while preserving model-selected semantic blocks', async () => {
        const blocks = [
            { type: 'TitlePage', metadata: { title: 'Documento' } },
            { type: 'PageBreak' },
            { type: 'AuthorNote', text: 'Nota independiente.' },
            { type: 'RequirementMatrix', metadata: { rows: [{ id: 'RF-01' }] } },
            { type: 'Appendix', text: 'Instrumento.' },
            { type: 'TableOfContents' },
        ];
        generateContentMock
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) })
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: 'Conserva los bloques semánticos.',
                citationStyle: 'ieee',
                disableEnrichment: true,
                disableRefCorrection: true,
                disableCitationCorrection: true,
            }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));
        const modelPrompts = generateContentMock.mock.calls
            .flatMap(call => [String(call[0] ?? ''), String(call[1]?.[0]?.content ?? '')])
            .join('\n');

        expect(response.status).toBe(200);
        expect(generateContentMock).toHaveBeenCalledTimes(2);
        expect(modelPrompts).toContain('# Editor Estructural IEEE (Actor)');
        expect(modelPrompts).toContain('metadata.sourceId/metadata.presentation.citations');
        expect(modelPrompts).toContain('orden de referencias por primera aparición');
        expect(modelPrompts).not.toMatch(/\bAPA(?:\s*7)?\b/i);
        expect(modelPrompts).not.toContain('Motor_de_Estructuracion_Actor');
        expect(modelPrompts).not.toContain('APASeventhEdition.xsl');
        expect(finalPayload.blocks.map((block: any) => block.type)).toEqual([
            'TitlePage', 'PageBreak', 'AuthorNote', 'RequirementMatrix', 'Appendix', 'TableOfContents',
        ]);
        expect(finalPayload.blocks[3]).toEqual({
            type: 'RequirementMatrix',
            text: '',
            metadata: { rows: [{ id: 'RF-01' }] },
        });
    });

    it('structures an SRS with its own actor/evaluator, keeps the contents block and never uses APA layout prompts', async () => {
        const blocks = [
            { type: 'TitlePage', metadata: { title: 'Especificación', project: 'Demo', revision: '1', srsSection: 'cover' } },
            { type: 'TableOfContents', metadata: { srsSection: 'table-of-contents' } },
            { type: 'Heading1', text: 'Introducción', metadata: { srsSection: 'introduction' } },
            { type: 'Paragraph', text: 'Texto del propósito.' },
        ];
        generateContentMock
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) })
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) });

        const { POST } = await import('../src/app/api/format-apa/route');
        const response = await POST(new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                text: 'Convierte esto en una SRS.',
                documentFormat: 'ieee830',
                citationStyle: 'ieee',
                apaPaperType: 'professional',
                disableEnrichment: true,
                disableRefCorrection: true,
                disableCitationCorrection: true,
            }),
        }));
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));
        const modelPrompts = generateContentMock.mock.calls
            .flatMap(call => [String(call[0] ?? ''), String(call[1]?.[0]?.content ?? '')])
            .join('\n');

        expect(response.status).toBe(200);
        expect(modelPrompts).toContain('# Estructurador IEEE 830 (Actor)');
        expect(modelPrompts).toContain('verificador estructural de una SRS IEEE 830');
        expect(modelPrompts).toContain('metadata.srsSection');
        expect(modelPrompts).toContain('Estilo bibliográfico activo: APA 7');
        // the APA paper layout skills and the paper type never reach an SRS
        expect(modelPrompts).not.toContain('Editor Estructural APA 7');
        expect(modelPrompts).not.toContain('Tipo de trabajo APA activo');
        expect(modelPrompts).not.toContain('# Editor Estructural IEEE (Actor)');
        expect(modelPrompts).not.toContain('NO incluyas tabla de contenido');
        expect(finalPayload.citationStyle).toBe('apa7');
        expect(finalPayload.documentFormat).toBe('ieee830');
        expect(finalPayload.blocks.map((block: any) => block.type)).toEqual(['TitlePage', 'TableOfContents', 'Heading1', 'Paragraph']);
        // the SRS validator (not the APA one) produced the compliance report
        expect(finalPayload.issues.some((issue: any) => String(issue.code).startsWith('APA_TITLE'))).toBe(false);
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

    it('should normalize malformed APA blocks before returning them', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'UnknownType', text: 'Abstract: Este es el resumen del documento.' },
                        { type: 'Paragraph', text: '• Primer punto • Segundo punto' },
                        { type: 'Reference', text: '1. Pérez, P. (2024). Manual APA aplicado. Editorial Test.' },
                        { type: 'Paragraph', text: '| Columna A | Columna B |\n|---|---|\n| Uno | Dos |' },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Abstract', text: 'Este es el resumen del documento.' },
                        { type: 'ListItem', text: 'Primer punto' },
                        { type: 'ListItem', text: 'Segundo punto' },
                        { type: 'Reference', text: 'Pérez, P. (2024). Manual APA aplicado. Editorial Test.' },
                        { type: 'Table', text: '| Columna A | Columna B |\n|---|---|\n| Uno | Dos |' },
                    ],
                }),
            });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Texto de entrada' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(finalPayload.blocks).toEqual([
            { type: 'Abstract', text: 'Este es el resumen del documento.', metadata: {} },
            { type: 'ListItem', text: 'Primer punto', metadata: {} },
            { type: 'ListItem', text: 'Segundo punto', metadata: {} },
            { type: 'Reference', text: 'Pérez, P. (2024). Manual APA aplicado. Editorial Test.', metadata: {} },
            { type: 'Table', text: '| Columna A | Columna B |\n|---|---|\n| Uno | Dos |', metadata: {} },
        ]);
    });

    it('should preserve the evaluator-cleaned structure instead of applying structural heuristics in code', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Title', text: 'UrabáGo' },
                        { type: 'Heading1', text: 'Tabla De Contenido' },
                        { type: 'ListItem', text: 'Objetivos 1' },
                        { type: 'ListItem', text: 'Justificación 2' },
                        { type: 'Heading1', text: 'Objetivos' },
                        { type: 'Paragraph', text: 'Texto principal.' },
                        { type: 'Heading1', text: 'Referencias' },
                        { type: 'Heading1', text: 'Referencias' },
                        { type: 'Reference', text: 'Autor, A. (2024). <i>Título en cursiva.</i> Editorial.' },
                    ],
                }),
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    blocks: [
                        { type: 'Title', text: 'UrabáGo' },
                        { type: 'Heading1', text: 'Tabla De Contenido' },
                        { type: 'ListItem', text: 'Objetivos 1' },
                        { type: 'ListItem', text: 'Justificación 2' },
                        { type: 'Heading1', text: 'Objetivos' },
                        { type: 'Paragraph', text: 'Texto principal.' },
                        { type: 'Heading1', text: 'Referencias' },
                        { type: 'Heading1', text: 'Referencias' },
                        { type: 'Reference', text: 'Autor, A. (2024). <i>Título en cursiva.</i> Editorial.' },
                    ],
                }),
            });

        runReferenceCorrectionWithAiMock.mockResolvedValue({
            blocks: [
                { type: 'Title', text: 'UrabáGo' },
                { type: 'Heading1', text: 'Objetivos' },
                { type: 'Paragraph', text: 'Texto principal.' },
                { type: 'Heading1', text: 'Referencias' },
                { type: 'Reference', text: 'Autor, A. (2024). Título en cursiva. Editorial.' },
            ],
            explanation: 'Referencias ajustadas.',
            modifiedBlocks: 1,
            updates: [{ blockIndex: 4, newText: 'Autor, A. (2024). Título en cursiva. Editorial.' }],
        });

        runCitationCorrectionWithAiMock.mockResolvedValue({
            blocks: [
                { type: 'Title', text: 'UrabáGo' },
                { type: 'Heading1', text: 'Objetivos' },
                { type: 'Paragraph', text: 'Texto principal.' },
                { type: 'Heading1', text: 'Referencias' },
                { type: 'Reference', text: 'Autor, A. (2024). Título en cursiva. Editorial.' },
            ],
            explanation: 'Sin cambios en citas.',
            modifiedBlocks: 0,
            updates: [],
        });

        const { POST } = await import('../src/app/api/format-apa/route');
        const req = new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: 'Documento con tabla de contenido' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(finalPayload.blocks).toEqual([
            { type: 'Title', text: 'UrabáGo', metadata: {} },
            { type: 'Heading1', text: 'Objetivos', metadata: {} },
            { type: 'Paragraph', text: 'Texto principal.', metadata: {} },
            { type: 'Heading1', text: 'Referencias', metadata: {} },
            { type: 'Reference', text: 'Autor, A. (2024). Título en cursiva. Editorial.', metadata: {} },
        ]);
    });
});

describe('format-apa route citation contract', () => {
    const reference = { type: 'Reference', text: 'Anthropic. (2025). Claude Code.', metadata: { sourceId: 'a' } };
    const declared = (citations: unknown[]) => ({
        type: 'Paragraph',
        text: 'Hallazgo relevante (Anthropic, 2025).',
        metadata: { presentation: { citations } },
    });
    const invented = [{ literal: '(Anthropic, 2025)', sourceId: 'a' }];
    const valid = [{ text: '(Anthropic, 2025)', sourceIds: ['a'] }];
    const modelReply = (...blocks: unknown[]) => ({ text: JSON.stringify({ blocks }) });

    async function runRoute(body: Record<string, unknown> = { text: 'Texto con referencia' }) {
        const { POST } = await import('../src/app/api/format-apa/route');
        const response = await POST(new Request('http://localhost/api/format-apa', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        }));
        const payloads = extractSsePayloads(await response.text());
        return { payloads, finalPayload: payloads.findLast(payload => Array.isArray(payload.blocks)) };
    }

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
        enrichReferenceMock.mockImplementation(async (metadata: any) => metadata);
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it('asks the actor once to correct malformed citations and uses the corrected output', async () => {
        generateContentMock
            .mockResolvedValueOnce(modelReply(declared(invented), reference))
            .mockResolvedValueOnce(modelReply(declared(valid), reference))
            .mockResolvedValueOnce(modelReply(declared(valid), reference));

        const { payloads, finalPayload } = await runRoute();

        expect(generateContentMock).toHaveBeenCalledTimes(3);
        const retryPrompt = generateContentMock.mock.calls[1][1][0].content as string;
        expect(retryPrompt).toContain('Claves no reconocidas: literal');
        expect(retryPrompt).toContain('"sourceIds":["id-de-la-referencia"]');
        expect(generateContentMock.mock.calls[0][1][0].content).not.toContain('Claves no reconocidas');
        expect(payloads.some(payload => String(payload.status).startsWith('Corrigiendo citas declaradas inválidas'))).toBe(true);
        expect(finalPayload.blocks[0].metadata.presentation.citations).toEqual(valid);
        expect(finalPayload.issues.some((issue: any) => issue.severity === 'error')).toBe(false);
    });

    it('fails without applying a partial result when the actor keeps declaring invalid citations', async () => {
        generateContentMock
            .mockResolvedValueOnce(modelReply(declared(invented), reference))
            .mockResolvedValueOnce(modelReply(declared(invented), reference));

        const { payloads, finalPayload } = await runRoute();

        expect(generateContentMock).toHaveBeenCalledTimes(2);
        expect(finalPayload).toBeUndefined();
        const failure = payloads.find(payload => typeof payload.error === 'string');
        expect(failure.error).toContain('declaró citas inválidas');
        expect(failure.error).toContain('No se aplicó ningún resultado parcial');
    });

    it('keeps the actor blocks when the evaluator introduces malformed citations', async () => {
        generateContentMock
            .mockResolvedValueOnce(modelReply(declared(valid), reference))
            .mockResolvedValueOnce(modelReply(declared(invented), reference));

        const { finalPayload } = await runRoute();

        expect(finalPayload.blocks[0].metadata.presentation.citations).toEqual(valid);
    });

    it('keeps the evaluated blocks when a specialized AI review introduces malformed citations', async () => {
        generateContentMock
            .mockResolvedValueOnce(modelReply(declared(valid), reference))
            .mockResolvedValueOnce(modelReply(declared(valid), reference));
        runReferenceCorrectionWithAiMock.mockResolvedValue({ blocks: [declared(invented), reference] });
        runCitationCorrectionWithAiMock.mockResolvedValue({ blocks: [declared(invented), reference] });

        const { finalPayload } = await runRoute();

        expect(finalPayload.blocks[0].metadata.presentation.citations).toEqual(valid);
    });

    it('regenerates a cached result that still has malformed citations', async () => {
        getFromCacheMock.mockReturnValue([declared(invented), reference]);
        generateContentMock
            .mockResolvedValueOnce(modelReply(declared(valid), reference))
            .mockResolvedValueOnce(modelReply(declared(valid), reference));

        const { payloads, finalPayload } = await runRoute();

        expect(generateContentMock).toHaveBeenCalled();
        expect(payloads.some(payload => String(payload.status).includes('Caché hit') || String(payload.status).includes('CachÃ© hit'))).toBe(false);
        expect(finalPayload.blocks[0].metadata.presentation.citations).toEqual(valid);
    });

    it('does not retry over a malformed declaration the structured document already had', async () => {
        const legacy = declared(invented);
        generateContentMock
            .mockResolvedValueOnce(modelReply(legacy, reference))
            .mockResolvedValueOnce(modelReply(legacy, reference));

        const { finalPayload } = await runRoute({ blocks: [legacy, reference] });

        expect(generateContentMock).toHaveBeenCalledTimes(2);
        expect(finalPayload.blocks[0].metadata.presentation.citations).toEqual(invented);
    });
});
