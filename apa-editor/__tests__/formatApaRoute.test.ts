import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const generateContentMock = vi.fn();
const enrichReferenceMock = vi.fn();
const getFromCacheMock = vi.fn();
const setToCacheMock = vi.fn();
const runReferenceCorrectionWithAiMock = vi.fn();
const runCitationCorrectionWithAiMock = vi.fn();

vi.mock('@/lib/gemini-cli', () => ({
    GeminiCliClient: class {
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
            body: JSON.stringify({ text: 'Texto con referencia', provider: 'gemini-api', apiKey: 'test-key' }),
        });

        const response = await POST(req);
        const payloads = extractSsePayloads(await response.text());
        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));

        expect(response.status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(generateContentMock).not.toHaveBeenCalled();
        expect(runReferenceCorrectionWithAiMock).toHaveBeenCalledWith(expect.objectContaining({ provider: 'gemini-api', apiKey: 'test-key' }));
        expect(runCitationCorrectionWithAiMock).toHaveBeenCalledWith(expect.objectContaining({ provider: 'gemini-api', apiKey: 'test-key' }));
        expect(finalPayload.blocks[0].text).toBe('Texto final corregido.');
    });
});
