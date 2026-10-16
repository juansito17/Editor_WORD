import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenAICodexProvider } from '../llm/providers/openai-codex';
import { CODEX_REASONING_ITEM_CHUNK_PREFIX } from '../llm/providers/codex/agent-transport';
import { discoverCodexModels } from '../llm/providers/codex/models';
import { clearCodexAuthFileCredentials } from '../llm/providers/codex/credentials';
import { buildResponsesInput } from '../llm/responsesInput';
import { runAgentLoop } from '../chat-edit/agentLoop';
import { sendChatEditStreamError } from '../chat-edit/streamErrorHandling';

function sseResponse(events: string[]) {
    const body = new ReadableStream({
        start(controller) {
            for (const event of events) controller.enqueue(new TextEncoder().encode(`data: ${event}\n`));
            controller.close();
        },
    });
    return { ok: true, status: 200, body, text: async () => '' };
}

function errorResponse(status: number, payload: unknown) {
    return { ok: false, status, body: null, text: async () => JSON.stringify(payload) };
}

const reasoningDone = '{"type":"response.output_item.done","item":{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"gAAA-secret"}}';

describe('Codex en el agente', () => {
    const originalEnv = { ...process.env };
    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn());
        process.env = { ...originalEnv };
    });
    afterEach(() => {
        vi.restoreAllMocks();
        clearCodexAuthFileCredentials();
        process.env = { ...originalEnv };
    });

    it('emite el razonamiento cifrado solo cuando el agente lo pide', async () => {
        (global.fetch as any).mockImplementation(() => Promise.resolve(sseResponse([reasoningDone, '{"type":"response.output_text.delta","delta":"ok"}', '[DONE]'])));
        const provider = new OpenAICodexProvider('token-test');

        const plain: string[] = [];
        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'x' }])) plain.push(chunk);
        expect(plain.some(chunk => chunk.startsWith(CODEX_REASONING_ITEM_CHUNK_PREFIX))).toBe(false);

        const agent: string[] = [];
        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'x' }], { emitReasoningItems: true })) agent.push(chunk);
        const item = agent.find(chunk => chunk.startsWith(CODEX_REASONING_ITEM_CHUNK_PREFIX));
        expect(JSON.parse(item!.slice(CODEX_REASONING_ITEM_CHUNK_PREFIX.length))).toEqual({ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'gAAA-secret' });
    });

    it('el agente devuelve ese razonamiento antes de la llamada a la herramienta en el siguiente paso', async () => {
        const inputs: any[] = [];
        let turn = 0;
        (global.fetch as any).mockImplementation((_url: string, init: any) => {
            inputs.push(JSON.parse(init.body).input);
            turn++;
            return Promise.resolve(sseResponse(turn === 1
                ? [reasoningDone, '{"type":"response.output_item.done","item":{"type":"function_call","name":"read_blocks","call_id":"call_1","arguments":"{\\"from\\":0}"}}', '[DONE]']
                : ['{"type":"response.output_text.delta","delta":"Listo."}', '[DONE]']));
        });

        const result = await runAgentLoop({
            systemPrompt: 'sys',
            messages: [{ role: 'user', content: 'lee el bloque 0' }],
            tools: [{ name: 'read_blocks', description: 'read', parameters: { type: 'object', properties: { from: { type: 'number' } } } }],
            llmProvider: new OpenAICodexProvider('token-test'),
            llmOptions: {},
            send: vi.fn(),
            executeTool: vi.fn(async () => 'Bloque 0: texto'),
        });

        expect(result.text).toBe('Listo.');
        const secondInput = inputs[1];
        const reasoningIndex = secondInput.findIndex((item: any) => item.type === 'reasoning');
        const callIndex = secondInput.findIndex((item: any) => item.type === 'function_call');
        expect(secondInput[reasoningIndex]).toMatchObject({ encrypted_content: 'gAAA-secret' });
        expect(reasoningIndex).toBeGreaterThanOrEqual(0);
        expect(reasoningIndex).toBeLessThan(callIndex);
    });

    it('buildResponsesInput reenvía los elementos opacos tal cual', () => {
        const item = { type: 'reasoning', id: 'rs_9', summary: [], encrypted_content: 'enc' };
        const input = buildResponsesInput('', [{ role: 'assistant', content: '', parts: [{ responsesItem: item }, { functionCall: { id: 'c1', name: 'x', args: {} } }] }]);
        expect(input[0]).toEqual(item);
        expect(input[1]).toMatchObject({ type: 'function_call', call_id: 'c1' });
    });

    it('buildResponsesInput reenvía la nota del asistente entre su razonamiento y sus llamadas', () => {
        const item = { type: 'reasoning', id: 'rs_9', summary: [], encrypted_content: 'enc' };
        const input = buildResponsesInput('', [{ role: 'assistant', content: 'Reviso la carpeta.', parts: [{ responsesItem: item }, { functionCall: { id: 'c1', name: 'x', args: {} } }, { functionCall: { id: 'c2', name: 'y', args: {} } }] }]);
        expect(input).toHaveLength(4);
        expect(input[0]).toEqual(item);
        expect(input[1]).toEqual({ role: 'assistant', content: [{ type: 'output_text', text: 'Reviso la carpeta.' }] });
        expect(input[2]).toMatchObject({ type: 'function_call', call_id: 'c1' });
    });

    it('no reintenta cuando se agota el límite de uso del plan y lo informa sin reintento automático', async () => {
        const resetsAt = Math.round(Date.now() / 1000) + 45 * 60;
        (global.fetch as any).mockResolvedValue(errorResponse(429, { error: { code: 'usage_limit_reached', plan_type: 'PLUS', resets_at: resetsAt } }));
        const provider = new OpenAICodexProvider('token-test');

        const error: any = await provider.complete('sys', [{ role: 'user', content: 'x' }]).catch(e => e);

        expect((global.fetch as any).mock.calls).toHaveLength(1);
        expect(error.usageLimit).toBe(true);
        expect(error.message).toMatch(/Límite de uso de ChatGPT alcanzado \(plan plus\)\. Inténtalo de nuevo en ~4[45] min\./);
        const send = vi.fn();
        await sendChatEditStreamError({ error, send });
        expect(send).toHaveBeenCalledWith({ error: error.message });
    });

    it('si el plan no admite el modelo elegido, usa el primero que sí ofrece la cuenta', async () => {
        const bodies: any[] = [];
        (global.fetch as any).mockImplementation((url: string, init: any) => {
            if (url.includes('/models?client_version=')) {
                return Promise.resolve({ ok: true, json: async () => ({ models: [
                    { slug: 'gpt-reserve', visibility: 'hide', priority: 0 },
                    { slug: 'gpt-5.6-sol', visibility: 'list', priority: 5, display_name: 'GPT-5.6-Sol' },
                ] }) });
            }
            bodies.push(JSON.parse(init.body));
            return Promise.resolve(bodies.length === 1
                ? errorResponse(400, { detail: "The 'gpt-6-sol' model is not supported when using Codex with a ChatGPT account." })
                : sseResponse(['{"type":"response.output_text.delta","delta":"ok"}', '[DONE]']));
        });

        const result = await new OpenAICodexProvider('token-fallback', 'gpt-6-sol').complete('sys', [{ role: 'user', content: 'x' }]);

        expect(result).toBe('ok');
        expect(bodies.map(body => body.model)).toEqual(['gpt-6-sol', 'gpt-5.6-sol']);
    });

    it('lee el catálogo de la cuenta (slug, visibilidad y nombre visible)', async () => {
        const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ models: [
            { slug: 'gpt-5.5', visibility: 'list', priority: 9, display_name: 'GPT-5.5', context_window: 272000, input_modalities: ['text', 'image'] },
            { slug: 'codex-auto-review', visibility: 'hide', priority: 1 },
            { slug: 'gpt-5.6-sol', visibility: 'list', priority: 5, display_name: 'GPT-5.6-Sol' },
        ] }) })) as any;

        const models = await discoverCodexModels({ token: 'token-catalog', accountId: 'acct', fetchImpl, cacheTtlMs: 0 });

        expect(models.map(model => [model.id, model.label])).toEqual([['gpt-5.6-sol', 'GPT-5.6-Sol'], ['gpt-5.5', 'GPT-5.5']]);
        expect(models[1].contextWindow).toBe(272000);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toContain('/models?client_version=');
        expect(init.headers['ChatGPT-Account-Id']).toBe('acct');
    });
});
