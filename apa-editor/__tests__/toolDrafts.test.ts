import { describe, expect, it, vi } from 'vitest';
import { runAgentLoop } from '../src/lib/chat-edit/agentLoop';
import { formatToolDraftDetail, formatWebSearchAction } from '../src/lib/chat-edit/toolStepPresentation';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../src/lib/llm';
import { CodexAgentToolAccumulator, parseCodexNativeWebSearchEvents } from '../src/lib/llm/providers/codex/agent-transport';
import { FunctionCallAccumulator } from '../src/lib/llm/toolPayloads';
import { countDraftOps, parseToolDraftChunk, ToolDraftTracker, TOOL_DRAFT_CHUNK_PREFIX } from '../src/lib/llm/toolDrafts';

const draftChunk = (draft: Record<string, unknown>) => TOOL_DRAFT_CHUNK_PREFIX + JSON.stringify(draft);
const toolCall = (call: Record<string, unknown>) => '\x00TOOL_CALL\x00' + JSON.stringify(call);

class ScriptedProvider implements LLMProvider {
    options: LLMStreamOptions[] = [];
    private turn = 0;
    constructor(private readonly turns: string[][]) {}
    async *stream(_system: string, _messages: LLMMessage[], options?: LLMStreamOptions): AsyncGenerator<string> {
        this.options.push(options ?? {});
        for (const chunk of this.turns[Math.min(this.turn++, this.turns.length - 1)]) yield chunk;
    }
    async complete(): Promise<string> { return ''; }
}

describe('tool drafts', () => {
    it('reports a draft at once and then at most once per interval while it grows', () => {
        let now = 0;
        const tracker = new ToolDraftTracker(() => now, 400);
        tracker.update('0', { id: 'call_1', name: 'edit_document' });
        expect([...tracker.take()].map(parseToolDraftChunk)).toEqual([{ key: '0', id: 'call_1', name: 'edit_document', chars: 0, ops: 0 }]);

        tracker.update('0', { args: '{"ops":[{"op":"patch_text"},' });
        now = 100;
        expect([...tracker.take()]).toEqual([]);
        now = 450;
        expect([...tracker.take()].map(parseToolDraftChunk)).toEqual([{ key: '0', id: 'call_1', name: 'edit_document', chars: 28, ops: 1 }]);
        now = 1000;
        expect([...tracker.take()]).toEqual([]);
    });

    it('counts edit ops in partial JSON', () => {
        expect(countDraftOps('{"ops":[{"op":"insert","text":"x"},{"op" : "delete"},{"o')).toBe(2);
    });

    it('stays silent in the shared accumulator unless enabled, and stops once drained', () => {
        const silent = new FunctionCallAccumulator();
        silent.add([{ index: 0, id: 'c', function: { name: 'read_blocks', arguments: '{' } }]);
        expect([...silent.takeDrafts()]).toEqual([]);

        const calls = new FunctionCallAccumulator(true);
        calls.add([{ index: 0, id: 'c', function: { name: 'read_blocks', arguments: '{' } }]);
        expect([...calls.takeDrafts()].map(parseToolDraftChunk)).toEqual([{ key: '0', id: 'c', name: 'read_blocks', chars: 1, ops: 0 }]);
        expect([...calls.drain()]).toHaveLength(1);
        expect([...calls.takeDrafts()]).toEqual([]);
    });
});

describe('Codex transport', () => {
    it('follows argument deltas addressed by item id and reports the call only once', () => {
        const accumulator = new CodexAgentToolAccumulator({ emitDrafts: true, now: () => 0 });
        expect(accumulator.ingest({ type: 'response.output_item.added', item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'edit_document' } })).toBeNull();
        expect([...accumulator.takeDrafts()].map(parseToolDraftChunk)).toEqual([{ key: 'call_1', id: 'call_1', name: 'edit_document', chars: 0, ops: 0 }]);

        accumulator.ingest({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"ops":[{"op":"insert"}' });
        const call = accumulator.ingest({ type: 'response.function_call_arguments.done', item_id: 'fc_1', arguments: '{"ops":[{"op":"insert"}]}' });
        expect(call).toEqual({ id: 'call_1', name: 'edit_document', argumentsJson: '{"ops":[{"op":"insert"}]}' });
        expect(accumulator.ingest({ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'edit_document', arguments: '{"ops":[{"op":"insert"}]}' } })).toBeNull();
        expect([...accumulator.takeDrafts()]).toEqual([]);
    });

    it('reports the query of each native web search', () => {
        expect(parseCodexNativeWebSearchEvents({
            type: 'response.output_item.done',
            item: { type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: 'IEEE 830 plantilla' } },
        })).toEqual([{ kind: 'action', itemId: 'ws_1', action: { type: 'search', query: 'IEEE 830 plantilla' } }]);
        expect(parseCodexNativeWebSearchEvents({
            type: 'response.output_item.added',
            item: { type: 'web_search_call', id: 'ws_2', status: 'in_progress' },
        })).toEqual([]);
    });

    it('formats drafts and search actions for the timeline', () => {
        expect(formatToolDraftDetail('edit_document', { chars: 10, ops: 0 })).toBe('redactando cambios…');
        expect(formatToolDraftDetail('edit_document', { chars: 900, ops: 23 })).toBe('redactando · 23 ops');
        expect(formatToolDraftDetail('add_srs_requirement', { chars: 40, ops: 0 })).toBe('preparando…');
        expect(formatWebSearchAction({ type: 'search', query: 'requisitos no funcionales' })).toBe('"requisitos no funcionales"');
        expect(formatWebSearchAction({ type: 'open_page', url: 'https://www.ieee.org/standards' })).toBe('Abrir ieee.org');
        expect(formatWebSearchAction({ type: 'search', query: 'site:presidencia.gov.co "Abelardo" "Biografía"' })).toBe('site:presidencia.gov.co "Abelardo" "Biografía"');
        expect(formatWebSearchAction({ type: 'find_in_page', pattern: 'SRS', url: 'https://ieee.org/x' })).toBe('Buscar "SRS" en ieee.org');
    });
});

describe('agent loop with drafts', () => {
    it('shows a call while it is written and runs it in the same timeline entry', async () => {
        const provider = new ScriptedProvider([
            [
                draftChunk({ key: 'call_1', id: 'call_1', name: 'edit_document', chars: 0, ops: 0 }),
                draftChunk({ key: 'call_1', id: 'call_1', name: 'edit_document', chars: 4000, ops: 57 }),
                toolCall({ id: 'call_1', name: 'edit_document', args: { ops: [{ op: 'patch_text' }] } }),
            ],
            ['Listo.'],
        ]);
        const send = vi.fn();

        await runAgentLoop({
            systemPrompt: 'sys', messages: [{ role: 'user', content: 'edita' }], tools: [], llmProvider: provider, llmOptions: {}, mode: 'native', send,
            executeTool: async () => 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.',
        });

        expect(provider.options[0].emitToolDrafts).toBe(true);
        const steps = send.mock.calls.map(([payload]) => payload.reasoning_step).filter(Boolean);
        expect(new Set(steps.map(step => step.stepIndex)).size).toBe(1);
        expect(steps.map(step => [step.status, step.detail.replace(/ · \d+ ms$/, '')])).toEqual([
            ['running', 'redactando cambios…'],
            ['running', 'redactando · 57 ops'],
            ['running', '1 op · patch_text'],
            ['completed', '1 op · patch_text'],
        ]);
    });

    it('closes a draft that never became a call', async () => {
        const provider = new ScriptedProvider([
            [draftChunk({ key: '0', name: 'edit_document', chars: 10, ops: 0 }), 'Me detuve antes de editar.'],
        ]);
        const send = vi.fn();

        await runAgentLoop({
            systemPrompt: 'sys', messages: [{ role: 'user', content: 'edita' }], tools: [], llmProvider: provider, llmOptions: {}, mode: 'native', send,
            executeTool: async () => 'ok',
        });

        const steps = send.mock.calls.map(([payload]) => payload.reasoning_step).filter(Boolean);
        expect(steps.at(-1)).toMatchObject({ status: 'completed', outcome: 'failed', detail: 'llamada incompleta · no se ejecutó' });
    });

    it('puts the query of a native web search in its entry', async () => {
        const provider: LLMProvider = {
            async *stream(_system, _messages, options) {
                await options?.onCodexWebSearchEvent?.({ kind: 'status', status: 'searching', itemId: 'ws_1' });
                await options?.onCodexWebSearchEvent?.({ kind: 'status', status: 'completed', itemId: 'ws_1' });
                await options?.onCodexWebSearchEvent?.({ kind: 'action', itemId: 'ws_1', action: { type: 'search', query: 'IEEE 830' } });
                yield 'Encontré la norma.';
            },
            async complete() { return ''; },
        };
        const send = vi.fn();

        await runAgentLoop({
            systemPrompt: 'sys', messages: [{ role: 'user', content: 'busca' }], tools: [], llmProvider: provider, llmOptions: {}, mode: 'native', send,
            executeTool: async () => 'ok',
        });

        const steps = send.mock.calls.map(([payload]) => payload.reasoning_step).filter(Boolean);
        expect(steps.map(step => [step.label, step.status, step.detail])).toEqual([
            ['Búsqueda web', 'running', ''],
            ['Búsqueda web', 'completed', ''],
            ['Búsqueda web', 'completed', '"IEEE 830"'],
        ]);
    });
});
