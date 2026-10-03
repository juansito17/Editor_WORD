import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GeminiRestProvider } from '../llm/providers/gemini-rest';
import { clearGeminiPromptCache } from '../geminiPromptCache';

function buildSseResponse(chunks: string[]) {
    return new ReadableStream({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(new TextEncoder().encode(chunk));
            }
            controller.close();
        },
    });
}

describe('GeminiRestProvider', () => {
    beforeEach(() => {
        clearGeminiPromptCache();
        vi.stubGlobal('fetch', vi.fn());
    });

    it('reuses explicit prompt cache for long system instructions', async () => {
        const fetchMock = vi.mocked(global.fetch as any);
        let cacheCreateCount = 0;

        fetchMock.mockImplementation(async (input: RequestInfo | URL, _init?: RequestInit) => {
            const url = String(input);
            if (url.includes('/cachedContents')) {
                cacheCreateCount += 1;
                return {
                    ok: true,
                    json: async () => ({
                        name: 'cachedContents/system-1',
                        expireTime: '2099-01-01T00:00:00Z',
                    }),
                } as Response;
            }

            return {
                ok: true,
                body: buildSseResponse([
                    'data: {"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"Hola"}]}}]}\n',
                    'data: [DONE]\n',
                ]),
            } as Response;
        });

        const provider = new GeminiRestProvider('test-key', ['gemini-2.5-flash']);
        const system = 'Instrucción extensa. '.repeat(1000);

        const firstChunks: string[] = [];
        for await (const chunk of provider.stream(system, [{ role: 'user', content: 'Primer turno' }])) {
            firstChunks.push(chunk);
        }

        const secondChunks: string[] = [];
        for await (const chunk of provider.stream(system, [{ role: 'user', content: 'Segundo turno' }])) {
            secondChunks.push(chunk);
        }

        expect(firstChunks.join('')).toContain('Hola');
        expect(secondChunks.join('')).toContain('Hola');
        expect(cacheCreateCount).toBe(1);
        expect(fetchMock).toHaveBeenCalledTimes(3);

        const firstGenerateBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
        expect(firstGenerateBody.cachedContent).toBe('cachedContents/system-1');
        expect(firstGenerateBody.systemInstruction).toBeUndefined();

        const secondGenerateBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
        expect(secondGenerateBody.cachedContent).toBe('cachedContents/system-1');
        expect(secondGenerateBody.systemInstruction).toBeUndefined();
    });

    it('falls back to inline system instruction when prompt cache creation fails', async () => {
        const fetchMock = vi.mocked(global.fetch as any);

        fetchMock.mockImplementation(async (input: RequestInfo | URL, _init?: RequestInit) => {
            const url = String(input);
            if (url.includes('/cachedContents')) {
                return {
                    ok: false,
                    status: 400,
                    text: async () => 'Cached content minimum token requirement not met',
                } as Response;
            }

            return {
                ok: true,
                body: buildSseResponse([
                    'data: {"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"Respuesta"}]}}]}\n',
                    'data: [DONE]\n',
                ]),
            } as Response;
        });

        const provider = new GeminiRestProvider('test-key', ['gemini-2.5-flash']);
        const system = 'Instrucción extensa. '.repeat(1000);

        const chunks: string[] = [];
        for await (const chunk of provider.stream(system, [{ role: 'user', content: 'Turno único' }])) {
            chunks.push(chunk);
        }

        expect(chunks.join('')).toContain('Respuesta');
        expect(fetchMock).toHaveBeenCalledTimes(2);

        const generateBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
        expect(generateBody.cachedContent).toBeUndefined();
        expect(generateBody.systemInstruction).toEqual({
            parts: [{ text: system }],
        });
    });
});
