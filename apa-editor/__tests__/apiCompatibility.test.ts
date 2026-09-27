import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeminiRestProvider, buildGeminiContents } from '@/lib/llm/providers/gemini-rest';
import { buildGeminiThinkingConfig } from '@/lib/llm/geminiThinking';
import { OllamaProvider } from '@/lib/llm/providers/ollama';
import { DeepSeekProvider } from '@/lib/llm/providers/deepseek';
import { ZaiProvider } from '@/lib/llm/providers/zai';
import { OpenAICodexProvider } from '@/lib/llm/providers/openai-codex';
import { readSseData } from '@/lib/llm/streaming';
import { parseNativeToolCallChunk } from '@/lib/chat-edit/editLoopRunner';
import { pollGitHubCopilotAccessToken } from '@/lib/githubCopilotAuth';
import { buildCrossrefRequest } from '@/lib/crossrefRequest';
import type { LLMMessage } from '@/lib/llm/types';

const encoder = new TextEncoder();
function response(text: string) {
    return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(encoder.encode(text)); controller.close();
    } }));
}
async function chunks(stream: AsyncGenerator<string>) {
    const values: string[] = [];
    for await (const value of stream) values.push(value);
    return values;
}
const tool = { name: 'lookup', description: 'Lookup', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false } };

describe('documented API compatibility', () => {
    beforeEach(() => { vi.stubGlobal('fetch', vi.fn()); });
    afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

    it('preserves Gemini signatures, IDs and schema constraints through tool replay', async () => {
        vi.mocked(fetch).mockResolvedValueOnce(response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { id: 'fc1', name: 'lookup', args: { query: 'APA' } }, thoughtSignature: 'opaque-signature' }] } }] })}`));
        const provider = new GeminiRestProvider('key', ['gemini-3.8-flash']);
        const output = await chunks(provider.stream('long system '.repeat(3000), [{ role: 'user', content: 'find' }], { tools: [tool], maxOutputTokens: 1234 }));
        const call = parseNativeToolCallChunk(output[0])!;
        expect(call).toEqual({ id: 'fc1', name: 'lookup', args: { query: 'APA' }, thoughtSignature: 'opaque-signature' });
        expect(fetch).toHaveBeenCalledTimes(1); // no incompatible system-only explicit cache
        const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
        expect(payload.generationConfig.maxOutputTokens).toBe(1234);
        expect(payload.tools[0].functionDeclarations[0].parameters.additionalProperties).toBe(false);
        const contents = buildGeminiContents([{ role: 'assistant', content: '', parts: [
            { reasoningContent: 'other providers only' },
            { functionCall: { id: call.id, name: call.name, args: call.args }, thoughtSignature: call.thoughtSignature },
        ] }]);
        expect(contents[0].parts).toEqual([{ functionCall: { id: 'fc1', name: 'lookup', args: { query: 'APA' } }, thoughtSignature: 'opaque-signature' }]);
    });

    it('uses documented thinking controls for zero, dynamic and bounded budgets', () => {
        expect(buildGeminiThinkingConfig('gemini-3.8-flash', 0)).toMatchObject({ thinkingLevel: 'LOW' });
        expect(buildGeminiThinkingConfig('gemini-2.5-flash', 0)).toMatchObject({ thinkingBudget: 0 });
        expect(buildGeminiThinkingConfig('gemini-2.5-pro', 0)).toMatchObject({ thinkingBudget: 128 });
        expect(buildGeminiThinkingConfig('gemini-2.5-flash', -1)).toMatchObject({ thinkingBudget: -1 });
        expect(buildGeminiThinkingConfig('gemini-2.5-flash', 999999)).toMatchObject({ thinkingBudget: 24576 });
        expect(buildGeminiThinkingConfig('gemma-4-31b-it', 8192)).toBeUndefined();
    });

    it('tries the next Gemini model when a model is unavailable to the account', async () => {
        vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":{"message":"model not found"}}', { status: 404 }));
        vi.mocked(fetch).mockResolvedValueOnce(response('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}'));
        expect(await new GeminiRestProvider('key', ['gemini-3.8-flash', 'gemini-2.5-flash']).complete('sys', [{ role: 'user', content: 'hello' }])).toBe('ok');
        expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain('gemini-2.5-flash');
    });

    it('reassembles streamed Z.ai tools, retains reasoning and reads usage-only frames', async () => {
        const records = [
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'fc1', function: { name: 'lookup', arguments: '{"query":' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"APA"}' } }] }, finish_reason: 'tool_calls' }] },
            { choices: [], usage: { prompt_tokens: 5, completion_tokens: 7 } },
        ];
        vi.mocked(fetch).mockResolvedValueOnce(response(records.map(value => `data: ${JSON.stringify(value)}`).join('\r\n\r\n')));
        const provider = new ZaiProvider('key', ['glm-5.3']);
        const history: LLMMessage[] = [
            { role: 'user', content: 'find' },
            { role: 'assistant', content: '', parts: [{ reasoningContent: 'reason' }, { functionCall: { id: 'previous', name: 'lookup', args: { query: 'old' } } }] },
            { role: 'user', content: '', parts: [{ functionResponse: { id: 'previous', name: 'lookup', response: { result: 'found' } } }] },
        ];
        const output = await chunks(provider.stream('sys', history, { zaiEndpointId: 'zai-global', tools: [tool], maxOutputTokens: 9000 }));
        expect(parseNativeToolCallChunk(output[0])).toEqual({ id: 'fc1', name: 'lookup', args: { query: 'APA' } });
        expect(output[1]).toContain('"prompt_tokens":5');
        const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
        expect(payload.model).toBe('glm-5.3');
        expect(payload.max_tokens).toBe(9000);
        expect(payload.tools).toEqual([{ type: 'function', function: tool }]);
        expect(payload.messages[2]).toMatchObject({ reasoning_content: 'reason', tool_calls: [{ id: 'previous' }] });
        expect(payload.messages[3]).toMatchObject({ role: 'tool', tool_call_id: 'previous', content: 'found' });
    });

    it('sends Ollama images, schemas and tool history and emits tool calls and usage', async () => {
        vi.mocked(fetch).mockResolvedValueOnce(response(JSON.stringify({ message: { content: '', tool_calls: [{ function: { name: 'lookup', arguments: { query: 'APA' } } }] }, done: true, prompt_eval_count: 5, eval_count: 3 })));
        const provider = new OllamaProvider(undefined, 'qwen3.5:4b');
        const output = await chunks(provider.stream('sys', [{ role: 'user', content: 'describe' }], { images: [{ mimeType: 'image/png', data: 'ZmFrZQ==' }], tools: [tool], maxOutputTokens: 777, thinkingBudget: 4096, includeThoughts: false }));
        expect(parseNativeToolCallChunk(output[0])?.args).toEqual({ query: 'APA' });
        expect(output[1]).toContain('"total_tokens":8');
        const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
        expect(payload.messages[1].images).toEqual(['ZmFrZQ==']);
        expect(payload.think).toBe(true);
        expect(payload.options.num_predict).toBe(777);
        expect(payload.tools).toEqual([{ type: 'function', function: tool }]);
        vi.mocked(fetch).mockResolvedValueOnce(response('{"message":{"content":"ok"},"done":true}'));
        await provider.complete('sys', [
            { role: 'user', content: 'describe' },
            { role: 'assistant', content: '', parts: [{ functionCall: { name: 'lookup', args: { query: 'APA' } } }] },
            { role: 'user', content: '', parts: [{ functionResponse: { name: 'lookup', response: { result: 'found' } } }] },
        ], { images: [{ mimeType: 'image/png', data: 'ZmFrZQ==' }] });
        const replay = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
        expect(replay.messages[1].images).toEqual(['ZmFrZQ==']);
        expect(replay.messages[2].tool_calls[0].function.arguments).toEqual({ query: 'APA' });
        expect(replay.messages[3]).toMatchObject({ role: 'tool', tool_name: 'lookup', content: 'found' });
    });

    it('surfaces Ollama stream errors and Codex incomplete responses', async () => {
        vi.mocked(fetch).mockResolvedValueOnce(response('{"error":"out of memory"}'));
        await expect(new OllamaProvider().complete('', [{ role: 'user', content: 'hello' }])).rejects.toThrow('out of memory');
        vi.mocked(fetch).mockResolvedValueOnce(response('data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}'));
        await expect(new OpenAICodexProvider('token').complete('', [{ role: 'user', content: 'hello' }])).rejects.toThrow('max_output_tokens');
    });

    it('retains DeepSeek images and original IDs when replaying tool results', async () => {
        vi.mocked(fetch).mockResolvedValueOnce(response('data: {"choices":[{"delta":{"content":"ok"}}]}'));
        await new DeepSeekProvider('key').complete('sys', [
            { role: 'user', content: 'describe' },
            { role: 'assistant', content: 'checking', parts: [{ reasoningContent: 'reason' }, { functionCall: { id: 'fc1', name: 'lookup', args: {} } }] },
            { role: 'user', content: '', parts: [{ functionResponse: { id: 'fc1', name: 'lookup', response: { result: 'found' } } }] },
        ], { images: [{ data: 'ZmFrZQ==', mimeType: 'image/png' }], tools: [tool], toolChoice: 'none' });
        const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
        expect(payload.messages[1].content).toContainEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,ZmFrZQ==' } });
        expect(payload.messages[2]).toMatchObject({ content: 'checking', reasoning_content: 'reason', tool_calls: [{ id: 'fc1' }] });
        expect(payload.messages[3]).toMatchObject({ role: 'tool', tool_call_id: 'fc1', content: 'found' });
        expect(payload.tool_choice).toBe('none');
    });

    it('parses fragmented UTF-8, multiline SSE and final unterminated records', async () => {
        const bytes = encoder.encode('data: {\r\ndata: "text":"ñ"}\r\n\r\ndata:{"text":"final"}');
        const body = new ReadableStream<Uint8Array>({ start(controller) {
            for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
            controller.close();
        } });
        const values: string[] = [];
        for await (const value of readSseData(body)) values.push(value);
        expect(values.map(value => JSON.parse(value))).toEqual([{ text: 'ñ' }, { text: 'final' }]);
        expect(body.locked).toBe(false);
    });

    it('keeps cumulative OAuth slow_down intervals', async () => {
        vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"slow_down","interval":15}'));
        expect(await pollGitHubCopilotAccessToken('code', 10000)).toEqual({ status: 'pending', retryAfterMs: 15000 });
        vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"authorization_pending"}'));
        expect(await pollGitHubCopilotAccessToken('code', 15000)).toEqual({ status: 'pending', retryAfterMs: 15000 });
    });

    it('uses only a configured contact for Crossref', () => {
        vi.stubEnv('CROSSREF_CONTACT_EMAIL', '');
        expect(buildCrossrefRequest('https://api.crossref.org/works').url).not.toContain('mailto');
        vi.stubEnv('CROSSREF_CONTACT_EMAIL', 'editor@example.org');
        expect(new URL(buildCrossrefRequest('https://api.crossref.org/works?rows=5').url).searchParams.get('mailto')).toBe('editor@example.org');
    });
});
