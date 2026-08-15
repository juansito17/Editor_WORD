import { describe, expect, it } from 'vitest';
import { createThinkingChain } from '../src/lib/thinkingChain';
import { handleSingleLoopParsedFinalResponse } from '../src/lib/chat-edit/singleLoopFinalResponse';

describe('singleLoopFinalResponse', () => {
    it('marca el cierre como parcial cuando applyOps rechaza operaciones finales', async () => {
        const sent: any[] = [];
        const baseText = 'Este bloque contiene el texto original que el modelo intento expandir sin usar una insercion estructural.';

        await handleSingleLoopParsedFinalResponse({
            parsed: {
                ops: [{
                    op: 'replace_text',
                    search: baseText,
                    block: {
                        type: 'Paragraph',
                        text: 'Nueva seccion. '.repeat(90),
                    },
                }],
            },
            explanationText: 'Cambios aplicados al documento.',
            reviewOnly: false,
            loopCompletionWarningSuffix: '',
            loopCompletionWarnings: [],
            furSummary: null,
            chain: createThinkingChain(),
            loopCount: 1,
            blocks: [{ type: 'Paragraph', text: baseText }],
            blocksModifiedByTools: false,
            hasDocument: true,
            taskType: 'simple_edit',
            sectionInfo: null,
            snapshotMessage: 'aplica cambios',
            send: async data => { sent.push(data); },
        });

        const doneStep = sent.find(item => item.reasoning_step?.phase === 'reflect')?.reasoning_step;
        const finalPayload = sent.find(item => Object.prototype.hasOwnProperty.call(item, 'explanation'));

        expect(doneStep?.label).toBe('Completado con advertencias');
        expect(doneStep?.outcome).toBe('failed');
        expect(finalPayload?.explanation).toContain('Ejecucion parcial con advertencias');
        expect(finalPayload?.explanation).toContain('Ops no aplicadas');
    });

    it('conserva el documento cuando la respuesta blocks es peligrosamente parcial', async () => {
        const sent: any[] = [];
        const original = Array.from({ length: 50 }, (_, index) => ({ type: 'Paragraph', text: `Original ${index}` }));

        await handleSingleLoopParsedFinalResponse({
            parsed: { blocks: original.slice(0, 2) },
            explanationText: 'Listo.',
            reviewOnly: false,
            loopCompletionWarningSuffix: '',
            loopCompletionWarnings: [],
            furSummary: null,
            chain: createThinkingChain(),
            loopCount: 1,
            blocks: original,
            blocksModifiedByTools: false,
            hasDocument: true,
            taskType: 'simple_edit',
            sectionInfo: null,
            snapshotMessage: 'edicion parcial',
            send: async data => { sent.push(data); },
        });

        const finalPayload = sent.find(item => Object.prototype.hasOwnProperty.call(item, 'explanation'));
        expect(finalPayload.blocks).toHaveLength(50);
        expect(finalPayload.explanation).toContain('Salida parcial bloqueada');
    });

    it('permite un reemplazo total parcial cuando la intención es explícita', async () => {
        const sent: any[] = [];
        const original = Array.from({ length: 50 }, (_, index) => ({ type: 'Paragraph', text: `Original ${index}` }));

        await handleSingleLoopParsedFinalResponse({
            parsed: { blocks: original.slice(0, 2), replace_document: true },
            explanationText: 'Documento reemplazado.',
            reviewOnly: false,
            loopCompletionWarningSuffix: '',
            loopCompletionWarnings: [],
            furSummary: null,
            chain: createThinkingChain(),
            loopCount: 1,
            blocks: original,
            blocksModifiedByTools: false,
            hasDocument: true,
            taskType: 'simple_edit',
            sectionInfo: null,
            snapshotMessage: 'reemplazo total',
            send: async data => { sent.push(data); },
        });

        const finalPayload = sent.find(item => Object.prototype.hasOwnProperty.call(item, 'explanation'));
        expect(finalPayload.blocks).toHaveLength(2);
        expect(finalPayload.explanation).not.toContain('Salida parcial bloqueada');
    });
});
