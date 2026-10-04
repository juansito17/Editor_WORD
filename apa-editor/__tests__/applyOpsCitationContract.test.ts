import { describe, expect, it } from 'vitest';
import { applyOps } from '@/lib/document-ops/applyOps';

const doc = () => [
    { id: 'p1', type: 'Paragraph', text: 'Claude Code es útil (Anthropic, 2025).', metadata: {} },
    { id: 'r1', type: 'Reference', text: 'Anthropic. (2025). Claude Code.', metadata: { sourceId: 'anthropic' } },
];

const validCitations = [{ text: '(Anthropic, 2025)', sourceIds: ['anthropic'] }];
const inventedCitations = [{ literal: '(Anthropic, 2025)', sourceId: 'anthropic' }];

describe('applyOps citation contract', () => {
    it('refuses a modify whose citations use an unknown key and keeps the document', () => {
        const before = doc();
        const result = applyOps(before, [{
            op: 'modify',
            id: 'p1',
            block: { type: 'Paragraph', text: before[0].text, metadata: { presentation: { citations: inventedCitations } } },
        }]);

        expect(result.appliedCount).toBe(0);
        expect(result.blocks).toEqual(before);
        expect(result.results[0]).toMatchObject({ op: 'modify', status: 'failed' });
        const message = result.warnings.join('\n');
        expect(message).toContain('Claves no reconocidas: literal');
        expect(message).toContain('"text":"fragmento visible exacto"');
        expect(message).toContain('Documento conservado');
    });

    it('refuses an insert and an update_metadata with malformed citations, but accepts valid ones', () => {
        const bad = applyOps(doc(), [
            { op: 'insert', after: 0, block: { type: 'Paragraph', text: 'Otro (Anthropic, 2025).', metadata: { presentation: { citations: inventedCitations } } } },
            { op: 'update_metadata', id: 'p1', metadata: { presentation: { citations: inventedCitations } } },
        ]);
        expect(bad.appliedCount).toBe(0);
        expect(bad.blocks).toHaveLength(2);
        expect(bad.results.map(entry => entry.status)).toEqual(['failed', 'failed']);

        const good = applyOps(doc(), [
            { op: 'update_metadata', id: 'p1', metadata: { presentation: { citations: validCitations } } },
        ]);
        expect(good.appliedCount).toBe(1);
        expect((good.blocks[0] as any).metadata.presentation.citations).toEqual(validCitations);
    });

    it('checks the blocks of a section insert and lets a null patch remove a declaration', () => {
        const withHeading = [{ id: 'h1', type: 'Heading1', text: 'Intro' }, ...doc()];
        const bad = applyOps(withHeading, [{
            op: 'insert_after_section',
            headingId: 'h1',
            blocks: [{ type: 'Paragraph', text: 'x', metadata: { presentation: { citations: [{ sourceId: 'anthropic' }] } } }],
        }]);
        expect(bad.results[0].status).toBe('failed');
        expect(bad.blocks).toHaveLength(3);

        const declared = [{ ...doc()[0], metadata: { presentation: { citations: validCitations } } }, doc()[1]];
        const removed = applyOps(declared, [{ op: 'update_metadata', id: 'p1', metadata: { presentation: { citations: null } } }]);
        expect(removed.results[0].status).toBe('applied');
        expect((removed.blocks[0] as any).metadata.presentation).toEqual({});
    });

    it('does not touch text patches on a block that already carries an old malformed declaration', () => {
        const legacy = doc();
        (legacy[0] as any).metadata = { presentation: { citations: inventedCitations } };
        const result = applyOps(legacy, [{ op: 'patch_text', id: 'p1', search: 'es útil', replace: 'es muy útil' }]);

        expect(result.appliedCount).toBe(1);
        expect((result.blocks[0] as any).text).toContain('es muy útil');
    });
});
