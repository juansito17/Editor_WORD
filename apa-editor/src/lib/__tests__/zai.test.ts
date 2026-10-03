import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZaiProvider } from '../llm/providers/zai';

describe('ZaiProvider', () => {
    it('preserves GLM 5.3 IDs and enables mandatory reasoning when the budget is zero', async () => {
        (global.fetch as any).mockImplementation(async () => new Response('data: [DONE]\n\n', {
            status: 200, headers: { 'Content-Type': 'text/event-stream' },
        }));
        await new ZaiProvider('test-key', ['glm-5.3']).complete('sys', [{ role: 'user', content: 'hola' }], {
            zaiEndpointId: 'zai-coding-global', thinkingBudget: 0,
        });
        const payload = JSON.parse((global.fetch as any).mock.calls[0][1].body);
        expect(payload.model).toBe('glm-5.3');
        expect(payload.thinking).toEqual({ type: 'enabled', clear_thinking: false });
        expect(payload.reasoning_effort).toBe('low');
    });
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn());
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('streams content and reasoning from the native Z.AI endpoint', async () => {
        const mockBody = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Hola"}}]}\n'));
                controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"reasoning_content":"Pensando..."}}]}\n'));
                controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":" mundo"}}]}\n'));
                controller.enqueue(new TextEncoder().encode('data: [DONE]\n'));
                controller.close();
            },
        });

        (global.fetch as any).mockResolvedValue({
            ok: true,
            body: mockBody,
        });

        const provider = new ZaiProvider('test-key');
        const chunks: string[] = [];

        for await (const chunk of provider.stream(
            'system prompt',
            [{ role: 'user', content: 'test' }],
            { zaiEndpointId: 'zai-global' },
        )) {
            chunks.push(chunk);
        }

        expect(chunks).toEqual(['Hola', '\x00THOUGHT\x00Pensando...', ' mundo']);

        const [url, request] = (global.fetch as any).mock.calls[0]!;
        expect(url).toBe('https://api.z.ai/api/paas/v4/chat/completions');
        expect(request.headers).toMatchObject({
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-key',
        });
    });

    it('builds multimodal payloads using the explicitly selected image-capable model', async () => {
        const mockBody = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n'));
                controller.enqueue(new TextEncoder().encode('data: [DONE]\n'));
                controller.close();
            },
        });

        (global.fetch as any).mockResolvedValue({
            ok: true,
            body: mockBody,
        });

        const provider = new ZaiProvider('test-key', ['glm-4.5v']);
        await expect(
            provider.complete(
                'system prompt',
                [{ role: 'user', content: 'Describe la imagen' }],
                {
                    zaiEndpointId: 'zai-global',
                    images: [{ data: 'ZmFrZS1pbWFnZQ==', mimeType: 'image/png' }],
                    thinkingBudget: 8192,
                },
            ),
        ).resolves.toBe('ok');

        const request = (global.fetch as any).mock.calls[0]?.[1];
        expect(request).toBeDefined();
        const payload = JSON.parse(request.body as string);

        expect(payload.model).toBe('glm-4.5v');
        expect(payload.messages[0]).toEqual({ role: 'system', content: 'system prompt' });
        expect(payload.thinking).toEqual({ type: 'enabled', clear_thinking: false });
        expect(payload.messages.slice(1)).toEqual([
            {
                role: 'user',
                content: [
                    {
                        type: 'text',
                        text: 'Describe la imagen',
                    },
                    {
                        type: 'image_url',
                        image_url: { url: 'data:image/png;base64,ZmFrZS1pbWFnZQ==' },
                    },
                ],
            },
        ]);
    });

    it('throws a clear 401 auth error', async () => {
        (global.fetch as any).mockResolvedValue({
            ok: false,
            status: 401,
            body: null,
            text: async () => 'Unauthorized',
        });

        const provider = new ZaiProvider('invalid-key');

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hi' }], { zaiEndpointId: 'zai-global' }),
        ).rejects.toThrow('ZAI: API key inválida o expirada');
    });

    it('throws a clear 429 rate-limit error', async () => {
        vi.useFakeTimers();
        (global.fetch as any).mockResolvedValue({
            ok: false,
            status: 429,
            body: null,
            text: async () => 'Rate limit exceeded',
        });

        const provider = new ZaiProvider('test-key');

        const completion = provider.complete(
            'sys',
            [{ role: 'user', content: 'hi' }],
            { zaiEndpointId: 'zai-global' },
        );

        const assertion = expect(completion).rejects.toThrow('ZAI: Límite de tasa excedido');
        await vi.runAllTimersAsync();
        await assertion;
    });

    it('throws a clear 403 permission error', async () => {
        (global.fetch as any).mockResolvedValue({
            ok: false,
            status: 403,
            body: null,
            text: async () => 'Permission denied',
        });

        const provider = new ZaiProvider('test-key');

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hi' }], { zaiEndpointId: 'zai-global' }),
        ).rejects.toThrow('ZAI: Permiso denegado');
    });

    it('calls the translation agent for general_translation requests', async () => {
        (global.fetch as any).mockResolvedValue({
            ok: true,
            json: async () => ({
                choices: [
                    {
                        messages: [
                            {
                                content: {
                                    type: 'text',
                                    text: 'Texto traducido',
                                },
                            },
                        ],
                    },
                ],
            }),
        });

        const provider = new ZaiProvider('test-key');
        await expect(
            provider.translate('Original text', { targetLang: 'es', suggestion: 'tono académico' }),
        ).resolves.toBe('Texto traducido');

        const [url, request] = (global.fetch as any).mock.calls[0]!;
        expect(url).toBe('https://api.z.ai/api/v1/agents');
        const payload = JSON.parse(request.body as string);
        expect(payload.agent_id).toBe('general_translation');
        expect(payload.custom_variables).toMatchObject({
            source_lang: 'auto',
            target_lang: 'es',
            strategy: 'general',
            strategy_config: {
                general: { suggestion: 'tono académico' },
                cot: { reason_lang: 'to' },
            },
        });
    });

    it('calls native Z.AI web search and normalizes results', async () => {
        (global.fetch as any).mockResolvedValue({
            ok: true,
            json: async () => ({
                id: 'search_123',
                created: 1730000000,
                search_result: [
                    {
                        title: 'Artículo 1',
                        content: 'Resumen 1',
                        link: 'https://example.com/1',
                        media: 'Example',
                        publish_date: '2025-01-01',
                    },
                    {
                        title: 'Artículo 2',
                        content: 'Resumen 2',
                        link: 'https://example.com/2',
                    },
                ],
            }),
        });

        const provider = new ZaiProvider('test-key');
        const result = await provider.webSearch('academic translation', { count: 2 });

        expect(result.sources).toEqual([
            { title: 'Artículo 1', uri: 'https://example.com/1' },
            { title: 'Artículo 2', uri: 'https://example.com/2' },
        ]);
        expect(result.text).toContain('Artículo 1');
        expect(result.text).toContain('URL: https://example.com/1');

        const [url, request] = (global.fetch as any).mock.calls[0]!;
        expect(url).toBe('https://api.z.ai/api/paas/v4/web_search');
        expect(JSON.parse(request.body as string)).toMatchObject({
            search_engine: 'search-prime',
            search_query: 'academic translation',
            count: 2,
        });
    });
});
