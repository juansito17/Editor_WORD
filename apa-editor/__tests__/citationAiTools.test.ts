import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runCitationAuditWithAi, runCitationCorrectionWithAi } from '../src/lib/citationAiTools';

const { invokeCopilotTextCompletionMock } = vi.hoisted(() => ({
    invokeCopilotTextCompletionMock: vi.fn(),
}));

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
    invokeCopilotTextCompletion: invokeCopilotTextCompletionMock,
}));

describe('citationAiTools', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        generateContentMock.mockReset();
        clientOptionsMock.length = 0;
    });

    it('should apply AI-driven citation corrections returned by Gemini CLI', async () => {
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'La IA corrigió una cita narrativa y una cita parentética.',
                updates: [
                    {
                        blockIndex: 0,
                        newText: 'La evidencia reciente respalda el hallazgo (Laudon & Traver, 2021).',
                        reason: 'Normalicé autores y puntuación según APA 7.',
                    },
                ],
            }),
        });

        const blocks = [
            { type: 'Paragraph', text: 'La evidencia reciente respalda el hallazgo (Laudon y Traver,2021).' },
            { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
        ];

        const result = await runCitationCorrectionWithAi({
            blocks,
            provider: 'gemini-cli',
            userMessage: 'corrige las citas del texto',
        });

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('La evidencia reciente respalda el hallazgo (Laudon & Traver, 2021).');
        expect(result.explanation).toContain('corrigió');
        expect(generateContentMock).toHaveBeenCalledTimes(1);
    });

    it('should reject AI updates that remove APA year disambiguation suffixes', async () => {
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'La IA corrigió los espacios de las citas.',
                updates: [
                    {
                        blockIndex: 0,
                        newText: 'La organización publicó ambos informes (El País, 2026; El País, 2026).',
                        reason: 'Normalicé el espacio antes del año.',
                    },
                ],
            }),
        });

        const result = await runCitationCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'La organización publicó ambos informes (El País, 2026a; El País, 2026b).' },
                { type: 'Reference', metadata: { author: 'El País', year: '2026a' }, text: 'El País. (2026a). Informe inicial.' },
                { type: 'Reference', metadata: { author: 'El País', year: '2026b' }, text: 'El País. (2026b). Informe final.' },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige únicamente los espacios de las citas',
        });

        expect(result.blocks[0].text).toBe('La organización publicó ambos informes (El País, 2026a; El País, 2026b).');
        expect(result.updates).toHaveLength(0);
        expect(result.explanation).toContain('descartó');
    });

    it('should normalize narrative citations to english after AI correction', async () => {
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'La IA corrigió una cita narrativa.',
                updates: [
                    {
                        blockIndex: 0,
                        newText: 'Laudon y Traver (2021) sostienen que el comercio electrónico sigue creciendo.',
                        reason: 'Corregí la cita narrativa.',
                    },
                ],
            }),
        });

        const result = await runCitationCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Laudon y Traver (2021) sostienen que el comercio electrónico sigue creciendo.' },
                { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige las citas del texto',
        });

        expect(result.blocks[0].text).toBe('Laudon and Traver (2021) sostienen que el comercio electrónico sigue creciendo.');
    });

    it('should pass custom fallback order to Gemini CLI citation review', async () => {
        generateContentMock.mockResolvedValue({
            text: JSON.stringify({
                explanation: 'Sin cambios.',
                updates: [],
            }),
        });

        await runCitationCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto.' },
                { type: 'Reference', text: 'Referencia.' },
            ],
            provider: 'gemini-cli',
            fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'],
            userMessage: 'corrige las citas del texto',
        });

        expect(clientOptionsMock[0]).toEqual(expect.objectContaining({
            apiModelId: 'gemini-2.5-flash-lite',
            fallbackModelIds: ['gemini-2.5-pro'],
        }));
    });

    it('should fall back from Gemini CLI to Gemini API for citation review when enabled', async () => {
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
                                        explanation: 'La API corrigió la cita.',
                                        updates: [{ blockIndex: 0, newText: 'Texto corregido por API.' }],
                                    }),
                                },
                            ],
                        },
                    },
                ],
            }),
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await runCitationCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto base.' },
                { type: 'Reference', text: 'Referencia base.' },
            ],
            provider: 'gemini-cli',
            apiKey: 'test-key',
            cliFallbackToApiEnabled: true,
            fallbackModels: ['gemini-2.5-flash-lite', 'gemini-2.5-pro'],
            userMessage: 'corrige las citas del texto',
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(result.blocks[0].text).toBe('Texto corregido por API.');
    });

    it('should repair a non-JSON Gemini CLI response with a second structured pass', async () => {
        generateContentMock
            .mockResolvedValueOnce({
                text: 'He revisado las citas. Detecté una corrección necesaria en el primer bloque.',
            })
            .mockResolvedValueOnce({
                text: JSON.stringify({
                    explanation: 'La IA corrigió la salida tras una segunda pasada estructurada.',
                    updates: [
                        {
                            blockIndex: 0,
                            newText: 'La evidencia reciente respalda el hallazgo (Laudon & Traver, 2021).',
                            reason: 'Normalicé autores y puntuación según APA 7.',
                        },
                    ],
                }),
            });

        const blocks = [
            { type: 'Paragraph', text: 'La evidencia reciente respalda el hallazgo (Laudon y Traver,2021).' },
            { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
        ];

        const result = await runCitationCorrectionWithAi({
            blocks,
            provider: 'gemini-cli',
            userMessage: 'corrige las citas del texto',
        });

        expect(result.modifiedBlocks).toBe(1);
        expect(result.blocks[0].text).toBe('La evidencia reciente respalda el hallazgo (Laudon & Traver, 2021).');
        expect(generateContentMock).toHaveBeenCalledTimes(2);
    });

    it('should parse AI-driven citation audit results returned by Gemini REST', async () => {
        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                candidates: [
                    {
                        content: {
                            parts: [
                                {
                                    text: JSON.stringify({
                                        explanation: 'La IA detectó una cita sin respaldo en la bibliografía final.',
                                        totalCitationsReviewed: 3,
                                        issues: [
                                            {
                                                blockIndex: 0,
                                                blockType: 'Paragraph',
                                                citationText: '(Pérez, 2024)',
                                                reason: 'No existe una referencia final compatible.',
                                                suggestedReference: 'Revisar si la fuente correcta era (Laudon & Traver, 2021).',
                                            },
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

        const result = await runCitationAuditWithAi({
            blocks: [
                { type: 'Paragraph', text: 'La adopción digital aceleró el comercio electrónico (Pérez, 2024).' },
                { type: 'Reference', text: 'Laudon, K. C., & Traver, C. G. (2021).', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
            ],
            provider: 'gemini-rest',
            apiKey: 'test-key',
            userMessage: 'audita las citas sin respaldo',
        });

        expect(result.totalCitationsReviewed).toBe(3);
        expect(result.unmatchedCitations).toBe(1);
        expect(result.issues[0].citationText).toBe('(Pérez, 2024)');
        expect(result.explanation).toContain('detectó');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});
