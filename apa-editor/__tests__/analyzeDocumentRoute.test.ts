import { beforeEach, describe, expect, it, vi } from 'vitest';

const complete = vi.fn();
vi.mock('@/lib/llm/factory', () => ({ createProvider: () => ({ complete }) }));

import { POST } from '../src/app/api/analyze-document/route';

const ANALYSIS = JSON.stringify({ score: 80, verdict: 'Bien', summary: 'Resumen.', strengths: [], findings: [] });

const droppedStream = () => Object.assign(new TypeError('terminated'), {
    cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
});

const analyze = () => POST(new Request('http://localhost/api/analyze-document', {
    method: 'POST',
    body: JSON.stringify({
        provider: 'openai-codex',
        blocks: [{ index: 0, type: 'Paragraph', text: 'Texto del documento.' }],
        verifyReferences: false,
    }),
}));

describe('análisis del documento: conexión cortada con el modelo', () => {
    beforeEach(() => { complete.mockReset(); });

    it('reintenta una vez cuando el flujo de respuesta se corta', async () => {
        complete.mockRejectedValueOnce(droppedStream()).mockResolvedValueOnce(ANALYSIS);
        const response = await analyze();
        expect(response.status).toBe(200);
        expect((await response.json()).score).toBe(80);
        expect(complete).toHaveBeenCalledTimes(2);
    });

    it('si se corta dos veces devuelve un mensaje claro en vez de "terminated"', async () => {
        complete.mockImplementation(async () => { throw droppedStream(); });
        const response = await analyze();
        expect(response.status).toBe(502);
        expect((await response.json()).error).toMatch(/Se cortó la conexión con el modelo/);
        expect(complete).toHaveBeenCalledTimes(2);
    });

    it('no reintenta otros errores', async () => {
        complete.mockImplementation(async () => { throw new Error('Codex: usage limit reached'); });
        const response = await analyze();
        expect(response.status).toBe(500);
        expect(complete).toHaveBeenCalledTimes(1);
    });
});
