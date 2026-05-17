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

    it('does not force a correction tool when an edit task keeps inspecting a large document', async () => {
        const provider = new ScriptedProvider([
            ['\x00TOOL_CALL\x00{"name":"read_blocks","args":{"from":0,"to":1}}\n'],
            ['\x00TOOL_CALL\x00{"name":"read_blocks","args":{"from":1,"to":1}}\n'],
            ['\x00TOOL_CALL\x00{"name":"grep_search","args":{"query":"referencias"}}\n'],
            ['\x00TOOL_CALL\x00{"name":"read_blocks","args":{"from":0,"to":0}}\n'],
            ['\x00TOOL_CALL\x00{"name":"grep_search","args":{"query":"APA"}}\n'],
            ['\x00TOOL_CALL\x00{"name":"read_blocks","args":{"from":1,"to":1}}\n'],
            ['---JSON---\n{ "ops": [] }\n---EXPLICACIÓN---\nLei el documento y no aplique cambios porque aun faltaba contexto seguro.'],
        ]);
        const executed: string[] = [];

        const result = await runEditLoop({
            systemPrompt: 'system',
            messages: [{ role: 'user', content: 'Corrige todo' }],
            tools: [
                { name: 'read_blocks', description: 'read', parameters: { type: 'object', properties: {} } },
                { name: 'grep_search', description: 'grep', parameters: { type: 'object', properties: {} } },
                { name: 'correct_references', description: 'correct refs', parameters: { type: 'object', properties: {} } },
            ],
            llmProvider: provider,
            llmOptions: {},
            blocks: [
                { type: 'Paragraph', text: 'Texto (Autor, 2024).' },
                { type: 'Reference', text: 'Autor. (2024). Titulo. https://example.com' },
            ],
            maxLoops: 19,
            send: async () => undefined,
            executeTool: async (call) => {
                executed.push(call.name);
                if (call.name === 'correct_references') return 'La IA reviso las referencias y corrigio 1 referencia segun APA 7.';
                if (call.name === 'read_blocks') return '[0] Texto\n[1] Referencia';
                return 'Resultados de busqueda';
            },
            mode: 'native',
            reviewOnly: false,
        });

        expect(executed).not.toContain('correct_references');
        expect(result.exitReason).toBe('llm_finished');
        expect(result.toolCalls.map(call => call.name)).toEqual([
            'read_blocks',
            'read_blocks',
            'grep_search',
            'read_blocks',
            'grep_search',
            'read_blocks',
        ]);
        expect(result.text).toContain('Lei el documento');
    });

    it('adds a finalization round when the last allowed round only verifies after edits', async () => {
        const provider = new ScriptedProvider([
            ['\x00TOOL_CALL\x00{"name":"edit_document","args":{"ops":[{"op":"modify","index":0,"block":{"type":"Paragraph","text":"Texto corregido."}}]}}\n'],
            ['\x00TOOL_CALL\x00{"name":"read_blocks","args":{"from":0,"to":0}}\n'],
            ['---JSON---\n{ "ops": [] }\n---EXPLICACIÓN---\nCambios aplicados y verificados.'],
        ]);

        const result = await runEditLoop({
            systemPrompt: 'system',
            messages: [{ role: 'user', content: 'Corrige todo' }],
            tools: [
                { name: 'edit_document', description: 'edit', parameters: { type: 'object', properties: {} } },
                { name: 'read_blocks', description: 'read', parameters: { type: 'object', properties: {} } },
            ],
            llmProvider: provider,
            llmOptions: {},
            blocks: [{ type: 'Paragraph', text: 'Texto original.' }],
            maxLoops: 2,
            send: async () => undefined,
            executeTool: async (call) => {
                if (call.name === 'edit_document') return 'Operaciones aplicadas con exito. Se ejecutaron 1 de 1 operaciones (1 cambio interno).';
                return '[0] Texto corregido.';
            },
            mode: 'native',
            reviewOnly: false,
        });

        expect(result.exitReason).toBe('llm_finished');
        expect(result.loopCount).toBe(2);
        expect(result.text).toContain('Cambios aplicados y verificados');
    });

    it('treats maxLoops as a soft budget and continues while the model is using tools', async () => {
        const provider = new ScriptedProvider([
            ['\x00TOOL_CALL\x00{"name":"read_blocks","args":{"from":0,"to":0}}\n'],
            ['\x00TOOL_CALL\x00{"name":"read_blocks","args":{"from":1,"to":1}}\n'],
            ['\x00TOOL_CALL\x00{"name":"edit_document","args":{"ops":[{"op":"modify","index":0,"block":{"type":"Paragraph","text":"Texto corregido."}}]}}\n'],
            ['---JSON---\n{ "ops": [] }\n---EXPLICACIÓN---\nTermine despues del presupuesto suave.'],
        ]);

        const result = await runEditLoop({
            systemPrompt: 'system',
            messages: [{ role: 'user', content: 'Corrige todo' }],
            tools: [
                { name: 'edit_document', description: 'edit', parameters: { type: 'object', properties: {} } },
                { name: 'read_blocks', description: 'read', parameters: { type: 'object', properties: {} } },
            ],
            llmProvider: provider,
            llmOptions: {},
            blocks: [
                { type: 'Paragraph', text: 'Texto original.' },
                { type: 'Paragraph', text: 'Mas contexto.' },
            ],
            maxLoops: 2,
            send: async () => undefined,
            executeTool: async (call) => {
                if (call.name === 'edit_document') return 'Operaciones aplicadas con exito. Se ejecutaron 1 de 1 operaciones (1 cambio interno).';
                return '[bloque] contenido';
            },
            mode: 'native',
            reviewOnly: false,
        });

        expect(result.exitReason).toBe('llm_finished');
        expect(result.toolCalls.map(call => call.name)).toEqual(['read_blocks', 'read_blocks', 'edit_document']);
        expect(result.text).toContain('Termine despues del presupuesto suave');
    });
});
