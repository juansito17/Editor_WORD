import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createProvider } from '../src/lib/llm/factory';
import { prepareMediaMessages, readAttachmentFragment } from '../src/lib/media/messages';
import { saveMedia, readMedia } from '../src/lib/media/store';
import { getModelCapabilities, setDiscoveredModelCapabilities } from '../src/lib/llm/capabilities';
import { discoverModelCatalog, discoverOllamaCapabilities, isChatModelId } from '../src/lib/llm/catalogDiscovery';
import { toCreateProviderConfig } from '../src/lib/chat-edit/providerGeneration';
import { buildCompatibleMessages } from '../src/lib/llm/toolPayloads';
import { streamCopilotMessages } from '../src/lib/githubCopilot';
import { buildOpenAIInput, buildAnthropicMessages, OfficialApiProvider } from '../src/lib/llm/providers/official-api';
import { GET as getFile, POST as upload } from '../src/app/api/media/route';
import { preflightChatMedia } from '../src/lib/media/preflight';
import { GeminiInteractionsProvider } from '../src/lib/llm/providers/gemini-interactions';
import { generateApaDocxBuffer } from '../src/lib/docxGenerator';
import type { LLMMessage } from '../src/lib/llm/types';
import { runReferenceCorrectionWithAi } from '../src/lib/referenceAiTools';
import { runCitationCorrectionWithAi } from '../src/lib/citationAiTools';

export const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
function sse(events: unknown[]) { return new Response(events.map(event => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } }); }
async function chunks(stream: AsyncGenerator<string>) { const result = []; for await (const item of stream) result.push(item); return result; }
let dir: string;
// saveMedia loads the DOCX readers on first use; loading them here keeps that cold start
// (slow while the whole suite runs in parallel) out of the 15 s test timeout.
beforeAll(() => Promise.all([import('../src/lib/media/docxMarkdown'), import('mammoth')]));
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-multimodal-')); vi.stubEnv('APA_EDITOR_STATE_DIR', dir); });
afterEach(async () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); await fs.rm(dir, { recursive: true, force: true }); });

describe('persistent attachments and transport restrictions', () => {
    it('retains original image/PDF turns across tool results and further questions', async () => {
        const image = await saveMedia(Buffer.from(PNG, 'base64'), 'history.png', 'image/png');
        const pdf = await saveMedia(Buffer.from('%PDF-1.7\nmock'), 'study.pdf', 'application/pdf');
        const history: LLMMessage[] = [{ role: 'user', content: 'Analiza', attachments: [image, pdf] }, { role: 'assistant', content: '', parts: [{ functionCall: { id: 'call-1', name: 'read', args: {} } }] }, { role: 'user', content: '', parts: [{ functionResponse: { id: 'call-1', name: 'read', response: { result: 'ok' } } }] }, { role: 'user', content: 'Continúa' }];
        const prepared = await prepareMediaMessages(history, 'openai-api', 'gpt-6.1-sol');
        expect(prepared[0].attachments?.map(file => file.data)).toEqual([PNG, Buffer.from('%PDF-1.7\nmock').toString('base64')]);
        expect(prepared[3].attachments).toEqual([]);
        expect(buildOpenAIInput('system', prepared)).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'function_call_output', call_id: 'call-1' }), expect.objectContaining({ role: 'user', content: expect.arrayContaining([expect.objectContaining({ type: 'input_image' }), expect.objectContaining({ type: 'input_file' })]) })]));
        expect(buildAnthropicMessages(prepared)[0].content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'image' }), expect.objectContaining({ type: 'document' })]));
        const compatible = buildCompatibleMessages('', [{ ...prepared[0], attachments: [prepared[0].attachments![0]] }, ...prepared.slice(1)]);
        expect(compatible[0].content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'image_url' })]));
        expect(compatible[2]).toMatchObject({ role: 'tool', tool_call_id: 'call-1', content: 'ok' });
    });
    it('indexes full long text and provides the final fragment without truncation', async () => {
        const text = 'x'.repeat(25000) + 'FINAL UNIQUE';
        const file = await saveMedia(Buffer.from(text), 'research.txt', 'text/plain');
        const prepared = await prepareMediaMessages([{ role: 'user', content: '', attachments: [file] }], 'zai', 'glm-5.3');
        expect(prepared[0].content).toContain('25012 caracteres; 3 fragmentos');
        expect(prepared[0].content).toContain('read_attachment');
        expect((await readAttachmentFragment(file.id, 3))).toMatchObject({ totalCharacters: text.length, fragments: 3, endCharacter: text.length, text: text.slice(24000) });
        await expect(readAttachmentFragment(file.id, 4)).rejects.toThrow('Fragmento inválido');
    });
    it('extracts DOCX locally and retains text from the final paragraph', async () => {
        const bytes = await generateApaDocxBuffer([{ type: 'Paragraph', text: 'a'.repeat(9000) }, { type: 'Paragraph', text: 'LAST DOCX PARAGRAPH' }]);
        const file = await saveMedia(bytes, 'source.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        expect(file.extractedText).toContain('LAST DOCX PARAGRAPH');
        const prepared = await prepareMediaMessages([{ role: 'user', content: 'Read', attachments: [file] }], 'deepseek', 'deepseek-v4-pro');
        expect(prepared[0].content).toContain('LAST DOCX PARAGRAPH');
    });
    it('rejects incompatible inputs before calling a provider and leaves refs recoverable', async () => {
        const file = await saveMedia(Buffer.from('RIFFxxxxWAVE'), 'voice.wav', 'audio/wav');
        const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
        await expect(preflightChatMedia({ provider: 'openai-codex', codexModel: 'gpt-6-sol', attachments: [file] })).rejects.toThrow('manualmente');
        expect(fetch).not.toHaveBeenCalled();
        expect((await readMedia(file.id)).attachment.id).toBe(file.id);
        expect(getModelCapabilities('gemini-api', 'gemini-3.8-flash').input).toEqual(['text', 'image', 'pdf', 'audio', 'video']);
        await expect(preflightChatMedia({ provider: 'zai', zaiModels: ['glm-5.3-flashx'], zaiEndpointId: 'zai-coding-global' })).rejects.toThrow('Coding');
    });
    it('accepts browser text files with missing MIME and rejects disguised binaries', async () => {
        const form = new FormData(); form.set('file', new File(['all text'], 'notes.md'));
        const response = await upload(new Request('http://local/api/media', { method: 'POST', body: form }));
        expect(response.status).toBe(201);
        expect((await response.json()).attachment).toMatchObject({ kind: 'text', mimeType: 'text/markdown' });
        await expect(saveMedia(Buffer.from('bad'), 'image.png', 'image/png')).rejects.toMatchObject({ status: 415 });
    });
    it('returns ranges for media playback and a usable download', async () => {
        const file = await saveMedia(Buffer.from('RIFFxxxxWAVEabcd'), 'voice.wav', 'audio/wav');
        const partial = await getFile(new Request(`http://local/api/media?id=${file.id}`, { headers: { Range: 'bytes=2-5' } }));
        expect(partial.status).toBe(206); expect(partial.headers.get('content-range')).toBe('bytes 2-5/16'); expect(await partial.text()).toBe('FFxx');
        const download = await getFile(new Request(`http://local/api/media?id=${file.id}&download=1`));
        expect(download.headers.get('content-disposition')).toContain('attachment');
        expect((await getFile(new Request(`http://local/api/media?id=${file.id}`, { headers: { Range: 'bytes=100-' } }))).status).toBe(416);
    });
});

describe('models, native tools and isolated credentials', () => {
    it('replays signed Claude turns only with their original system, tools and history', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(sse([
            { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Progress' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed-opaque' } },
            { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'claude-call', name: 'read', input: {} } },
            { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"id":"file"}' } },
            { type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' },
        ])).mockImplementation(() => Promise.resolve(sse([{ type: 'message_stop' }]))); vi.stubGlobal('fetch', fetch);
        const provider = new OfficialApiProvider('anthropic-api', 'claude-own', 'claude-sonnet-5-5');
        const options = { tools: [{ name: 'read', parameters: { type: 'object' } }], thinkingBudget: 8192 };
        const history: LLMMessage[] = [{ role: 'user', content: 'Read file' }];
        await provider.complete('sys', history, options);
        history.push({ role: 'assistant', content: '', parts: [{ functionCall: { id: 'claude-call', name: 'read', args: { id: 'file' } } }] }, { role: 'user', content: '', parts: [{ functionResponse: { id: 'claude-call', name: 'read', response: { result: 'found' } } }] });
        await provider.complete('sys', history, options);
        const body = JSON.parse(fetch.mock.calls[1][1].body);
        expect(body).toMatchObject({ thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'medium' } });
        expect(body.messages[1].content).toEqual([{ type: 'thinking', thinking: 'Progress', signature: 'signed-opaque' }, { type: 'tool_use', id: 'claude-call', name: 'read', input: { id: 'file' } }]);
        await provider.complete('changed system', history, options);
        expect(JSON.parse(fetch.mock.calls[2][1].body).messages[1].content.some((block: any) => block.type === 'thinking')).toBe(false);
        expect(getModelCapabilities('anthropic-api', 'claude-sonnet-5-5')).toMatchObject({ maxOutputTokens: 128000, contextWindowTokens: 1000000 });
    });
    it('assigns matching Claude IDs to legacy calls and preserves independent review credentials', async () => {
        const messages = buildAnthropicMessages([{ role: 'assistant', content: '', parts: [{ functionCall: { name: 'read', args: {} } }] }, { role: 'user', content: '', parts: [{ functionResponse: { name: 'read', response: { result: 'ok' } } }] }]);
        expect((messages[1].content[0] as any).tool_use_id).toBe((messages[0].content[0] as any).id);
        const fetch = vi.fn().mockImplementation(() => Promise.resolve(sse([{ type: 'response.output_text.delta', delta: '{"explanation":"Reviewed","updates":[]}' }, { type: 'response.completed', response: { output: [] } }]))); vi.stubGlobal('fetch', fetch);
        const config = { provider: 'openai-api', apiKey: 'wrong-chat-key', openaiApiKey: 'official-review-key', apiModel: 'gpt-6.1-sol', blocks: [{ type: 'Paragraph', text: 'Author (2020).' }, { type: 'Reference', text: 'Author. (2020). Book.' }] };
        await runReferenceCorrectionWithAi(config); await runCitationCorrectionWithAi(config);
        expect(fetch).toHaveBeenCalledTimes(2);
        for (const call of fetch.mock.calls) { expect(call[0]).toBe('https://api.openai.com/v1/responses'); expect(call[1].headers.Authorization).toBe('Bearer official-review-key'); expect(JSON.parse(call[1].body).model).toBe('gpt-6.1-sol'); }
    });
    it('maps reasoning budgets to supported OpenAI effort values and propagates Claude refusals', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(sse([{ type: 'response.completed', response: { output: [] } }])).mockResolvedValueOnce(sse([{ type: 'message_delta', delta: { stop_reason: 'refusal' } }, { type: 'message_stop' }])); vi.stubGlobal('fetch', fetch);
        await new OfficialApiProvider('openai-api', 'own').complete('sys', [{ role: 'user', content: 'Hi' }], { thinkingBudget: 0 });
        expect(JSON.parse(fetch.mock.calls[0][1].body).reasoning.effort).toBe('low');
        await expect(new OfficialApiProvider('anthropic-api', 'own').complete('sys', [{ role: 'user', content: 'Hi' }])).rejects.toThrow('refusal');
    });
    it('preserves Z.ai model and endpoint all the way to the native tool request', async () => {
        const config = toCreateProviderConfig({ provider: 'zai', apiKey: 'zai-chat', zaiModels: ['glm-5.3-flash'], zaiEndpointId: 'zai-cn', fallbackModels: ['gemini-3.8-flash'], cliFallbackToApiEnabled: false });
        const fetch = vi.fn().mockResolvedValue(sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }])); vi.stubGlobal('fetch', fetch);
        await createProvider(config).complete('system', [{ role: 'user', content: 'hi' }], { tools: [{ name: 'read', parameters: { type: 'object' } }] });
        expect(fetch.mock.calls[0][0]).toBe('https://open.bigmodel.cn/api/paas/v4/chat/completions');
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ model: 'glm-5.3-flash', tools: [{ type: 'function', function: { name: 'read' } }] });
        expect(fetch).toHaveBeenCalledTimes(1);
    });
    it('uses discovered Ollama capabilities per model and endpoint', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ capabilities: ['completion', 'tools', 'vision'] })));
        await discoverOllamaCapabilities('custom-native', 'http://localhost:11434/');
        expect(getModelCapabilities('ollama', 'custom-native', 'http://localhost:11434')).toMatchObject({ toolMode: 'native', input: ['text', 'image'] });
        setDiscoveredModelCapabilities('ollama', 'custom-native', 'http://localhost:11435', { ...getModelCapabilities('ollama', 'custom-native'), input: ['text'], toolMode: 'text' });
        expect(getModelCapabilities('ollama', 'custom-native', 'http://localhost:11435').toolMode).toBe('text');
    });
    it('partitions authenticated catalogs by account and excludes specialist models', async () => {
        const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ data: [{ id: 'gpt-6.1-sol' }, { id: 'gpt-image-2.5-flare' }, { id: 'gpt-transcribe' }] }))); vi.stubGlobal('fetch', fetch);
        const first = await discoverModelCatalog('openai-api', { openaiApiKey: 'account-a' });
        await discoverModelCatalog('openai-api', { openaiApiKey: 'account-a' });
        await discoverModelCatalog('openai-api', { openaiApiKey: 'account-b' });
        expect(fetch).toHaveBeenCalledTimes(2); expect(first.models.map(item => item.id)).toEqual(['gpt-6.1-sol']);
        expect(first).toMatchObject({ source: 'authenticated', documentedAt: '2026-10-02' });
        expect(isChatModelId('gemini-omni-1.1-flash')).toBe(false);
        expect((await discoverModelCatalog('zai')).models.every(item => item.availability === 'pending')).toBe(true);
    });
    it('never sends another provider key to the Gemini catalog', async () => {
        vi.stubEnv('GEMINI_API_KEY', ''); const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
        expect((await discoverModelCatalog('gemini-api', { openaiApiKey: 'openai-secret', anthropicApiKey: 'claude-secret' })).source).toBe('static');
        expect(fetch).not.toHaveBeenCalled();
    });
    it('streams fragmented Copilot calls, images and tool history without flattening', async () => {
        const fetch = vi.fn().mockImplementation((url: string) => Promise.resolve(url.includes('copilot_internal') ? Response.json({ token: 'copilot-token', expires_at: Math.floor(Date.now()/1000)+3600 }) : sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-x', function: { name: 'read', arguments: '{"id":' } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"file"}' } }] }, finish_reason: 'tool_calls' }] }]))); vi.stubGlobal('fetch', fetch);
        const messages = buildCompatibleMessages('system', [{ role: 'user', content: 'image', attachments: [{ id: '', kind: 'image', name: 'image', mimeType: 'image/png', size: 1, data: PNG }] }, { role: 'assistant', content: '', parts: [{ functionCall: { id: 'old', name: 'read', args: {} } }] }, { role: 'user', content: '', parts: [{ functionResponse: { id: 'old', name: 'read', response: { result: 'found' } } }] }]);
        const output = await chunks(streamCopilotMessages({ githubToken: 'fake-copilot-multimodal', model: 'gpt-6.1-sol', messages, tools: [{ type: 'function', function: { name: 'read' } }] }));
        expect(JSON.parse(output[0].slice(11))).toMatchObject({ id: 'call-x', name: 'read', args: '{"id":"file"}' });
        const body = JSON.parse(fetch.mock.calls.at(-1)![1].body); expect(body.messages).toEqual(messages); expect(body.tools[0].function.name).toBe('read');
    });
    it('propagates malformed/truncated streams and uses the official service credential', async () => {
        const fetch = vi.fn().mockResolvedValue(sse([{ type: 'response.output_text.delta', delta: 'partial' }, { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }])); vi.stubGlobal('fetch', fetch);
        await expect(new OfficialApiProvider('openai-api', 'openai-chat').complete('sys', [{ role: 'user', content: 'hi' }])).rejects.toThrow('max_output_tokens');
        expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer openai-chat');
    });
    it('combines native Gemini search, citations and fragmented custom calls across rounds', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(sse([
            { event_type: 'interaction.created', interaction: { id: 'interaction-1', status: 'in_progress' } },
            { event_type: 'step.start', index: 0, step: { type: 'function_call', id: 'lookup-1', name: 'read' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'arguments', partial_arguments: '{"id":"file"}' } },
            { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'A result', annotations: [{ type: 'url_citation', url: 'https://example.org/source', title: 'Source' }] } },
            { event_type: 'interaction.completed', interaction: { id: 'interaction-1', status: 'requires_action' } },
        ])).mockResolvedValueOnce(sse([{ event_type: 'interaction.completed', interaction: { id: 'interaction-2', status: 'completed' } }])); vi.stubGlobal('fetch', fetch);
        const provider = new GeminiInteractionsProvider('gemini-chat', 'gemini-3.8-flash'); const onEvent = vi.fn();
        const messages: LLMMessage[] = [{ role: 'user', content: 'Research' }];
        const result = await chunks(provider.stream('sys', messages, { tools: [{ name: 'read' }], onEvent }));
        expect(JSON.parse(result.at(-1)!.slice(11))).toMatchObject({ id: 'lookup-1', name: 'read', args: '{"id":"file"}' });
        expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'sources', sources: [{ title: 'Source', uri: 'https://example.org/source' }] }));
        const firstBody = JSON.parse(fetch.mock.calls[0][1].body); expect(firstBody.tools.map((tool: any) => tool.type)).toEqual(['google_search', 'function']);
        messages.push({ role: 'assistant', content: '', parts: [{ functionCall: { id: 'lookup-1', name: 'read', args: {} } }] }, { role: 'user', content: '', parts: [{ functionResponse: { id: 'lookup-1', name: 'read', response: { result: 'Complete fragment' } } }] });
        await chunks(provider.stream('sys', messages));
        const secondBody = JSON.parse(fetch.mock.calls[1][1].body); expect(secondBody.previous_interaction_id).toBe('interaction-1'); expect(secondBody.input).toEqual([expect.objectContaining({ type: 'function_result', call_id: 'lookup-1' })]);
    });
    it('replays encrypted OpenAI reasoning with the corresponding tool call', async () => {
        const reasoning = { type: 'reasoning', id: 'r1', encrypted_content: 'opaque' };
        const fetch = vi.fn().mockResolvedValueOnce(sse([{ type: 'response.completed', response: { output: [reasoning, { type: 'function_call', call_id: 'call-1' }] } }])).mockResolvedValueOnce(sse([{ type: 'response.completed', response: { output: [] } }])); vi.stubGlobal('fetch', fetch);
        const provider = new OfficialApiProvider('openai-api', 'own-key');
        await provider.complete('sys', [{ role: 'user', content: 'read' }]);
        await provider.complete('sys', [{ role: 'user', content: 'read' }, { role: 'assistant', content: '', parts: [{ functionCall: { id: 'call-1', name: 'read', args: {} } }] }, { role: 'user', content: '', parts: [{ functionResponse: { id: 'call-1', name: 'read', response: { result: 'found' } } }] }]);
        const input = JSON.parse(fetch.mock.calls[1][1].body).input; const index = input.findIndex((item: any) => item.type === 'function_call');
        expect(input[index-1]).toEqual(reasoning);
    });
});
