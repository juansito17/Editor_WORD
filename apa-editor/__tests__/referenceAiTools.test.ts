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
        expect(result.blocks[1].metadata.author).toBe('Laudon, K. C., y Traver, C. G.');
        expect(result.blocks[1].metadata.publisher).toBe('Pearson');
        expect(result.explanation.toLowerCase()).toContain('corr');
    });

    it('preserves the model-selected literal reference text and author metadata', async () => {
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

        expect(result.blocks[1].text).toContain('Laudon, K. C., y Traver, C. G. (2021).');
        expect(result.blocks[1].metadata.author).toBe('Laudon, K. C., y Traver, C. G.');
    });

    it('keeps a reference literal in any script instead of rebuilding it from metadata', async () => {
        const literalReference = '[1] 山田 太郎、佐藤 花子、「多言語の検証」、学術誌、2026年。';
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Literal reference retained.',
            updates: [{
                blockIndex: 1,
                newText: literalReference,
                metadata: {
                    author: '山田 太郎、佐藤 花子',
                    year: '2026年',
                    title: '多言語の検証',
                    formattedText: literalReference,
                },
            }],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: '本文。' },
                { type: 'Reference', text: '旧形式', metadata: { author: '山田 太郎' } },
            ],
            provider: 'gemini-cli',
            citationStyle: 'ieee',
            userMessage: '参考文献を修正',
        });

        expect(result.blocks[1].text).toBe(literalReference);
        expect(result.blocks[1].metadata.author).toBe('山田 太郎、佐藤 花子');
        expect(result.blocks[1].metadata.formattedText).toBe(literalReference);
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

    it('leaves category and bare-URL decisions to the model instead of forcing domain heuristics', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Sin evidencia adicional, se conserva la URL.',
            updates: [],
        })));

        await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto.' },
                { type: 'Reference', text: 'https://example.org/reports/item-42', metadata: {} },
            ],
            provider: 'gemini-cli',
            disableEnrichment: true,
            userMessage: 'revisa la referencia',
        });

        const prompt = String(createMessageMock.mock.calls[0][1]?.[0]?.content ?? '');
        expect(prompt).toContain('No reconstruyas una referencia desde un dominio');
        expect(prompt).toContain('clasificación semántica');
        expect(prompt).toContain('decisiones del modelo');
        expect(prompt).not.toContain('DEBES generar una actualización');
        expect(prompt).not.toContain('Infiere el nombre de la organización');
    });

    it('should reject AI updates that replace specific web reference metadata with generic placeholders', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'La IA propuso una referencia generica.',
            updates: [
                {
                    blockIndex: 1,
                    newText: 'Example Organization. (s.f.). *Documento en linea*. https://example.org/reports/annual-market-update',
                    metadata: {
                        type: 'InternetSite',
                        author: 'Example Organization',
                        year: 's.f.',
                        title: 'Documento en linea',
                        url: 'https://example.org/reports/annual-market-update',
                    },
                },
            ],
        })));

        const originalReference = 'Example Organization. (2024, septiembre 17). *Annual market update and employment opportunities*. Example Organization. https://example.org/reports/annual-market-update';

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto.' },
                {
                    type: 'Reference',
                    text: originalReference,
                    metadata: {
                        type: 'InternetSite',
                        author: 'Example Organization',
                        year: '2024',
                        title: 'Annual market update and employment opportunities',
                        url: 'https://example.org/reports/annual-market-update',
                    },
                },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige las referencias',
        });

        expect(result.modifiedBlocks).toBe(0);
        expect(result.blocks[1].text).toBe(originalReference);
        expect(result.explanation).toContain('rollback conservador');
    });

    it('should reject AI updates that keep visible text but degrade metadata to placeholders', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'La IA solo normalizo metadata.',
            updates: [
                {
                    blockIndex: 1,
                    newText: 'Bloomberg Linea. (2026, enero 29). *Los paises que tendran mayor crecimiento economico en America Latina*. Bloomberg Linea. https://example.com/bloomberg-growth',
                    metadata: {
                        type: 'InternetSite',
                        author: 'Bloomberg Linea',
                        year: 's.f.',
                        title: 'Documento en linea',
                        url: 'https://example.com/bloomberg-growth',
                    },
                },
            ],
        })));

        const originalReference = 'Bloomberg Linea. (2026, enero 29). *Los paises que tendran mayor crecimiento economico en America Latina*. Bloomberg Linea. https://example.com/bloomberg-growth';

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto.' },
                {
                    type: 'Reference',
                    text: originalReference,
                    metadata: {
                        type: 'InternetSite',
                        author: 'Bloomberg Linea',
                        year: '2026',
                        title: 'Los paises que tendran mayor crecimiento economico en America Latina',
                        url: 'https://example.com/bloomberg-growth',
                    },
                },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige las referencias',
        });

        expect(result.modifiedBlocks).toBe(0);
        expect(result.blocks[1].text).toBe(originalReference);
        expect(result.blocks[1].metadata).toEqual({
            type: 'InternetSite',
            author: 'Bloomberg Linea',
            year: '2026',
            title: 'Los paises que tendran mayor crecimiento economico en America Latina',
            url: 'https://example.com/bloomberg-growth',
        });
        expect(result.explanation).toContain('rollback conservador');
    });

    it('preserves the model-selected reference order when no operation requests a reorder', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Referencias revisadas sin cambios de texto.',
            updates: [],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto del documento.' },
                {
                    type: 'Reference',
                    text: 'Delta Institute. (2024). *Population statistics*. https://example.com/delta',
                    metadata: { author: 'Delta Institute', year: '2024', title: 'Population statistics' },
                },
                {
                    type: 'Reference',
                    text: 'Beta News. (2026, febrero 5). *Commerce bulletin*. https://example.com/beta',
                    metadata: { author: 'Beta News', year: '2026', title: 'Commerce bulletin' },
                },
                {
                    type: 'Reference',
                    text: 'City Telecom. (2025). *Enterprise services*. https://example.com/city',
                    metadata: { author: 'City Telecom', year: '2025', title: 'Enterprise services' },
                },
            ],
            provider: 'gemini-cli',
            userMessage: 'todas las referencias si siguen apa 7?',
        });

        expect(result.blocks.slice(1).map(block => block.metadata.author)).toEqual([
            'Delta Institute',
            'Beta News',
            'City Telecom',
        ]);
        expect(result.modifiedBlocks).toBe(0);
    });

    it('updates explicitly declared semantic references without changing their visual type or order', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Fuentes revisadas y convertidas a referencias.',
            updates: [
                {
                    blockIndex: 2,
                    newText: 'Delta Institute. (2024). *Population statistics*. https://example.com/delta',
                    metadata: { author: 'Delta Institute', year: '2024', title: 'Population statistics', url: 'https://example.com/delta' },
                },
                {
                    blockIndex: 3,
                    newText: 'Beta News. (2026, febrero 5). *Commerce bulletin*. https://example.com/beta',
                    metadata: { author: 'Beta News', year: '2026', title: 'Commerce bulletin', url: 'https://example.com/beta' },
                },
                {
                    blockIndex: 4,
                    newText: 'City Telecom. (2025). *Enterprise services*. https://example.com/city',
                    metadata: { author: 'City Telecom', year: '2025', title: 'Enterprise services', url: 'https://example.com/city' },
                },
            ],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto del documento con citas.' },
                { type: 'Heading1', text: 'Referencias' },
                {
                    type: 'ListItem',
                    text: 'Delta Institute. (2024). *Population statistics*. https://example.com/delta',
                    metadata: { role: 'reference', author: 'Delta Institute', year: '2024', title: 'Population statistics', url: 'https://example.com/delta' },
                },
                {
                    type: 'ListItem',
                    text: 'Beta News. (2026, febrero 5). *Commerce bulletin*. https://example.com/beta',
                    metadata: { role: 'reference', author: 'Beta News', year: '2026', title: 'Commerce bulletin', url: 'https://example.com/beta' },
                },
                {
                    type: 'ListItem',
                    text: 'City Telecom. (2025). *Enterprise services*. https://example.com/city',
                    metadata: { role: 'reference', author: 'City Telecom', year: '2025', title: 'Enterprise services', url: 'https://example.com/city' },
                },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige lo que falta en las referencias APA 7',
        });

        const references = result.blocks.slice(2);
        expect(references.every(block => block.type === 'ListItem')).toBe(true);
        expect(references.map(block => block.metadata.author)).toEqual([
            'Delta Institute',
            'Beta News',
            'City Telecom',
        ]);
        expect(references.map(block => block.metadata.url)).toEqual([
            'https://example.com/delta',
            'https://example.com/beta',
            'https://example.com/city',
        ]);
        expect(references.map(block => block.text)).toEqual([
            'Delta Institute. (2024). *Population statistics*. https://example.com/delta',
            'Beta News. (2026, febrero 5). *Commerce bulletin*. https://example.com/beta',
            'City Telecom. (2025). *Enterprise services*. https://example.com/city',
        ]);
        expect(result.modifiedBlocks).toBe(0);
    });

    it('does not promote body ListItems outside the references section', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Referencias revisadas.',
            updates: [
                { blockIndex: 1, newText: 'Lista alterada como referencia.', metadata: { author: 'Incorrecto' } },
                { blockIndex: 3, newText: 'Autor, A. (2024). *Fuente*. https://example.com', metadata: { author: 'Autor, A.', year: '2024' } },
            ],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Heading1', text: 'Objetivos' },
                { type: 'ListItem', text: 'Mejorar la calidad del servicio.' },
                { type: 'Heading1', text: 'Referencias' },
                { type: 'Reference', text: 'Autor. (2024). Fuente. https://example.com' },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige las referencias',
        });

        expect(result.blocks[1]).toEqual({ type: 'ListItem', text: 'Mejorar la calidad del servicio.' });
        expect(result.blocks.some(block => block.type === 'Reference' && block.metadata?.author === 'Autor, A.')).toBe(true);
        expect(result.updates.some(update => update.blockIndex === 1)).toBe(false);
    });

    it('does not classify a bare URL paragraph as a reference without an explicit model role', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'URL convertida.',
            updates: [{
                blockIndex: 2,
                newText: 'Example. (s.f.). *Documento*. https://example.com/documento',
                metadata: { author: 'Example', year: 's.f.', title: 'Documento', url: 'https://example.com/documento' },
            }],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto.' },
                { type: 'Heading1', text: 'Bibliografía' },
                { type: 'Paragraph', text: 'https://example.com/documento' },
            ],
            provider: 'gemini-cli',
            userMessage: 'corrige las referencias',
        });

        expect(result.blocks[2]).toEqual({ type: 'Paragraph', text: 'https://example.com/documento' });
        expect(result.modifiedBlocks).toBe(0);
        expect(createMessageMock).not.toHaveBeenCalled();
    });

    it('should report likely author-list et al. abbreviations as APA 7 pending issues', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Referencias revisadas sin cambios seguros.',
            updates: [],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto del documento.' },
                {
                    type: 'Reference',
                    text: 'Smith, J., et al. (2023). Titulo del estudio. Revista Academica. https://doi.org/10.1234/example',
                    metadata: { author: 'Smith, J., et al.', year: '2023', title: 'Titulo del estudio' },
                },
            ],
            provider: 'gemini-cli',
            userMessage: 'todas las referencias si siguen apa 7?',
        });

        expect(result.modifiedBlocks).toBe(0);
        expect(result.explanation).toContain('et al.');
        expect(result.explanation).toContain('APA 7');
    });

    it('should not warn when et al. appears outside the author segment', async () => {
        createMessageMock.mockImplementation(mockCliTextResponse(JSON.stringify({
            explanation: 'Referencias revisadas sin cambios seguros.',
            updates: [],
        })));

        const result = await runReferenceCorrectionWithAi({
            blocks: [
                { type: 'Paragraph', text: 'Texto del documento.' },
                {
                    type: 'Reference',
                    text: 'Research Group. (2023). Et al. in historical article titles: A review. *Journal of Examples*. https://doi.org/10.1234/example',
                    metadata: { author: 'Research Group', year: '2023', title: 'Et al. in historical article titles: A review' },
                },
            ],
            provider: 'gemini-cli',
            userMessage: 'todas las referencias si siguen apa 7?',
        });

        expect(result.modifiedBlocks).toBe(0);
        expect(result.explanation).not.toContain('abreviacion');
        expect(result.explanation).not.toContain('abreviación');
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
                        cancel: async () => {},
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
