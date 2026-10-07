import { describe, expect, it } from 'vitest';
import {
    CitationContractError,
    assertCitationContract,
    buildCitationCorrectionNotice,
    describeCitationItemProblem,
    findBlockCitationProblems,
    findChangedBlockCitationProblems,
    findMetadataPatchCitationProblems,
    readDeclaredCitation,
} from '../src/lib/citationContract';

const withCitations = (citations: unknown, extra: object = {}) => ({
    id: 'p1',
    type: 'Paragraph',
    text: 'Dato (Anthropic, 2025).',
    metadata: { presentation: { citations } },
    ...extra,
});

describe('citationContract', () => {
    it('reads text with sourceIds, sourceId or both, deduplicated', () => {
        expect(readDeclaredCitation({ text: 'x', sourceIds: ['a', ' b '] })).toEqual({ text: 'x', sourceIds: ['a', 'b'] });
        expect(readDeclaredCitation({ text: 'x', sourceId: 'a' })).toEqual({ text: 'x', sourceIds: ['a'] });
        expect(readDeclaredCitation({ text: 'x', sourceIds: ['a'], sourceId: 'a' })).toEqual({ text: 'x', sourceIds: ['a'] });
    });

    it('rejects a citation without text or without a source', () => {
        expect(readDeclaredCitation({ sourceId: 'a' })).toBeNull();
        expect(readDeclaredCitation({ text: 'x' })).toBeNull();
        expect(readDeclaredCitation({ text: 'x', sourceIds: ['  ', 3] })).toBeNull();
        expect(readDeclaredCitation('x')).toBeNull();
    });

    it('names the unrecognised keys, such as the invented `literal`', () => {
        expect(describeCitationItemProblem({ sourceId: 'a', literal: '(Anthropic, 2025)' }, 0))
            .toBe('La cita declarada 1 requiere text y al menos un sourceId. Claves no reconocidas: literal.');
        expect(describeCitationItemProblem({ sourceId: 'a' }, 2)).toBe('La cita declarada 3 requiere text y al menos un sourceId.');
        expect(describeCitationItemProblem([], 0)).toBe('La cita declarada 1 no es un objeto.');
        expect(describeCitationItemProblem({ text: 'x', sourceIds: ['a'], start: 4 }, 0)).toBeNull();
    });

    it('finds problems in a block, ignoring blocks that declare nothing', () => {
        expect(findBlockCitationProblems(withCitations([{ text: 'x', sourceIds: ['a'] }]))).toEqual([]);
        expect(findBlockCitationProblems(withCitations([{ literal: 'x', sourceId: 'a' }]))).toHaveLength(1);
        expect(findBlockCitationProblems(withCitations('no es arreglo'))).toEqual(['metadata.presentation.citations debe ser un arreglo.']);
        expect(findBlockCitationProblems({ type: 'Paragraph', text: 'sin metadata' })).toEqual([]);
        expect(findBlockCitationProblems({ type: 'Paragraph', text: 'x', metadata: { presentation: { caption: {} } } })).toEqual([]);
    });

    it('treats null in a metadata patch as removing the declaration', () => {
        expect(findMetadataPatchCitationProblems({ presentation: { citations: null } })).toEqual([]);
        expect(findMetadataPatchCitationProblems({ presentation: null })).toEqual([]);
        expect(findMetadataPatchCitationProblems({ note: 'x' })).toEqual([]);
        expect(findMetadataPatchCitationProblems({ presentation: { citations: [{ literal: 'x' }] } })).toHaveLength(1);
    });

    it('only reports declarations that are new or edited, never an unchanged old one', () => {
        const legacy = withCitations([{ literal: 'old', sourceId: 'a' }], { id: 'old' });
        const fine = withCitations([{ text: 'x', sourceIds: ['a'] }], { id: 'fine' });
        const rewritten = withCitations([{ literal: 'new', sourceId: 'b' }], { id: 'new' });

        expect(findChangedBlockCitationProblems([legacy, fine], [legacy, fine])).toEqual([]);

        const problems = findChangedBlockCitationProblems([legacy, fine, rewritten], [legacy, fine]);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain('[2] id=new Paragraph');
        expect(problems[0]).toContain('Claves no reconocidas: literal.');
    });

    it('asserts only on new or edited declarations and carries the problems in the error', () => {
        const legacy = withCitations([{ literal: 'old', sourceId: 'a' }], { id: 'old' });
        const rewritten = withCitations([{ literal: 'new', sourceId: 'b' }], { id: 'new' });

        expect(() => assertCitationContract([legacy], [legacy], 'El actor')).not.toThrow();
        try {
            assertCitationContract([legacy, rewritten], [legacy], 'El actor');
            throw new Error('should have thrown');
        } catch (error) {
            expect(error).toBeInstanceOf(CitationContractError);
            const failure = error as CitationContractError;
            expect(failure.stage).toBe('El actor');
            expect(failure.problems).toHaveLength(1);
            expect(failure.message).toContain('El actor declaró citas inválidas.');
            expect(failure.message).toContain('Claves no reconocidas: literal.');
        }
    });

    it('builds a correction notice with the problems and the exact contract', () => {
        const notice = buildCitationCorrectionNotice(['[0] Paragraph: La cita declarada 1 requiere text y al menos un sourceId.']);
        expect(notice).toContain('[0] Paragraph: La cita declarada 1 requiere text');
        expect(notice).toContain('"sourceIds":["id-de-la-referencia"]');
        expect(notice).toContain('corrige solo esas declaraciones');
    });
});
