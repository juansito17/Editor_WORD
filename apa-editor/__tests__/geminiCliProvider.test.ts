import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ constructor: vi.fn(), createMessage: vi.fn() }));
vi.mock('@/lib/gemini-cli', () => ({ GeminiCliClient: class {
    constructor(options: unknown) { calls.constructor(options); }
    async *createMessage(...args: unknown[]) {
        calls.createMessage(...args);
        yield { type: 'reasoning', reasoning: 'hidden' };
        yield { type: 'tool_calls', tool_call: { id: 'fc1', name: 'lookup', args: { query: 'APA' } }, signature: 'opaque' };
    }
} }));
import { GeminiCliProvider } from '@/lib/llm/providers/gemini-cli';
import { parseNativeToolCallChunk } from '@/lib/chat-edit/editLoopRunner';

describe('Gemini CLI provider contract', () => {
    beforeEach(() => { vi.clearAllMocks(); });
    it('forwards images, schemas, limits and signatures while hiding thought text', async () => {
        const provider = new GeminiCliProvider(['gemini-3.8-flash']);
        const output: string[] = [];
        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'describe' }], {
            images: [{ mimeType: 'image/png', data: 'ZmFrZQ==' }],
            tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: {} } } }],
            maxOutputTokens: 999,
            includeThoughts: false,
        })) output.push(chunk);
        expect(output).toHaveLength(1);
        expect(parseNativeToolCallChunk(output[0])).toEqual({ id: 'fc1', name: 'lookup', args: { query: 'APA' }, thoughtSignature: 'opaque' });
        expect(calls.constructor.mock.calls[0][0].maxOutputTokens).toBe(999);
        const messages = calls.createMessage.mock.calls[0][1];
        expect(messages[0].parts).toContainEqual({ inlineData: { data: 'ZmFrZQ==', mimeType: 'image/png' } });
        expect(messages[0].parts).toContainEqual({ text: 'describe' });
        expect(calls.createMessage.mock.calls[0][2][0].name).toBe('lookup');
    });
});
