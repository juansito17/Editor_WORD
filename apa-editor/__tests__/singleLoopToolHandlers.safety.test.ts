import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ snapshotVersion: vi.fn() }));
vi.mock('../src/lib/documentVersionStore', () => ({ snapshotVersion: mocks.snapshotVersion }));

import { handleSingleLoopEditDocument, handleSingleLoopEnforceParentheticalCitations, isOnlySpaceInsertion } from '../src/lib/chat-edit/singleLoopToolHandlers';

describe('single-loop tool safety', () => {
    it('solo acepta inserciones de espacios', () => {
        expect(isOnlySpaceInsertion('paraque', 'para que')).toBe(true);
        expect(isOnlySpaceInsertion('texto', 'texto corregido')).toBe(false);
        expect(isOnlySpaceInsertion('dos palabras', 'dospalabras')).toBe(false);
        expect(isOnlySpaceInsertion('abc', 'ab c')).toBe(true);
        expect(isOnlySpaceInsertion('abc', 'ab\nc')).toBe(false);
    });

    it('guarda el snapshot anterior a edit_document', () => {
        mocks.snapshotVersion.mockClear();
        const original = [{ type: 'Paragraph', text: 'Antes' }];

        const result = handleSingleLoopEditDocument({
            callArgs: { ops: [{ op: 'modify', index: 0, block: { type: 'Paragraph', text: 'Después' } }] },
            blocks: original,
            sessionId: 'safe-session',
            snapshotMessage: 'editar',
            warn: () => {},
            info: () => {},
        });

        expect(result.blocks[0].text).toBe('Después');
        expect(mocks.snapshotVersion).toHaveBeenCalledWith('safe-session', original, 'editar');
        expect(mocks.snapshotVersion.mock.calls[0][1][0].text).toBe('Antes');
    });

    it('un modify rechazado no culpa a frases de búsqueda que no existen', () => {
        const longText = 'Figura 7. Flujo del proceso de admisión, desde la inscripción hasta la matrícula, con cada etapa.';
        const result = handleSingleLoopEditDocument({
            callArgs: { ops: [{ op: 'modify', index: 0, block: { type: 'Paragraph', text: 'Figura 7.' } }] },
            blocks: [{ type: 'Paragraph', text: `${longText} ${longText}` }],
            sessionId: undefined,
            snapshotMessage: 'editar',
            warn: () => {},
            info: () => {},
        });

        expect(result.modified).toBe(false);
        expect(result.message).toContain('riesgo de pérdida de contenido');
        expect(result.message).toContain('reenvia el bloque con TODO su texto');
        expect(result.message).not.toContain('la frase no coincide');
    });

    it('un modify sin campo text conserva el texto original en vez de rechazarse', () => {
        const longText = 'Figura 3. Flujo del proceso de admisión, desde la inscripción hasta la matrícula, con cada etapa.';
        const result = handleSingleLoopEditDocument({
            callArgs: { ops: [{ op: 'modify', index: 0, block: { metadata: { direction: 'LR' } } }] },
            blocks: [{ type: 'Figure', text: `${longText} ${longText}` }],
            sessionId: undefined,
            snapshotMessage: 'editar',
            warn: () => {},
            info: () => {},
        });

        expect(result.modified).toBe(true);
        expect(result.blocks[0].text).toBe(`${longText} ${longText}`);
        expect(result.blocks[0].metadata.direction).toBe('LR');
    });

    it('regenerar una Figure con un chart-request sin texto no se rechaza', () => {
        const hiddenText = 'Descripción interna de la figura que no se muestra en el lienzo ni en Word. '.repeat(15);
        const result = handleSingleLoopEditDocument({
            callArgs: { ops: [{ op: 'modify', index: 0, block: { type: 'chart-request', text: '', spec: { chart_type: 'flowchart', direction: 'LR' } } }] },
            blocks: [{ type: 'Figure', text: hiddenText, metadata: { src: 'data:image/png;base64,AAAA' } }],
            sessionId: undefined,
            snapshotMessage: 'editar',
            warn: () => {},
            info: () => {},
        });

        expect(result.modified).toBe(true);
        expect(result.blocks[0].type).toBe('chart-request');
    });

    it('una op por texto fallida sigue pidiendo copiar el texto exacto', () => {
        const result = handleSingleLoopEditDocument({
            callArgs: { ops: [{ op: 'patch_text', search: 'texto inventado', replace: 'nuevo' }] },
            blocks: [{ type: 'Paragraph', text: 'Texto real del documento.' }],
            sessionId: undefined,
            snapshotMessage: 'editar',
            warn: () => {},
            info: () => {},
        });

        expect(result.modified).toBe(false);
        expect(result.message).toContain('la frase no coincide');
        expect(result.message).not.toContain('ops modify por indice');
    });

    it('ejecuta parenthetical explícito también con estilo IEEE', () => {
        const result = handleSingleLoopEnforceParentheticalCitations({
            citationStyle: 'ieee',
            blocks: [
                { type: 'Paragraph', text: 'Laudon y Traver (2021) sostienen que el sector crece.' },
                { type: 'Reference', metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' } },
            ],
            info: () => {},
        });

        expect(result.modified).toBe(true);
        expect(result.blocks[0].text).toContain('(Laudon & Traver, 2021)');
        expect(result.message).not.toContain('omitida');
    });
});
