import { describe, expect, it, vi, beforeEach } from 'vitest';

type Handler = (args: any) => Promise<any>;
const sdk = vi.hoisted(() => ({
    calls: [] as Array<{ messages: any[]; options: any }>,
    /** Builds the stream; receives the registered tool handlers. */
    script: (_handlers: Record<string, Handler>) => [] as any[] | Promise<any[]>,
}));

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
    tool: (name: string, description: string, shape: any, handler: Handler) => ({ name, description, shape, handler }),
    createSdkMcpServer: (options: any) => ({ type: 'sdk', name: options.name, tools: options.tools }),
    query: ({ prompt, options }: { prompt: AsyncIterable<any>; options: any }) => {
        const call = { messages: [] as any[], options };
        sdk.calls.push(call);
        const iterator = prompt[Symbol.asyncIterator]();
        const handlers = Object.fromEntries(Object.values(options.mcpServers ?? {}).flatMap((server: any) => server.tools.map((t: any) => [t.name, t.handler])));
        return {
            async *[Symbol.asyncIterator]() {
                const first = await iterator.next();
                if (!first.done) call.messages.push(first.value);
                for (const message of await sdk.script(handlers)) yield message;
            },
            close: vi.fn(),
        };
    },
}));

import { runClaudeAgentLoop, toolInputShape } from '../src/lib/chat-edit/claudeAgentLoop';
import { getAvailableToolDeclarations } from '../src/lib/chat-edit/plannerToolDeclarations';
import { withAgentSessionTools } from '../src/lib/chat-edit/agentSessionTools';

const ev = (event: any) => ({ type: 'stream_event', parent_tool_use_id: null, event });
const turn = (parts: any[], stopReason: string) => [
    ev({ type: 'message_start', message: {} }),
    ...parts,
    ev({ type: 'message_delta', delta: { stop_reason: stopReason }, usage: {} }),
    ev({ type: 'message_stop' }),
];
const text = (value: string) => ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: value } });
const success = (result: string) => ({ type: 'result', subtype: 'success', is_error: false, result, session_id: 's', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 } });

const tools = [
    { name: 'read_blocks', description: 'read', parameters: { type: 'object' as const, properties: { from: { type: 'number' }, to: { type: 'number' } } } },
    { name: 'edit_document', description: 'edit', parameters: { type: 'object' as const, properties: { ops: { type: 'array', items: { type: 'object' } } }, required: ['ops'] } },
];

function run(overrides: Partial<Parameters<typeof runClaudeAgentLoop>[0]> = {}) {
    const send = vi.fn();
    const executeTool = vi.fn(async (call: any) => call.name === 'edit_document' ? 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.' : 'Bloque 0: texto');
    const promise = runClaudeAgentLoop({
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'antes' }, { role: 'assistant', content: 'respuesta previa' }, { role: 'user', content: 'pedido actual' }],
        tools,
        send,
        executeTool,
        ...overrides,
    });
    return { promise, send, executeTool, payloads: () => send.mock.calls.map(([p]) => p) };
}

describe('runClaudeAgentLoop', () => {
    beforeEach(() => { sdk.calls.length = 0; });

    it('convierte el esquema de cada herramienta real sin perder argumentos', () => {
        for (const format of ['apa7', 'ieee830'] as const) {
            const declarations = withAgentSessionTools(getAvailableToolDeclarations({ citationStyle: 'apa7', documentFormat: format, includeSrsTemplateTool: true }));
            for (const declaration of declarations) {
                const expected = Object.keys(declaration.parameters?.properties ?? {});
                expect(Object.keys(toolInputShape(declaration.parameters)), declaration.name).toEqual(expected);
            }
        }
    });

    it('registra las herramientas como nativas y solo esas', async () => {
        sdk.script = () => [...turn([text('Hola, ¿en qué te ayudo?')], 'end_turn'), success('Hola, ¿en qué te ayudo?')];
        const { promise } = run();

        const result = await promise;

        const options = sdk.calls[0].options;
        expect(options.allowedTools).toEqual(['mcp__editor__read_blocks', 'mcp__editor__edit_document']);
        expect(options.tools).toEqual([]);
        expect(options.strictMcpConfig).toBe(true);
        expect(result.text).toBe('Hola, ¿en qué te ayudo?');
        expect(result.exitReason).toBe('completed');
    });

    it('envía el historial y el pedido actual en un solo mensaje', async () => {
        sdk.script = () => [success('ok')];
        await run().promise;

        const content = sdk.calls[0].messages[0].message.content;
        expect(content).toContain('Usuario:\nantes');
        expect(content).toContain('Asistente:\nrespuesta previa');
        expect(content.endsWith('pedido actual')).toBe(true);
    });

    it('ejecuta las herramientas con pasos visibles y pasa la nota previa a la línea de tiempo', async () => {
        sdk.script = async handlers => {
            const first = turn([text('Voy a corregir el párrafo.')], 'tool_use');
            const toolResult = await handlers.edit_document({ ops: [{ op: 'modify' }] });
            expect(toolResult.content[0].text).toContain('1/1 operaciones');
            expect(toolResult.isError).toBe(false);
            return [...first, ...turn([text('Listo, corregí el párrafo.')], 'end_turn'), success('Listo, corregí el párrafo.')];
        };
        const { promise, payloads, executeTool } = run();

        const result = await promise;

        expect(executeTool).toHaveBeenCalledWith({ name: 'edit_document', args: { ops: [{ op: 'modify' }] } });
        expect(result.toolCalls.map(call => call.name)).toEqual(['edit_document']);
        expect(result.text).toBe('Listo, corregí el párrafo.');
        expect(result.turns).toBe(2);
        const steps = payloads().map(p => p.reasoning_step).filter(Boolean);
        expect(steps.map(step => [step.phase, step.status])).toEqual([
            ['execute', 'running'], ['execute', 'completed'], ['message', 'completed'],
        ]);
        expect(steps.find(step => step.phase === 'message')?.detail).toBe('Voy a corregir el párrafo.');
        expect(payloads().some(p => p.delta_reset)).toBe(true);
    });

    it('muestra la herramienta mientras Claude la escribe y la ejecuta en la misma entrada', async () => {
        let pending: Promise<unknown> | undefined;
        sdk.script = handlers => (function* () {
            yield ev({ type: 'message_start', message: {} });
            yield ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_1', name: 'mcp__editor__edit_document', input: {} } });
            yield ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"ops":[{"op":"modify"}' } });
            yield ev({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: {} });
            yield ev({ type: 'message_stop' });
            pending = handlers.edit_document({ ops: [{ op: 'modify' }] });
            yield* turn([text('Listo.')], 'end_turn');
            yield success('Listo.');
        })() as any;
        const { promise, payloads } = run();

        await promise;
        await pending;

        const steps = payloads().map(p => p.reasoning_step).filter(Boolean);
        expect(new Set(steps.map(step => step.stepIndex)).size).toBe(1);
        // The delta lands inside the throttle window of the first report.
        expect(steps.map(step => [step.status, step.detail.replace(/ · \d+ ms$/, '')])).toEqual([
            ['running', 'redactando cambios…'],
            ['running', '1 op · modify'],
            ['completed', '1 op · modify'],
        ]);
    });

    it('marca como error una herramienta que falla y lo informa a Claude', async () => {
        let toolResult: any;
        sdk.script = async handlers => {
            toolResult = await handlers.edit_document({ ops: [] });
            return [success('No pude aplicar el cambio.')];
        };
        const { promise } = run({ executeTool: vi.fn(async () => 'Error: ops vacías') });

        const result = await promise;

        expect(toolResult.isError).toBe(true);
        expect(result.unresolvedEditWarnings[0]).toContain('ops vacías');
    });

    it('informa el uso como suscripción', async () => {
        sdk.script = () => [{ type: 'system', subtype: 'init', model: 'claude-sonnet-5' }, success('ok')];
        const { promise, payloads } = run();
        await promise;

        expect(payloads().find(p => p.cost_info)?.cost_info).toMatchObject({ model: 'claude-sonnet-5', billing: 'subscription', totalCost: 0, inputTokens: 110 });
    });

    it('trata el límite de turnos como ejecución incompleta y propaga otros errores', async () => {
        sdk.script = () => [...turn([text('Avance parcial.')], 'end_turn'), { type: 'result', subtype: 'error_max_turns', is_error: true, errors: [], usage: {} }];
        const limited = await run().promise;
        expect(limited.exitReason).toBe('turn_limit');
        expect(limited.text).toBe('Avance parcial.');

        sdk.script = () => [{ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['No has iniciado sesión'], usage: {} }];
        await expect(run().promise).rejects.toThrow('No has iniciado sesión');
    });
});
