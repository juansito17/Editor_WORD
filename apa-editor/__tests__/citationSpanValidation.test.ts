import { describe, expect, it } from 'vitest';
import { getBlockSearchTexts, validateFormatting } from '../src/lib/formatValidation';

const reference = { id: 'r', type: 'Reference', text: 'Anthropic. (2025). Claude Code.', metadata: { sourceId: 'a' } };
const paragraph = (text: string, citations: unknown[]) => ({
    id: 'p',
    type: 'Paragraph',
    text,
    metadata: { presentation: { citations } },
});
const codes = (blocks: any[]) => validateFormatting(blocks, { citationStyle: 'apa7', documentFormat: 'apa7' })
    .issues.map(issue => issue.code);

describe('declared citation spans', () => {
    it('does not report a literal that appears once as repeated', () => {
        const blocks = [paragraph('Claude Code es útil (Anthropic, 2025).', [{ text: '(Anthropic, 2025)', sourceIds: ['a'] }]), reference];
        expect(codes(blocks)).not.toContain('CITATION_SPAN_AMBIGUOUS');
        expect(codes(blocks)).not.toContain('CITATION_LITERAL_MISSING');
    });

    it('still reports a literal that really is repeated, unless start selects one', () => {
        const text = 'Primero (Anthropic, 2025) y luego (Anthropic, 2025).';
        expect(codes([paragraph(text, [{ text: '(Anthropic, 2025)', sourceIds: ['a'] }]), reference]))
            .toContain('CITATION_SPAN_AMBIGUOUS');
        expect(codes([paragraph(text, [{ text: '(Anthropic, 2025)', sourceIds: ['a'], start: 8 }]), reference]))
            .not.toContain('CITATION_SPAN_AMBIGUOUS');
    });

    it('reports a literal that is missing from the visible text', () => {
        const blocks = [paragraph('Claude Code es útil.', [{ text: '(Anthropic, 2025)', sourceIds: ['a'] }]), reference];
        const result = validateFormatting(blocks, { citationStyle: 'apa7', documentFormat: 'apa7' });
        expect(result.issues.map(issue => issue.code)).toContain('CITATION_LITERAL_MISSING');
        expect(result.status).toBe('invalid');
    });

    it('does not search the citation pointers but keeps the rest of the presentation', () => {
        const block = {
            type: 'Paragraph',
            text: 'Texto.',
            metadata: { presentation: { citations: [{ text: 'solo-puntero', sourceIds: ['a'] }], note: { text: 'Nota visible' } } },
        };
        const texts = getBlockSearchTexts(block);
        expect(texts).toContain('Nota visible');
        expect(texts).not.toContain('solo-puntero');
    });

    it('reports a malformed declaration with the unrecognised key named', () => {
        const blocks = [paragraph('Claude Code es útil (Anthropic, 2025).', [{ literal: '(Anthropic, 2025)', sourceId: 'a' }]), reference];
        const issue = validateFormatting(blocks, { citationStyle: 'apa7', documentFormat: 'apa7' })
            .issues.find(entry => entry.code === 'CITATION_CONTRACT_INVALID');
        expect(issue?.severity).toBe('error');
        expect(issue?.message).toContain('Claves no reconocidas: literal');
    });
});
