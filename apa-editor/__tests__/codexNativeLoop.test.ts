import { describe, expect, it } from 'vitest';
import { runAgentLoop } from '../src/lib/chat-edit/agentLoop';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../src/lib/llm';
import type { ToolDeclaration } from '../src/lib/chat-edit/plannerToolDeclarations';
import type { CodexNativeWebSearchEvent } from '../src/lib/llm/providers/codex/agent-transport';

class FakeCodexProvider implements LLMProvider {
    round = 0;

    async *stream(_system: string, _messages: LLMMessage[], _options?: LLMStreamOptions): AsyncGenerator<string> {
        this.round++;
        if (this.round === 1) {
            yield '\x00TOOL_CALL\x00{"id":"call_read","name":"read_blocks","argumentsJson":"{\\"from\\":0,\\"to\\":1}"}';
            return;
        }
        if (this.round === 2) {
            yield '\x00TOOL_CALL\x00{"id":"call_edit","name":"edit_document","argumentsJson":"{\\"ops\\":[{\\"op\\":\\"patch_text\\",\\"blockIndex\\":0,\\"oldText\\":\\"A\\",\\"newText\\":\\"B\\"}]}"}';
            return;
        }
        yield 'Listo: cambié A por B.';
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        const chunks: string[] = [];
        for await (const chunk of this.stream(system, messages, options)) chunks.push(chunk);
        return chunks.join('');
    }
}

class FakeCodexNativeWebSearchProvider implements LLMProvider {
    async *stream(_system: string, _messages: LLMMessage[], options?: LLMStreamOptions): AsyncGenerator<string> {
        const events: CodexNativeWebSearchEvent[] = [
            { kind: 'status', status: 'searching', itemId: 'ws_first' },
            { kind: 'status', status: 'completed', itemId: 'ws_first' },
            { kind: 'status', status: 'searching', itemId: 'ws_second' },
            { kind: 'status', status: 'completed', itemId: 'ws_second' },
        ];
        for (const event of events) {
            await options?.onCodexWebSearchEvent?.(event);
        }
        yield 'Encontré dos fuentes.';
    }

    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions): Promise<string> {
        const chunks: string[] = [];
        for await (const chunk of this.stream(system, messages, options)) chunks.push(chunk);
        return chunks.join('');
    }
}

const tools: ToolDeclaration[] = [
    {
        name: 'read_blocks',
        description: 'Lee bloques',
        parameters: { type: 'object', properties: { from: { type: 'number' }, to: { type: 'number' } } },
    },
    {
        name: 'edit_document',
        description: 'Edita',
        parameters: {
            type: 'object',
            properties: { ops: { type: 'array', minItems: 1 } },
            required: ['ops'],
        },
    },
];

describe('Codex native agent loop', () => {
    it('ejecuta read_blocks y edit_document desde argumentsJson sin marcadores textuales', async () => {
        const provider = new FakeCodexProvider();
        const executed: string[] = [];

        const result = await runAgentLoop({
            systemPrompt: 'sys',
            messages: [{ role: 'user', content: 'corrige' }],
            tools,
            llmProvider: provider,
            llmOptions: {},
            mode: 'native',
            send: async () => {},
            executeTool: async call => {
                executed.push(call.name);
                if (call.name === 'edit_document') {
                    expect(call.args.ops).toEqual([
                        { op: 'patch_text', blockIndex: 0, oldText: 'A', newText: 'B' },
                    ]);
                    return 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas (1 cambio(s) internos).';
                }
                return 'Bloque 0: A';
            },
        });

        expect(executed).toEqual(['read_blocks', 'edit_document']);
        expect(result.toolCalls.map(call => call.name)).toEqual(['read_blocks', 'edit_document']);
        expect(result.text).toBe('Listo: cambié A por B.');
        expect(result.exitReason).toBe('completed');
    });

    it('conserva cada búsqueda nativa en el historial visual y muestra su estado activo', async () => {
        const sent: any[] = [];
        const result = await runAgentLoop({
            systemPrompt: 'sys',
            messages: [{ role: 'user', content: 'busca dos fuentes' }],
            tools: [],
            llmProvider: new FakeCodexNativeWebSearchProvider(),
            llmOptions: {},
            mode: 'native',
            send: async data => { sent.push(data); },
            executeTool: async () => 'sin herramientas',
        });

        const searchSteps = sent
            .map(item => item.reasoning_step)
            .filter(step => step?.toolName === 'web_search');
        // One timeline entry per search, updated through its lifecycle.
        const [first, , second] = searchSteps.map(step => step.stepIndex);
        expect(searchSteps.map(step => step.stepIndex)).toEqual([first, first, second, second]);
        expect(second).not.toBe(first);
        expect(searchSteps.map(step => step.status)).toEqual(['running', 'completed', 'running', 'completed']);
        expect(sent.filter(item => item.status).map(item => item.status)).toEqual([
            'searching',
            'thinking',
            'searching',
            'thinking',
        ]);
        expect(result.exitReason).toBe('completed');
    });
});
