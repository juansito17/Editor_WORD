import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenAICodexProvider } from '../llm/providers/openai-codex';

function sseResponse(events: string[]) {
    const body = new ReadableStream({
        start(controller) {
            for (const event of events) {
                controller.enqueue(new TextEncoder().encode(`data: ${event}\n`));
            }
            controller.close();
        },
    });

    return {
        ok: true,
        body,
        text: async () => '',
    };
}

describe('OpenAICodexProvider', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn());
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('omite reasoning y frames internos al completar', async () => {
        (global.fetch as any).mockImplementation(() =>
            Promise.resolve(
                sseResponse([
                    '{"type":"response.output_text.delta","delta":"Hola"}',
                    '{"type":"response.reasoning_summary_text.delta","delta":"Pensando..."}',
                    '{"type":"response.output_item.added","item":{"type":"function_call","name":"search","call_id":"call_123"}}',
                    '{"type":"response.function_call_arguments.delta","delta":"{\\"query\\":\\"APA\\"}"}',
                    '{"type":"response.output_text.delta","delta":" mundo"}',
                    '[DONE]',
                ]),
            ),
        );

        const provider = new OpenAICodexProvider('token-test');
        const result = await provider.complete('sys', [{ role: 'user', content: 'hola' }]);
        const chunks: string[] = [];

        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'hola' }])) {
            chunks.push(chunk);
        }

        expect(result).toBe('Hola mundo');
        expect(chunks).toEqual(['Hola', '\x00THOUGHT\x00Pensando...', ' mundo']);
    });

    it('puede suprimir reasoning_summary_text del stream cuando includeThoughts=false', async () => {
        (global.fetch as any).mockResolvedValue(
            sseResponse([
                '{"type":"response.reasoning_summary_text.delta","delta":"Pensando..."}',
                '{"type":"response.output_text.delta","delta":"Hola"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        const chunks: string[] = [];

        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'hola' }], { includeThoughts: false })) {
            chunks.push(chunk);
        }

        expect(chunks).toEqual(['Hola']);
    });

    it('reintenta errores transitorios de red antes de fallar', async () => {
        vi.useFakeTimers();
        const fetchMock = global.fetch as any;
        fetchMock
            .mockRejectedValueOnce(new TypeError('fetch failed: ECONNRESET'))
            .mockResolvedValueOnce(
                sseResponse([
                    '{"type":"response.output_text.delta","delta":"ok"}',
                    '[DONE]',
                ]),
            );

        const provider = new OpenAICodexProvider('token-test');
        const completionPromise = provider.complete('sys', [{ role: 'user', content: 'hola' }]);

        await vi.advanceTimersByTimeAsync(1500);

        await expect(completionPromise).resolves.toBe('ok');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('no reintenta aborts del usuario', async () => {
        const abortError = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
        const fetchMock = global.fetch as any;
        fetchMock.mockRejectedValue(abortError);

        const provider = new OpenAICodexProvider('token-test');
        const controller = new AbortController();
        controller.abort();

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }], { signal: controller.signal }),
        ).rejects.toThrow('The operation was aborted.');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('ignora resumeSessionId en el backend directo de Codex', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }], { resumeSessionId: 'resp_prev_123' }),
        ).resolves.toBe('ok');

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(payload.previous_response_id).toBeUndefined();
    });

    it('captura response.id y lo reporta por onSessionId', async () => {
        (global.fetch as any).mockResolvedValue(
            sseResponse([
                '{"type":"response.created","response":{"id":"resp_created_123"}}',
                '{"type":"response.output_text.delta","delta":"Hola"}',
                '{"type":"response.completed","response":{"id":"resp_created_123"}}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        const capturedIds: string[] = [];

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }], {
                onSessionId: (id) => { capturedIds.push(id); },
            }),
        ).resolves.toBe('Hola');

        expect(capturedIds).toEqual(['resp_created_123']);
    });

    it('aplica text.verbosity cuando se pasa en la llamada', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }], { codexTextVerbosity: 'high' }),
        ).resolves.toBe('ok');

        const request = fetchMock.mock.calls[0]?.[1];
        expect(request).toBeDefined();
        const payload = JSON.parse(request.body as string);
        expect(payload.text).toEqual({ verbosity: 'high' });
    });

    it('inyecta configuracion ampliada de busqueda web nativa', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider(
            'token-test',
            'gpt-5.4',
            'medium',
            'medium',
            true,
            'live',
            ['crossref.org', 'apa.org'],
            'high',
        );

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }]),
        ).resolves.toBe('ok');

        const request = fetchMock.mock.calls[0]?.[1];
        expect(request).toBeDefined();
        const payload = JSON.parse(request.body as string);
        expect(payload.tools).toEqual([
            {
                type: 'web_search',
                external_web_access: true,
                filters: { allowed_domains: ['crossref.org', 'apa.org'] },
                search_context_size: 'high',
            },
        ]);
    });
});
