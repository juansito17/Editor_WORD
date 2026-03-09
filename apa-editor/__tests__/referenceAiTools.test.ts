import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runReferenceCorrectionWithAi } from '../src/lib/referenceAiTools';

const generateContentMock = vi.fn();
const clientOptionsMock: any[] = [];

vi.mock('@/lib/gemini-cli', () => ({
    GeminiCliClient: class {
        constructor(options?: any) {
            clientOptionsMock.push(options ?? {});
        }

        generateContent = generateContentMock;
    },
}));

vi.mock('@/lib/githubCopilot', () => ({
    invokeCopilotTextCompletion: vi.fn(),
}));

describe('referenceAiTools', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        generateContentMock.mockReset();
        clientOptionsMock.length = 0;
    });

    it('should apply AI-driven reference corrections returned by Gemini CLI', async () => {
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'La IA corrigió una referencia y completó su metadata.',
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
                        reason: 'Ajusté el formato APA 7 para libro.',
                    },
                ],
            }),
        });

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
        expect(result.explanation).toContain('corrigió');
    });

    it('should normalize visible reference text to APA english joiners for two authors', async () => {
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'La IA corrigió la referencia.',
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
            }),
        });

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
        generateContentMock
            .mockResolvedValueOnce({ text: 'He revisado la bibliografía y propongo una corrección en la segunda referencia.' })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    explanation: 'La IA corrigió la referencia tras reparar la salida.',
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
                }),
            });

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
        expect(generateContentMock).toHaveBeenCalledTimes(2);
    });

    it('should pass custom fallback order to Gemini CLI reference review', async () => {
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'Sin cambios.',
                updates: [],
            }),
        });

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
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'Sin cambios.',
                updates: [],
            }),
        });

        await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto.' },
                { type: 'Reference', text: 'Referencia.' },
            ],
            provider: 'gemini-cli',
            userMessage: 'busca en internet y agrega enlaces a las referencias',
            lookupContext: 'RESULTADOS DE VERIFICACIÓN BIBLIOGRÁFICA PÚBLICA (Crossref):\nURL verificada: https://doi.org/10.9999/example-doi',
        });

        expect(generateContentMock).toHaveBeenCalledTimes(1);
        expect(String(generateContentMock.mock.calls[0][1]?.[0]?.content ?? '')).toContain('Contexto externo verificado');
        expect(String(generateContentMock.mock.calls[0][1]?.[0]?.content ?? '')).toContain('https://doi.org/10.9999/example-doi');
    });

    it('should rollback when an AI update would orphan in-text citations', async () => {
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'Quité una referencia no usada.',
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
            }),
        });

        const originalBlocks = [
            {
                type: 'Paragraph',
                text: 'La adopción digital aceleró el consumo en línea (Laudon & Traver, 2021).',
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
        generateContentMock.mockRejectedValue(cliError);

        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [
                                {
                                    text: JSON.stringify({
                                        explanation: 'La API corrigió la referencia.',
                                        updates: [{ blockIndex: 1, newText: 'Referencia corregida por API.' }],
                                    }),
                                },
                            ],
                        },
                    },
                ],
            }),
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
