import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runReferenceCorrectionWithAi } from '../src/lib/referenceAiTools';

const generateContentMock = vi.fn();

vi.mock('@/lib/gemini-cli', () => ({
    GeminiCliClient: class {
        generateContent = generateContentMock;
    },
}));

describe('referenceAiTools', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        generateContentMock.mockReset();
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
});
