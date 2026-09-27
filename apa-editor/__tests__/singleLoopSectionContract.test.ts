import { describe, expect, it, vi } from 'vitest';
import { getAvailableToolDeclarations } from '../src/lib/chat-edit/plannerToolDeclarations';
import { buildSingleLoopInitialPrompt } from '../src/lib/chat-edit/singleLoopRuntime';
import { handleSingleLoopEditDocument } from '../src/lib/chat-edit/singleLoopToolHandlers';

describe('single-loop section and op contracts', () => {
    it('includes the real isolated section in the prompt with a local-op contract', () => {
        const blocks = [
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Paragraph', text: 'Contenido real de la sección.' },
            { type: 'Heading1', text: 'Método' },
        ];
        const sectionInfo = { section: blocks.slice(0, 2), start: 0, end: 1 };

        const prompt = buildSingleLoopInitialPrompt({
            provider: 'gemini-api',
            intentMessage: 'Corrige la introducción.',
            hasDocument: true,
            documentCreationRequested: false,
            sectionInfo,
            editScope: 'introduction',
            blocks,
            focalIndices: new Set(),
            reviewOnly: false,
            planOnly: false,
            citationStyle: 'apa7',
        });

        expect(prompt).toContain(`\n${JSON.stringify(sectionInfo.section)}\n\nCONTRATO DE SECCIÓN`);
        expect(prompt).toContain('sus índices son locales al array de sección');
        expect(prompt).toContain('"ops_are_sequential":true en la raíz del JSON');
        expect(prompt).toContain('Por defecto, todos los índices corresponden');
    });

    it('declares ops_are_sequential at the root of edit_document only', () => {
        const editDocument = getAvailableToolDeclarations({
            provider: 'gemini-api',
            citationStyle: 'apa7',
        }).find(tool => tool.name === 'edit_document');
        const properties = editDocument?.parameters.properties as Record<string, any>;
        const opProperties = properties.ops.items.properties as Record<string, any>;

        expect(properties.ops_are_sequential).toMatchObject({ type: 'boolean' });
        expect(properties.ops_are_sequential.description).toContain('snapshot original');
        expect(opProperties.ops_are_sequential).toBeUndefined();
        expect(opProperties.sourceIds).toMatchObject({
            type: 'array',
            items: { type: 'string' },
        });
        expect(opProperties.sourceIds.description).toContain('permutación exacta');
        expect(opProperties.indices).toMatchObject({
            type: 'array',
            items: { type: 'integer' },
        });
        expect(editDocument?.description).toContain('Una llamada sin orden explícito falla sin cambiar el documento');
    });

    it('keeps explicit compatibility with the former per-op sequential flag', () => {
        const result = handleSingleLoopEditDocument({
            callArgs: {
                ops: [
                    {
                        op: 'insert',
                        after: 1,
                        block: { type: 'Paragraph', text: 'X' },
                        ops_are_sequential: true,
                    },
                    { op: 'insert', after: 2, block: { type: 'Paragraph', text: 'Y' } },
                ],
            },
            blocks: [
                { type: 'Paragraph', text: 'A' },
                { type: 'Paragraph', text: 'B' },
                { type: 'Paragraph', text: 'C' },
            ],
            sessionId: undefined,
            snapshotMessage: '',
            warn: vi.fn(),
            info: vi.fn(),
        });

        expect(result.blocks.map(block => block.text)).toEqual(['A', 'B', 'X', 'Y', 'C']);
    });
});
