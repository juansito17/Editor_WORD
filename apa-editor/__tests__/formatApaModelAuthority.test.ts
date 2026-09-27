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
    generateHash: vi.fn(() => 'model-authority-hash'),
    getFromCache: getFromCacheMock,
    setToCache: setToCacheMock,
}));

vi.mock('@/lib/referenceAiTools', () => ({
    runReferenceCorrectionWithAi: runReferenceCorrectionWithAiMock,
}));

vi.mock('@/lib/citationAiTools', () => ({
    runCitationCorrectionWithAi: runCitationCorrectionWithAiMock,
}));

function extractSsePayloads(raw: string): Array<Record<string, any>> {
    return raw
        .split('\n')
        .filter(line => line.startsWith('data: '))
        .map(line => JSON.parse(line.slice(6)) as Record<string, any>);
}

async function postFormatApa(body: Record<string, unknown>) {
    const { POST } = await import('../src/app/api/format-apa/route');
    const response = await POST(new Request('http://localhost/api/format-apa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    }));
    return {
        response,
        payloads: extractSsePayloads(await response.text()),
    };
}

describe('format-apa model-authoritative contract', () => {
    beforeEach(() => {
        vi.resetModules();
        generateContentMock.mockReset();
        enrichReferenceMock.mockReset();
        getFromCacheMock.mockReset().mockReturnValue(null);
        setToCacheMock.mockReset();
        runReferenceCorrectionWithAiMock.mockReset();
        runCitationCorrectionWithAiMock.mockReset();
    });

    afterEach(() => {
        vi.clearAllMocks();
        vi.restoreAllMocks();
    });

    it('sends the complete structured document to the actor and preserves every model-authored field through the evaluator', async () => {
        const blocks = [
            {
                id: 'custom-1',
                type: 'MatrizDeDecisiones',
                text: 'RF-01: mantener la decisión literal.',
                commentIds: ['comment-17'],
                sourceId: 'top-level-source',
                spec: { version: 3, renderer: 'decision-grid' },
                metadata: {
                    sourceId: 'custom-source',
                    presentation: {
                        label: '決定表',
                        note: { text: 'Nota elegida por el modelo.' },
                    },
                    domain: { owner: 'modelo', confidence: 0.93 },
                },
            },
            {
                id: 'table-1',
                type: 'Table',
                text: '| Campo | Valor |\n| --- | --- |\n| A | 1 |',
                metadata: {
                    presentation: {
                        caption: { label: 'Tabla', number: 'I', title: 'Datos literales' },
                    },
                },
            },
            {
                id: 'figure-1',
                type: 'Figure',
                text: '',
                metadata: {
                    src: 'data:image/png;base64,YQ==',
                    presentation: {
                        caption: { text: 'Figura α. Arquitectura' },
                        altText: 'Diagrama definido por el modelo',
                    },
                },
            },
            {
                id: 'break-1',
                type: 'PageBreak',
                text: '',
                metadata: {},
            },
        ];

        generateContentMock
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) })
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) });

        const { response, payloads } = await postFormatApa({
            blocks,
            disableEnrichment: true,
            disableRefCorrection: true,
            disableCitationCorrection: true,
        });

        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));
        const actorPrompt = String(generateContentMock.mock.calls[0]?.[1]?.[0]?.content ?? '');
        const evaluatorPrompt = String(generateContentMock.mock.calls[1]?.[1]?.[0]?.content ?? '');

        expect(response.status).toBe(200);
        expect(generateContentMock).toHaveBeenCalledTimes(2);
        expect(actorPrompt).toContain('DOCUMENTO ESTRUCTURADO AUTORITATIVO');
        expect(actorPrompt).toContain(JSON.stringify({ blocks }));
        expect(evaluatorPrompt).toContain(JSON.stringify({ blocks }, null, 2));
        expect(finalPayload?.blocks).toEqual(blocks);
        expect(setToCacheMock).toHaveBeenCalledWith('model-authority-hash', blocks);
        expect(runReferenceCorrectionWithAiMock).not.toHaveBeenCalled();
        expect(runCitationCorrectionWithAiMock).not.toHaveBeenCalled();
    });

    it('emits one atomic error and never publishes partial blocks when the actor response is invalid JSON', async () => {
        const blocks = [
            {
                id: 'paragraph-1',
                type: 'Paragraph',
                text: 'El contenido original debe permanecer intacto.',
                metadata: {},
            },
        ];
        generateContentMock.mockResolvedValueOnce({ text: '{"blocks": [' });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        const { response, payloads } = await postFormatApa({
            blocks,
            disableEnrichment: true,
            disableRefCorrection: true,
            disableCitationCorrection: true,
        });

        const errorPayloads = payloads.filter(payload => typeof payload.error === 'string');

        expect(response.status).toBe(200);
        expect(errorPayloads).toHaveLength(1);
        expect(errorPayloads[0].error).toContain('no devolvió JSON válido');
        expect(payloads.some(payload => Array.isArray(payload.blocks))).toBe(false);
        expect(setToCacheMock).not.toHaveBeenCalled();
        expect(runReferenceCorrectionWithAiMock).not.toHaveBeenCalled();
        expect(runCitationCorrectionWithAiMock).not.toHaveBeenCalled();
    });

    it('keeps CrossRef as unapplied evidence when the model review preserves the original reference', async () => {
        const blocks = [
            {
                id: 'reference-1',
                type: 'Reference',
                text: 'Autora, A. (2024). Fuente original. Editorial original.',
                metadata: {
                    sourceId: 'source-original',
                    type: 'Book',
                    author: 'Autora, A.',
                    year: '2024',
                    title: 'Fuente original',
                    publisher: 'Editorial original',
                },
            },
        ];
        const crossRefSuggestion = {
            ...blocks[0].metadata,
            publisher: 'Editorial sugerida por CrossRef',
            doi: '10.1234/candidate',
        };

        generateContentMock
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) })
            .mockResolvedValueOnce({ text: JSON.stringify({ blocks }) });
        enrichReferenceMock.mockResolvedValue(crossRefSuggestion);
        runReferenceCorrectionWithAiMock.mockImplementation(async ({ blocks: reviewedBlocks }: { blocks: unknown[] }) => ({
            blocks: reviewedBlocks,
            explanation: 'El modelo rechazó la sugerencia externa y conservó la referencia.',
            modifiedBlocks: 0,
            updates: [],
        }));

        const { response, payloads } = await postFormatApa({
            blocks,
            disableCitationCorrection: true,
        });

        const finalPayload = payloads.findLast(payload => Array.isArray(payload.blocks));
        const reviewArgs = runReferenceCorrectionWithAiMock.mock.calls[0]?.[0];

        expect(response.status).toBe(200);
        expect(enrichReferenceMock).toHaveBeenCalledWith(blocks[0].metadata);
        expect(reviewArgs.blocks).toEqual(blocks);
        expect(reviewArgs.lookupContext).toContain('NO APLICADA POR EL RUNTIME');
        expect(reviewArgs.lookupContext).toContain('Editorial sugerida por CrossRef');
        expect(reviewArgs.lookupContext).toContain('10.1234/candidate');
        expect(finalPayload?.blocks).toEqual(blocks);
        expect(finalPayload?.blocks[0].metadata.publisher).toBe('Editorial original');
        expect(finalPayload?.blocks[0].metadata).not.toHaveProperty('doi');
        expect(runCitationCorrectionWithAiMock).not.toHaveBeenCalled();
    });
});
