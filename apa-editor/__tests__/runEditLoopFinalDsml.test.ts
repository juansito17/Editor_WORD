import { describe, expect, it } from 'vitest';
import { runEditLoop } from '@/app/api/chat-edit/route';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '@/lib/llm';

class ScriptedProvider implements LLMProvider {
    private callIndex = 0;

    constructor(private readonly scripts: string[][]) { }

    async complete(): Promise<string> {
        return '';
    }

    async *stream(
        _system: string,
        _messages: LLMMessage[],
        _options?: LLMStreamOptions,
    ): AsyncGenerator<string> {
        const script = this.scripts[this.callIndex++] ?? [];
        for (const chunk of script) yield chunk;
    }
}

describe('runEditLoop final DSML guard', () => {
    it('does not accept textual tool calls as the final answer when tools are disabled', async () => {
        const provider = new ScriptedProvider([
            ['\x00TOOL_CALL\x00{"name":"edit_document","args":{"ops":[{"op":"replace_text"}]}}\n'],
            ['<｜｜DSML｜｜tool_calls><｜｜DSML｜｜invoke name="edit_document"></｜｜DSML｜｜invoke></｜｜DSML｜｜tool_calls>'],
            ['---JSON---\n{ "ops": [] }\n---EXPLICACIÓN---\nCambios aplicados.'],
        ]);

        const result = await runEditLoop({
            systemPrompt: 'system',
            messages: [{ role: 'user', content: 'edita' }],
            tools: [{ name: 'edit_document', description: 'edit', parameters: { type: 'object', properties: {} } }],
            llmProvider: provider,
            llmOptions: {},
            blocks: [{ type: 'Paragraph', text: 'A' }],
            maxLoops: 1,
            send: async () => undefined,
            executeTool: async () => 'Operaciones aplicadas con éxito. Se ejecutaron 1 de 1 operaciones (1 cambio interno).',
            mode: 'native',
            reviewOnly: false,
        });

        expect(result.text).not.toContain('DSML');
        expect(result.text).toContain('Cambios aplicados');
        expect(result.loopCount).toBe(2);
    });
});
