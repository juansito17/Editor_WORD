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

    it('allows review-only citation audits to keep inspecting after the audit tool', async () => {
        const provider = new ScriptedProvider([
            ['\x00TOOL_CALL\x00{"name":"audit_in_text_citations","args":{}}\n'],
            ['\x00TOOL_CALL\x00{"name":"grep_search","args":{"query":"Referencia"}}\n'],
            ['\x00TOOL_CALL\x00{"name":"grep_search","args":{"query":"Otra referencia"}}\n'],
            ['\x00TOOL_CALL\x00{"name":"read_blocks","args":{"from":0,"to":2}}\n'],
            ['---JSON---\n{ "blocks": null }\n---EXPLICACIÃ“N---\nInforme completo sin cobertura parcial.'],
        ]);

        const result = await runEditLoop({
            systemPrompt: 'system',
            messages: [{ role: 'user', content: 'revisa referencias huerfanas' }],
            tools: [
                { name: 'audit_in_text_citations', description: 'audit', parameters: { type: 'object', properties: {} } },
                { name: 'grep_search', description: 'grep', parameters: { type: 'object', properties: {} } },
                { name: 'read_blocks', description: 'read', parameters: { type: 'object', properties: {} } },
            ],
            llmProvider: provider,
            llmOptions: {},
            blocks: [
                { type: 'Paragraph', text: 'Texto (Autor, 2024).' },
                { type: 'Reference', text: 'Autor. (2024). Titulo.' },
                { type: 'Reference', text: 'Sin uso. (2025). Titulo.' },
            ],
            maxLoops: 5,
            send: async () => undefined,
            executeTool: async (call) => {
                if (call.name === 'audit_in_text_citations') return 'Resultado: 1 citas revisadas, 0 sin correspondencia, 0 problemas.';
                if (call.name === 'read_blocks') return '[0] Texto\n[1] Referencia\n[2] Referencia';
                return 'Resultados de busqueda';
            },
            mode: 'native',
            reviewOnly: true,
        });

        expect(result.exitReason).toBe('llm_finished');
        expect(result.text).toContain('Informe completo');
        expect(result.text).not.toContain('No se pudo generar el informe final');
        expect(result.toolCalls.map(call => call.name)).toEqual([
            'audit_in_text_citations',
            'grep_search',
            'grep_search',
            'read_blocks',
        ]);
    });
});
