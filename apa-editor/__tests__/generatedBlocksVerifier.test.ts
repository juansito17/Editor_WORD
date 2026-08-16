import { describe, expect, it } from 'vitest';
import { verifyGeneratedBlocksForTest } from '../src/lib/chat-edit/generatedBlocksVerifier';

describe('generated block verifier', () => {
    it('accepts semantic blocks that canvas and Word can render', () => {
        const result = verifyGeneratedBlocksForTest(
            [],
            [
                { type: 'TitlePage', metadata: { title: 'Documento' } },
                { type: 'PageBreak', text: '', metadata: {} },
                { type: 'AuthorNote', text: 'Nota independiente.', metadata: {} },
                { type: 'Appendix', text: 'Instrumento.', metadata: {} },
                { type: 'TableOfContents', text: 'Contenido', metadata: {} },
            ],
            'full',
            null,
        );

        const typeCheck = result.checks.find(check => check.name === 'Tipos de bloque');
        expect(typeCheck).toMatchObject({ result: 'ok' });
    });

    it('warns on but preserves a reasonable model-defined semantic type', () => {
        const customBlock = {
            type: 'RequirementMatrix',
            text: '',
            metadata: { rows: [{ id: 'RF-01', priority: 'high' }] },
        };
        const result = verifyGeneratedBlocksForTest([], [customBlock], 'full', null);

        expect(result.checks.find(check => check.name === 'Tipos de bloque')).toMatchObject({
            result: 'warning',
            detail: expect.stringContaining('preservados'),
        });
        expect(result.checks.find(check => check.name === 'Contrato de bloque')).toMatchObject({ result: 'ok' });
        // La verificación solo informa la política APA; no transforma ni elimina
        // el bloque que eligió el modelo.
        expect(customBlock).toEqual({
            type: 'RequirementMatrix',
            text: '',
            metadata: { rows: [{ id: 'RF-01', priority: 'high' }] },
        });
    });
});
