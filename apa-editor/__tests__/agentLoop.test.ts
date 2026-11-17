import { describe, expect, it, vi } from 'vitest';
import { runAgentLoop, type AgentLoopParams } from '../src/lib/chat-edit/agentLoop';
import type { LLMMessage } from '../src/lib/llm';
import type { ToolDeclaration } from '../src/lib/chat-edit/plannerToolDeclarations';

const toolCall = (name: string, args: Record<string, unknown> = {}) => '\x00TOOL_CALL\x00' + JSON.stringify({ name, args });

/** A provider that plays one scripted turn per call and records what it was sent. */
function scriptedProvider(turns: Array<string[] | ((options: any) => string[])>) {
    const calls: Array<{ messages: LLMMessage[]; options: any }> = [];
    return {
        calls,
        provider: {
            async *stream(_system: string, messages: LLMMessage[], options: any) {
                calls.push({ messages: [...messages], options });
                const turn = turns[Math.min(calls.length - 1, turns.length - 1)];
                for (const chunk of typeof turn === 'function' ? turn(options) : turn) yield chunk;
            },
            complete: vi.fn(),
        },
    };
}

const tools: ToolDeclaration[] = [
    { name: 'read_blocks', description: 'read', parameters: { type: 'object', properties: {} } },
    { name: 'edit_document', description: 'edit', parameters: { type: 'object', properties: {} } },
];

function run(overrides: Partial<AgentLoopParams> & Pick<AgentLoopParams, 'llmProvider'>) {
    return runAgentLoop({
        systemPrompt: 'system',
        messages: [{ role: 'user', content: 'pedido' }],
        tools,
        llmOptions: {},
        send: vi.fn(),
        executeTool: vi.fn(async () => 'ok'),
        mode: 'native',
        ...overrides,
    });
}

const sentPayloads = (send: ReturnType<typeof vi.fn>) => send.mock.calls.map(([payload]) => payload);

describe('runAgentLoop', () => {
    it('answers a greeting in one turn, streaming the text and without steps', async () => {
        const { provider, calls } = scriptedProvider([['¡Hola! ', '¿En qué te ayudo con tu documento?']]);
        const send = vi.fn();

        const result = await run({ llmProvider: provider as any, send });

        expect(calls).toHaveLength(1);
        expect(result.exitReason).toBe('completed');
        expect(result.turns).toBe(1);
        expect(result.text).toBe('¡Hola! ¿En qué te ayudo con tu documento?');
        const payloads = sentPayloads(send);
        expect(payloads.filter(p => p.delta).map(p => p.delta).join('')).toBe('¡Hola! ¿En qué te ayudo con tu documento?');
        expect(payloads.some(p => p.reasoning_step)).toBe(false);
    });

    it('runs tools, returns their results to the model and finishes with its answer', async () => {
        const { provider, calls } = scriptedProvider([
            [toolCall('read_blocks', { from: 0, to: 2 })],
            [toolCall('edit_document', { ops: [{ op: 'patch_text' }] })],
            ['Corregí el párrafo 1.'],
        ]);
        const executeTool = vi.fn(async (call: any) => call.name === 'read_blocks' ? 'Bloque 0: texto' : 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.');
        const send = vi.fn();

        const result = await run({ llmProvider: provider as any, executeTool, send });

        expect(executeTool.mock.calls.map(([call]) => call.name)).toEqual(['read_blocks', 'edit_document']);
        expect(result.text).toBe('Corregí el párrafo 1.');
        expect(result.turns).toBe(3);
        expect(result.unresolvedEditWarnings).toEqual([]);
        // The third turn sees both tool results.
        const responses = calls[2].messages.flatMap(message => (message.parts ?? []) as any[]).filter(part => part.functionResponse);
        expect(responses.map(part => part.functionResponse.response.result)).toEqual(['Bloque 0: texto', 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.']);
        // Each tool is one timeline entry: running, then completed.
        const steps = sentPayloads(send).map(p => p.reasoning_step).filter(Boolean);
        expect(steps.map(step => [step.toolName, step.status])).toEqual([
            ['read_blocks', 'running'], ['read_blocks', 'completed'],
            ['edit_document', 'running'], ['edit_document', 'completed'],
        ]);
        expect(steps.some(step => /Ronda/.test(step.label))).toBe(false);
    });

    it('never injects pressure messages between turns', async () => {
        const { provider, calls } = scriptedProvider([
            [toolCall('read_blocks')], [toolCall('read_blocks')], [toolCall('read_blocks')],
            [toolCall('read_blocks')], [toolCall('read_blocks')], [toolCall('read_blocks')],
            ['Leí todo el documento; no hace falta cambiar nada.'],
        ]);

        const result = await run({ llmProvider: provider as any });

        expect(result.text).toContain('no hace falta cambiar nada');
        const injected = calls.at(-1)!.messages.filter(message => message.role === 'user' && !message.parts);
        expect(injected.map(message => message.content)).toEqual(['pedido']);
    });

    it('gives each repeated tool call in a turn its own step', async () => {
        const { provider } = scriptedProvider([
            [toolCall('read_blocks', { from: 0, to: 5 }), toolCall('read_blocks', { from: 10, to: 15 })],
            ['Listo.'],
        ]);
        const send = vi.fn();

        await run({ llmProvider: provider as any, send, executeTool: vi.fn(async (call: any) => `Leidos ${call.args.from}`) });

        const completed = sentPayloads(send).map(p => p.reasoning_step).filter(step => step?.status === 'completed');
        expect(completed).toHaveLength(2);
        expect(new Set(completed.map(step => step.stepIndex)).size).toBe(2);
    });

    it('moves prose written before tool calls into the timeline', async () => {
        const { provider } = scriptedProvider([
            ['Voy a revisar las referencias primero.', toolCall('read_blocks')],
            ['Las referencias están bien.'],
        ]);
        const send = vi.fn();

        const result = await run({ llmProvider: provider as any, send });

        const payloads = sentPayloads(send);
        const note = payloads.map(p => p.reasoning_step).find(step => step?.phase === 'message');
        expect(note?.detail).toBe('Voy a revisar las referencias primero.');
        expect(payloads.some(p => p.delta_reset)).toBe(true);
        expect(result.text).toBe('Las referencias están bien.');
    });

    it('returns the note to the model with its tool calls, so it does not announce it again', async () => {
        const { provider, calls } = scriptedProvider([
            ['Voy a revisar las referencias primero.', toolCall('read_blocks')],
            ['Las referencias están bien.'],
        ]);

        await run({ llmProvider: provider as any });

        const callTurn = calls[1].messages.find(message => message.role === 'assistant' && (message.parts as any[] | undefined)?.some(part => part.functionCall));
        expect(callTurn?.content).toBe('Voy a revisar las referencias primero.');
    });

    it('clears the answer area as soon as a tool call starts being written', async () => {
        const draft = (ops: number) => '\x00TOOL_DRAFT\x00' + JSON.stringify({ key: 'c1', name: 'edit_document', chars: ops * 100, ops });
        const { provider } = scriptedProvider([
            ['Eliminaré las tablas repetidas.', draft(2), draft(6), toolCall('edit_document', { ops: [] })],
            ['Eliminé las tablas repetidas.'],
        ]);
        const send = vi.fn();

        await run({ llmProvider: provider as any, send });

        const payloads = sentPayloads(send);
        const firstDraft = payloads.findIndex(p => p.reasoning_step?.toolName === 'edit_document');
        const reset = payloads.findIndex(p => p.delta_reset);
        expect(reset).toBeGreaterThan(-1);
        expect(reset).toBeLessThan(firstDraft);
        const notes = payloads.map(p => p.reasoning_step).filter(step => step?.phase === 'message');
        expect(notes).toHaveLength(1);
        expect(notes[0].stepIndex).toBeLessThan(payloads[firstDraft].reasoning_step.stepIndex);
        expect(payloads.filter(p => p.delta_reset)).toHaveLength(1);
    });

    it('keeps working when progress events cannot be delivered', async () => {
        const { provider } = scriptedProvider([[toolCall('edit_document')], ['Hecho.']]);
        const send = vi.fn()
            .mockImplementationOnce(() => { throw new Error('client disconnected'); })
            .mockRejectedValueOnce(new Error('stream closed'))
            .mockResolvedValue(undefined);
        const executeTool = vi.fn(async () => 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.');

        const result = await run({ llmProvider: provider as any, send, executeTool });

        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(result.text).toBe('Hecho.');
    });

    it('executes textual tool calls in text mode and does not stream them', async () => {
        const { provider } = scriptedProvider([
            ['<|tool_call|>' + JSON.stringify({ name: 'edit_document', args: { ops: [{ op: 'insert' }] } }) + '<|/tool_call|>'],
            ['Agregué el párrafo.'],
        ]);
        const send = vi.fn();
        const executeTool = vi.fn(async () => 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.');

        const result = await run({ llmProvider: provider as any, send, executeTool, mode: 'text' });

        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(result.text).toBe('Agregué el párrafo.');
        expect(sentPayloads(send).some(p => p.delta)).toBe(false);
    });

    it('marks a rejected edit as a failed step and reports it until a later edit succeeds', async () => {
        const { provider } = scriptedProvider([
            [toolCall('edit_document')],
            [toolCall('edit_document')],
            ['Apliqué la corrección en un segundo intento.'],
        ]);
        const send = vi.fn();
        const executeTool = vi.fn()
            .mockResolvedValueOnce('ERROR DE SEGURIDAD: Edicion masiva riesgosa detectada')
            .mockResolvedValueOnce('Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.');

        const result = await run({ llmProvider: provider as any, send, executeTool });

        const completed = sentPayloads(send).map(p => p.reasoning_step).filter(step => step?.status === 'completed');
        expect(completed.map(step => step.outcome)).toEqual(['failed', 'ok']);
        expect(result.unresolvedEditWarnings).toEqual([]);
    });

    it('reports a partial edit that was never repaired', async () => {
        const { provider } = scriptedProvider([[toolCall('edit_document')], ['Corregido.']]);
        const executeTool = vi.fn(async () => 'Operaciones aplicadas con exito. 1/2 operaciones ejecutadas. Advertencias: Op patch_text: no se encontró bloque. Op omitida.');

        const result = await run({ llmProvider: provider as any, executeTool });

        expect(result.unresolvedEditWarnings.join('\n')).toContain('Advertencias');
    });

    it('asks for the answer without tools once the turn limit is reached', async () => {
        const { provider, calls } = scriptedProvider([
            [toolCall('read_blocks')],
            [toolCall('read_blocks')],
            (options: any) => options.tools ? [toolCall('read_blocks')] : ['Resumen: leí dos rangos; falta revisar el resto.'],
        ]);
        const executeTool = vi.fn(async () => 'ok');

        const result = await run({ llmProvider: provider as any, executeTool, maxTurns: 2 });

        expect(executeTool).toHaveBeenCalledTimes(2);
        expect(result.exitReason).toBe('turn_limit');
        expect(result.text).toContain('falta revisar el resto');
        expect(calls[2].options.tools).toBeUndefined();
        expect(calls[2].messages.at(-1)?.content).toContain('límite de pasos');
    });

    it('retries an empty answer and then accepts the real one', async () => {
        const { provider, calls } = scriptedProvider([[''], ['Respuesta final.']]);

        const result = await run({ llmProvider: provider as any });

        expect(calls).toHaveLength(2);
        expect(result.text).toBe('Respuesta final.');
    });

    it('does not stream an answer written in the legacy JSON contract', async () => {
        const { provider } = scriptedProvider([['---JSON---\n{"ops":[]}\n---EXPLICACIÓN---\nSin cambios.']]);
        const send = vi.fn();

        const result = await run({ llmProvider: provider as any, send });

        expect(sentPayloads(send).some(p => p.delta)).toBe(false);
        expect(result.text).toContain('Sin cambios.');
    });

    it('streams thinking as it arrives', async () => {
        const { provider } = scriptedProvider([['\x00THOUGHT\x00El usuario saluda.', 'Hola.']]);
        const send = vi.fn();

        await run({ llmProvider: provider as any, send });

        const payloads = sentPayloads(send);
        expect(payloads.some(p => p.thinking_start)).toBe(true);
        expect(payloads.find(p => p.thinking_end)?.thinking_end).toBe('El usuario saluda.');
    });
});

describe('toolErrorReason', () => {
    it('shows why a tool failed instead of a bare "Error"', async () => {
        const { toolErrorReason } = await import('../src/lib/chat-edit/agentLoop');
        expect(toolErrorReason('Error: No se adjuntó ninguna imagen. Omitidas: [129] la imagen no está incrustada en el documento.'))
            .toBe('Error: No se adjuntó ninguna imagen. Omitidas: [129] la imagen no está incrustada en el documento.');
        expect(toolErrorReason('Error')).toBe('Error');
    });
});
