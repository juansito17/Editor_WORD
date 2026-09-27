import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    DEEPSEEK_DEFAULT_MODEL,
    DEEPSEEK_MODEL_CATALOG,
    DeepSeekProvider,
} from '../llm/providers/deepseek';
import { getDeepSeekAiSdkMigrationPlan } from '../llm/providers/deepseek-ai-sdk';

function sseResponse(events: string[]) {
    const body = new ReadableStream({
        start(controller) {
            for (const event of events) {
                controller.enqueue(new TextEncoder().encode(`data: ${event}\n\n`));
            }
            controller.close();
        },
    });

    return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
    });
}

describe('DeepSeekProvider', () => {
    it('migrates the old Flash ID and sends images to V4.1 Flash', async () => {
        (global.fetch as any).mockImplementation(async () => sseResponse(['[DONE]']));
        const provider = new DeepSeekProvider('key', 'deepseek-v4-flash');
        await provider.complete('sys', [{ role: 'user', content: 'describe' }], {
            images: [{ data: 'ZmFrZQ==', mimeType: 'image/png' }],
            thinkingBudget: 4096,
        });
        const payload = JSON.parse((global.fetch as any).mock.calls[0][1].body);
        expect(payload.model).toBe('deepseek-flash');
        expect(provider.getModelInfo().supportsImages).toBe(true);
        expect(payload.reasoning_effort).toBe('low');
        expect(payload.messages[1].content).toContainEqual({
            type: 'image_url', image_url: { url: 'data:image/png;base64,ZmFrZQ==' },
        });
    });
    const originalEnv = { ...process.env };

    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn());
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        process.env = { ...originalEnv, DEEPSEEK_API_KEY: 'env-key' };
    });

    afterEach(() => {
        vi.restoreAllMocks();
        process.env = { ...originalEnv };
    });

    it('usa V4 Flash como modelo por defecto y limita max_tokens por defecto', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(sseResponse([
            '{"choices":[{"delta":{"content":"ok"}}]}',
            '[DONE]',
        ]));

        const provider = new DeepSeekProvider();
        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }])).resolves.toBe('ok');

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(provider.getModel()).toBe(DEEPSEEK_DEFAULT_MODEL);
        expect(payload.model).toBe('deepseek-flash');
        expect(payload.max_tokens).toBe(384000);
        expect(payload.thinking).toEqual({ type: 'enabled' });
        expect(payload.reasoning_effort).toBe('high');
    });

    it('respeta maxOutputTokens explícito con techo del catálogo', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(sseResponse([
            '{"choices":[{"delta":{"content":"ok"}}]}',
            '[DONE]',
        ]));

        const provider = new DeepSeekProvider('key', 'deepseek-v4-pro');
        await provider.complete('sys', [{ role: 'user', content: 'hola' }], { maxOutputTokens: 999999999 });

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(payload.model).toBe('deepseek-v4-pro');
        expect(payload.max_tokens).toBe(DEEPSEEK_MODEL_CATALOG['deepseek-v4-pro'].maxOutput);
    });

    it('rechaza imágenes en el modelo Pro que solo admite texto', async () => {
        const provider = new DeepSeekProvider('key', 'deepseek-v4-pro');

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'describe' }], {
                images: [{ data: 'abc', mimeType: 'image/png' }],
            }),
        ).rejects.toThrow('no soporta entrada de');
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('emite reasoning_content como thoughts y no lo incluye en complete()', async () => {
        (global.fetch as any).mockImplementation(() => Promise.resolve(sseResponse([
            '{"choices":[{"delta":{"reasoning_content":"pensando"}}]}',
            '{"choices":[{"delta":{"content":"respuesta"}}]}',
            '[DONE]',
        ])));

        const provider = new DeepSeekProvider('key', 'deepseek-reasoner');
        const chunks: string[] = [];
        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'hola' }])) {
            chunks.push(chunk);
        }

        expect(chunks.slice(0, 2)).toEqual(['\x00THOUGHT\x00pensando', 'respuesta']);
        expect(chunks.at(-1)).toMatch(/^\x00USAGE\x00/);
        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }])).resolves.toBe('respuesta');
    });

    it('reconstruye tool calls fragmentados del stream OpenAI-compatible', async () => {
        (global.fetch as any).mockResolvedValue(sseResponse([
            '{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"search_document","arguments":"{\\"query\\":"}}]}}]}',
            '{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"APA\\"}"}}]},"finish_reason":"tool_calls"}]}',
            '[DONE]',
        ]));

        const provider = new DeepSeekProvider('key', 'deepseek-flash');
        const chunks: string[] = [];
        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'hola' }], {
            tools: [{ name: 'search_document', description: 'Busca', parameters: { type: 'object', properties: { query: { type: 'string' } } } }],
        })) {
            chunks.push(chunk);
        }

        expect(chunks[0]).toBe('\x00TOOL_CALL\x00{"id":"call_1","name":"search_document","args":{"query":"APA"}}\n');
        expect(chunks.at(-1)).toMatch(/^\x00USAGE\x00/);
    });

    it('preserva reasoning_content en raw fetch cuando hay replay de thinking', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(sseResponse([
            '{"choices":[{"delta":{"content":"ok"}}]}',
            '[DONE]',
        ]));

        const provider = new DeepSeekProvider('key', 'deepseek-flash');
        await provider.complete('sys', [
            {
                role: 'assistant',
                content: '',
                parts: [
                    { reasoningContent: 'razon previo' },
                    { functionCall: { name: 'search_document', args: { query: 'APA' } } },
                ],
            },
            {
                role: 'user',
                content: 'resultado',
                parts: [
                    { functionResponse: { name: 'search_document', response: { result: 'ok' } } },
                ],
            },
            { role: 'user', content: 'continua' },
        ], {
            tools: [{ name: 'search_document', description: 'Busca', parameters: { type: 'object', properties: { query: { type: 'string' } } } }],
        });

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        const assistantMessage = payload.messages.find((message: any) => message.role === 'assistant');
        expect(assistantMessage.reasoning_content).toBe('razon previo');
        expect(assistantMessage.tool_calls).toHaveLength(1);
    });

    it('desactiva replay de reasoning_content cuando thinkingBudget es 0', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(sseResponse([
            '{"choices":[{"delta":{"content":"ok"}}]}',
            '[DONE]',
        ]));

        const provider = new DeepSeekProvider('key', 'deepseek-flash');
        await provider.complete('sys', [
            {
                role: 'assistant',
                content: 'respuesta previa',
                parts: [{ reasoningContent: 'razon previo' }],
            },
            { role: 'user', content: 'continua' },
        ], {
            thinkingBudget: 0,
            tools: [{ name: 'search_document', description: 'Busca', parameters: { type: 'object', properties: { query: { type: 'string' } } } }],
        });

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(JSON.stringify(payload)).not.toContain('reasoning_content');
        expect(payload.thinking).toEqual({ type: 'disabled' });
    });

    it('expone un plan de migración AI SDK basado en el mismo catálogo', () => {
        expect(getDeepSeekAiSdkMigrationPlan()).toMatchObject({
            packageName: '@ai-sdk/openai-compatible',
            defaultModel: 'deepseek-flash',
            reasoningField: 'reasoning_content',
        });
    });
});
