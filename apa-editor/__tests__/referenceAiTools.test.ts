import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runReferenceCorrectionWithAi } from '../src/lib/referenceAiTools';

const createMessageMock = vi.fn();
const clientOptionsMock: any[] = [];

function mockCliTextResponse(text: string) {
    return async function* () {
        yield { type: 'text', text };
    };
}

vi.mock('@/lib/gemini-cli', () => ({
    GeminiCliClient: class {
        constructor(options?: any) {
            clientOptionsMock.push(options ?? {});
        }

        createMessage = createMessageMock;
    },
}));

vi.mock('@/lib/githubCopilot', () => ({
    invokeCopilotTextCompletion: vi.fn(),
}));

describe('referenceAiTools', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        createMessageMock.mockReset();
        clientOptionsMock.length = 0;
    });

    it('should apply AI-driven reference corrections returned by Gemini CLI', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'La IA corrigio una referencia y completo su metadata.',
            updates: [
                {
                    blockIndex: 1,
                    newText: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce 2021: Business, technology, society*. Pearson.',
                    metadata: {
                        type: 'Book',
                        author: 'Laudon, K. C., y Traver, C. G.',
                        year: '2021',
                        title: 'E-commerce 2021: Business, technology, society',
                        publisher: 'Pearson',
                    },
                    reason: 'Ajuste el formato APA 7 para libro.',
                },
            ],
        })));

        const blocks = [
            { type: 'Paragraph', text: 'Texto del documento.' },
            { type: 'Reference', text: 'Laudon y Traver 2021 ecommerce Pearson', metadata: { author: 'Laudon y Traver', year: '2021' } },
        ];

        const result = await runReferenceCorrectionWithAi({
            blocks,
            provider: 'gemini-cli',
            userMessage: 'corrige las referencias',
        });

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[1].text).toContain('Pearson.');
        expect(result.blocks[1].metadata.author).toBe('Laudon, K. C., Traver, C. G.');
        expect(result.blocks[1].metadata.publisher).toBe('Pearson');
        expect(result.explanation.toLowerCase()).toContain('corr');
    });

    it('should normalize visible reference text to APA english joiners for two authors', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'La IA corrigio la referencia.',
            updates: [
                {
                    blockIndex: 1,
                    newText: 'Laudon, K. C., y Traver, C. G. (2021). *E-commerce 2021: Business, technology, society*. Pearson.',
                    metadata: {
                        type: 'Book',
                        author: 'Laudon, K. C., y Traver, C. G.',
                        year: '2021',
                        title: 'E-commerce 2021: Business, technology, society',
                        publisher: 'Pearson',
                    },
                },
            ],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto del documento.' },
                { type: 'Reference', text: 'Referencia original.', metadata: { author: 'Laudon y Traver', year: '2021' } },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige las referencias',
        });

        expect(result.blocks[1].text).toContain('Laudon, K. C., & Traver, C. G. (2021).');
        expect(result.blocks[1].metadata.author).toBe('Laudon, K. C., Traver, C. G.');
    });

    it('should repair a non-JSON Gemini CLI response with a second structured pass', async () => {
        createMessageMock
            .mockImplementationOnce(mockCliTextResponse('He revisado la bibliografia y propongo una correccion en la segunda referencia.'))
            .mockImplementationOnce(mockCliTextResponse(JSON.stringify({
                explanation: 'La IA corrigio la referencia tras reparar la salida.',
                updates: [
                    {
                        blockIndex: 1,
                        newText: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce 2021: Business, technology, society*. Pearson.',
                        metadata: {
                            type: 'Book',
                            author: 'Laudon, K. C., & Traver, C. G.',
                            year: '2021',
                            title: 'E-commerce 2021: Business, technology, society',
                            publisher: 'Pearson',
                        },
                    },
                ],
            })));

        const blocks = [
            { type: 'Paragraph', text: 'Texto del documento.' },
            { type: 'Reference', text: 'Laudon y Traver 2021 ecommerce Pearson', metadata: { author: 'Laudon y Traver', year: '2021' } },
        ];

        const result = await runReferenceCorrectionWithAi({
            blocks,
            provider: 'gemini-cli',
            userMessage: 'corrige las referencias',
        });

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[1].text).toContain('Pearson.');
        expect(createMessageMock).toHaveBeenCalledTimes(2);
    });

    it('should pass custom fallback order to Gemini CLI reference review', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Sin cambios.',
            updates: [],
        })));

        await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto.' },
                { type: 'Reference', text: 'Referencia.' },
            ],
            provider: 'gemini-cli',
            fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'],
            userMessage: 'corrige las referencias',
        });

        expect(clientOptionsMock[0]).toEqual(expect.objectContaining({
            apiModelId: 'gemini-2.5-flash-lite',
            fallbackModelIds: ['gemini-2.5-pro'],
        }));
    });

    it('should include external lookup context in the reference review prompt', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Sin cambios.',
            updates: [],
        })));

        await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto.' },
                { type: 'Reference', text: 'Referencia.' },
            ],
            provider: 'gemini-cli',
            userMessage: 'busca en internet y agrega enlaces a las referencias',
            lookupContext: 'RESULTADOS DE VERIFICACION BIBLIOGRAFICA PUBLICA (Crossref):\nURL verificada: https://doi.org/10.9999/example-doi',
        });

        expect(createMessageMock).toHaveBeenCalledTimes(1);
        expect(String(createMessageMock.mock.calls[0][1]?.[0]?.content ?? '')).toContain('Contexto externo verificado');
        expect(String(createMessageMock.mock.calls[0][1]?.[0]?.content ?? '')).toContain('https://doi.org/10.9999/example-doi');
    });

    it('should compact reference review context while preserving original block indices', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Se corrigio la ultima referencia.',
            updates: [
                {
                    blockIndex: 7,
                    newText: 'Referencia corregida al final.',
                    metadata: {
                        author: 'Autor, A.',
                        year: '2024',
                    },
                },
            ],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'TitlePage', metadata: { title: 'Documento de prueba' } },
                { type: 'Paragraph', text: 'Introduccion breve 1.' },
                { type: 'Paragraph', text: 'Introduccion breve 2.' },
                { type: 'Paragraph', text: 'Introduccion breve 3.' },
                { type: 'Paragraph', text: 'Parrafo del cuerpo que no deberia llegar al prompt de referencias.' },
                { type: 'Reference', text: 'Primera referencia.' },
                { type: 'Paragraph', text: 'Otro parrafo irrelevante del cuerpo.' },
                { type: 'Reference', text: 'Ultima referencia.' },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige las referencias',
        });

        const prompt = String(createMessageMock.mock.calls[0][1]?.[0]?.content ?? '');
        expect(prompt).toContain('Documento de prueba');
        expect(prompt).toContain('Introduccion breve 1.');
        expect(prompt).toContain('Introduccion breve 2.');
        expect(prompt).toContain('Introduccion breve 3.');
        expect(prompt).toContain('Primera referencia.');
        expect(prompt).toContain('Ultima referencia.');
        expect(prompt).not.toContain('Parrafo del cuerpo que no deberia llegar al prompt de referencias.');
        expect(prompt).not.toContain('Otro parrafo irrelevante del cuerpo.');
        expect(result.blocks[7].text).toBe('Referencia corregida al final.');
    });

    it('should rollback when an AI update would orphan in-text citations', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Quite una referencia no usada.',
            updates: [
                {
                    blockIndex: 1,
                    newText: '',
                    metadata: {
                        author: '',
                        year: '',
                    },
                },
            ],
        })));

        const originalBlocks = [
            {
                type: 'Paragraph',
                text: 'La adopcion digital acelero el consumo en linea (Laudon & Traver, 2021).',
            },
            {
                type: 'Reference',
                text: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce 2021: Business, technology, society*. Pearson.',
                metadata: {
                    author: 'Laudon, K. C., Traver, C. G.',
                    year: '2021',
                },
            },
        ];

        const result = await runReferenceCorrectionWithAi({
            blocks: originalBlocks,
            provider: 'gemini-cli',
            userMessage: 'quita referencias no usadas',
        });

        expect(result.modifiedBlocks).toBe(0);
        expect(result.blocks).toEqual(originalBlocks);
        expect(result.updates).toEqual([]);
        expect(result.explanation).toContain('rollback conservador');
    });

    it('should fall back from Gemini CLI to Gemini API for reference review when enabled', async () => {
        const cliError = Object.assign(new Error('Rate Limit Exceeded'), { status: 429 });
        createMessageMock.mockImplementation(() => {
            throw cliError;
        });

        const encoder = new TextEncoder();
        const streamPayload = [
            `data: ${JSON.stringify({
                candidates: [
                    {
                        content: {
                            parts: [
                                {
                                    text: JSON.stringify({
                                        explanation: 'La API corrigio la referencia.',
                                        updates: [{ blockIndex: 1, newText: 'Referencia corregida por API.' }],
                                    }),
                                },
                            ],
                        },
                    },
                ],
            })}`,
            'data: [DONE]',
            '',
        ].join('\n');
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            body: {
                getReader: () => {
                    let consumed = false;
                    return {
                        read: async () => {
                            if (consumed) return { done: true, value: undefined };
                            consumed = true;
                            return { done: false, value: encoder.encode(streamPayload) };
                        },
                        releaseLock: () => {},
                    };
                },
            },
            text: async () => '',
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto base.' },
                { type: 'Reference', text: 'Referencia base.' },
            ],
            provider: 'gemini-cli',
            apiKey: 'test-key',
            cliFallbackToApiEnabled: true,
            fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'],
            userMessage: 'corrige las referencias',
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(result.blocks[1].text).toBe('Referencia corregida por API.');
    });
});
