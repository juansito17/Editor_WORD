/**
 * Tests para claude-code.ts: Claude por la suscripción vía el Agent SDK.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sdk = vi.hoisted(() => ({
    calls: [] as Array<{ messages: any[]; options: any }>,
    script: [] as any[],
}));

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
    query: ({ prompt, options }: { prompt: AsyncIterable<any>; options: any }) => {
        const call = { messages: [] as any[], options };
        sdk.calls.push(call);
        const iterator = prompt[Symbol.asyncIterator]();
        return {
            async *[Symbol.asyncIterator]() {
                const first = await iterator.next();
                if (!first.done) call.messages.push(first.value);
                for (const message of sdk.script) yield message;
            },
            close: vi.fn(),
        };
    },
}));

import { invokeClaudeCode, streamClaudeCode } from '@/lib/claude-code';

const textDelta = (text: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
const thinkingDelta = (thinking: string) => ({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } } });
const success = (result: string) => ({ type: 'result', subtype: 'success', is_error: false, result, session_id: 'session-1', usage: {} });

async function collect(gen: AsyncGenerator<string>) {
    const chunks: string[] = [];
    for await (const chunk of gen) chunks.push(chunk);
    return chunks;
}

describe('claude-code (Agent SDK)', () => {
    beforeEach(() => {
        sdk.calls.length = 0;
        sdk.script = [];
    });

    it('corre aislado de la configuración del usuario y usa la suscripción', async () => {
        process.env.ANTHROPIC_API_KEY = 'sk-should-not-be-used';
        sdk.script = [textDelta('hola'), success('hola')];

        await collect(streamClaudeCode({ systemPrompt: 'sys', prompt: 'hola' }));

        const options = sdk.calls[0].options;
        expect(options.systemPrompt).toBe('sys');
        expect(options.tools).toEqual([]);
        expect(options.strictMcpConfig).toBe(true);
        expect(options.settings).toEqual({ disableClaudeAiConnectors: true });
        expect(options.settingSources).toEqual([]);
        expect(options.skills).toEqual([]);
        expect(options.persistSession).toBe(false);
        expect(options.env.ANTHROPIC_API_KEY).toBeUndefined();
        delete process.env.ANTHROPIC_API_KEY;
    });

    it('transmite el texto a medida que llega', async () => {
        sdk.script = [textDelta('Ho'), textDelta('la'), success('Hola')];

        expect(await collect(streamClaudeCode({ systemPrompt: 'sys', prompt: 'hola' }))).toEqual(['Ho', 'la']);
    });

    it('emite el pensamiento con el prefijo común salvo que se desactive', async () => {
        sdk.script = [thinkingDelta('pienso'), textDelta('ok'), success('ok')];

        expect(await collect(streamClaudeCode({ systemPrompt: 'sys', prompt: 'x' }))).toEqual(['\x00THOUGHT\x00pienso', 'ok']);
        expect(await collect(streamClaudeCode({ systemPrompt: 'sys', prompt: 'x', includeThoughts: false }))).toEqual(['ok']);
    });

    it('incluye el historial previo en el mensaje', async () => {
        sdk.script = [success('ok')];

        await collect(streamClaudeCode({
            systemPrompt: 'sys',
            prompt: 'segunda pregunta',
            history: [{ role: 'user', content: 'primera' }, { role: 'assistant', content: 'respuesta' }],
        }));

        const content = sdk.calls[0].messages[0].message.content;
        expect(content).toContain('<historial_de_conversacion>');
        expect(content).toContain('Usuario:\nprimera');
        expect(content).toContain('Asistente:\nrespuesta');
        expect(content.endsWith('segunda pregunta')).toBe(true);
    });

    it('envía las imágenes como bloques del mensaje', async () => {
        sdk.script = [success('ok')];

        await collect(streamClaudeCode({ systemPrompt: 'sys', prompt: 'describe', images: [{ data: 'ZmFrZQ==', mimeType: 'image/png' }] }));

        const content = sdk.calls[0].messages[0].message.content;
        expect(content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'ZmFrZQ==' } });
        expect(content[1]).toEqual({ type: 'text', text: 'describe' });
    });

    it('propaga los errores del resultado', async () => {
        sdk.script = [{ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['sin sesión iniciada'], usage: {} }];

        await expect(collect(streamClaudeCode({ systemPrompt: 'sys', prompt: 'x' }))).rejects.toThrow('sin sesión iniciada');
    });

    it('usa el resultado final si no llegó texto parcial y avisa el id de sesión', async () => {
        sdk.script = [success('respuesta completa')];
        const onSessionId = vi.fn();

        expect(await collect(streamClaudeCode({ systemPrompt: 'sys', prompt: 'x', onSessionId }))).toEqual(['respuesta completa']);
        expect(onSessionId).toHaveBeenCalledWith('session-1');
    });

    it('invokeClaudeCode devuelve el texto completo', async () => {
        sdk.script = [textDelta('a'), textDelta('b'), success('ab')];

        await expect(invokeClaudeCode({ systemPrompt: 'sys', prompt: 'x' })).resolves.toBe('ab');
    });
});
