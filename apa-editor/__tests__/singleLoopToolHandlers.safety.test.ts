import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ snapshotVersion: vi.fn() }));
vi.mock('../src/lib/documentVersionStore', () => ({ snapshotVersion: mocks.snapshotVersion }));

import { handleSingleLoopEditDocument, isOnlySpaceInsertion } from '../src/lib/chat-edit/singleLoopToolHandlers';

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
});
