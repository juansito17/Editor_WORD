import { describe, expect, it } from 'vitest';
import { promotePlainTextToolCalls } from '../src/lib/chat-edit/plainTextToolCallCompat';
import type { ToolDeclaration } from '../src/lib/chat-edit/plannerToolDeclarations';

const tools: ToolDeclaration[] = [
    {
        name: 'read_blocks',
        description: 'Lee bloques',
        parameters: {
            type: 'object',
            properties: {
                from: { type: 'number' },
                to: { type: 'number' },
            },
        },
    },
    {
        name: 'edit_document',
        description: 'Edita documento',
        parameters: {
            type: 'object',
            properties: {
                ops: { type: 'array', minItems: 1 },
            },
            required: ['ops'],
        },
    },
];

describe('plainTextToolCallCompat', () => {
    it('promueve llamadas bracket standalone cuando la herramienta esta declarada', () => {
        const result = promotePlainTextToolCalls('[read_blocks]\n{"from":0,"to":1}[/read_blocks]', tools);

        expect(result).toEqual({
            calls: [{ name: 'read_blocks', args: { from: 0, to: 1 } }],
            remaining: '',
        });
    });

    it('promueve llamadas xml-ish con parametros textuales', () => {
        const result = promotePlainTextToolCalls(
            '<function=read_blocks><parameter=from>0</parameter><parameter=to>1</parameter></function>',
            tools,
        );

        expect(result).toEqual({
            calls: [{ name: 'read_blocks', args: { from: 0, to: 1 } }],
            remaining: '',
        });
    });

    it('no promueve texto normal con corchetes o JSON si no es una llamada standalone valida', () => {
        const result = promotePlainTextToolCalls(
            'Informe final: revise [read_blocks] como etiqueta, pero no ejecutes {"from":0,"to":1}.',
            tools,
        );

        expect(result).toBeNull();
    });

    it('descarta herramientas no declaradas', () => {
        const result = promotePlainTextToolCalls('[delete_everything]\n{"ok":true}[/delete_everything]', tools);

        expect(result).toBeNull();
    });
});
