import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ZaiProvider } from '../llm/providers/zai';

describe('ZaiProvider', () => {
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn());
    });

    it('should stream content from Zhipu AI API', async () => {
        const mockStreamData = [
            'data: {"choices":[{"delta":{"content":"Hola"}}]}\n',
            'data: {"choices":[{"delta":{"reasoning_content":"Pensando..."}}]}\n',
            'data: {"choices":[{"delta":{"content":" mundo"}}]}\n',
            'data: [DONE]\n'
        ];

        const mockBody = new ReadableStream({
            start(controller) {
                for (const chunk of mockStreamData) {
                    controller.enqueue(new TextEncoder().encode(chunk));
                }
                controller.close();
            }
        });

        (global.fetch as any).mockResolvedValue({
            ok: true,
            body: mockBody,
        });

        const provider = new ZaiProvider('test-key');
        const chunks: string[] = [];
        for await (const chunk of provider.stream('system prompt', [{ role: 'user', content: 'test' }])) {
            chunks.push(chunk);
        }

        expect(chunks).toContain('Hola');
        expect(chunks).toContain('\x00THOUGHT\x00Pensando...');
        expect(chunks).toContain(' mundo');
    });

    it('should throw error on 401 API failure', async () => {
        (global.fetch as any).mockResolvedValue({
            ok: false,
            status: 401,
            body: null,
            text: async () => 'Unauthorized',
        });

        const provider = new ZaiProvider('invalid-key');
        const stream = provider.stream('sys', [{ role: 'user', content: 'hi' }]);

        await expect(async () => {
            for await (const _ of stream) { /* do nothing */ }
        }).rejects.toThrow('ZAI: API key inválida o expirada');
    });

    it('should throw error on 429 rate limit', async () => {
        (global.fetch as any).mockResolvedValue({
            ok: false,
            status: 429,
            body: null,
            text: async () => 'Rate limit exceeded',
        });

        const provider = new ZaiProvider('test-key');
        // Especificar endpointId para bypass detección automática
        const stream = provider.stream('sys', [{ role: 'user', content: 'hi' }], { zaiEndpointId: 'zai-global' });

        await expect(async () => {
            for await (const _ of stream) { /* do nothing */ }
        }).rejects.toThrow('ZAI: Límite de tasa excedido');
    });

    it('should throw error on 403 permission denied', async () => {
        (global.fetch as any).mockResolvedValue({
            ok: false,
            status: 403,
            body: null,
            text: async () => 'Permission denied',
        });

        const provider = new ZaiProvider('test-key');
        // Especificar endpointId para bypass detección automática
        const stream = provider.stream('sys', [{ role: 'user', content: 'hi' }], { zaiEndpointId: 'zai-global' });

        await expect(async () => {
            for await (const _ of stream) { /* do nothing */ }
        }).rejects.toThrow('ZAI: Permiso denegado');
    });
});
