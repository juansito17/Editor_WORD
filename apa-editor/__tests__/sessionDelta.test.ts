import { describe, expect, it } from 'vitest';
import { checkpointContext, createSessionBaseline, diffSession, isEmptyDelta } from '../src/app/editor/sessionDelta';

const m1 = { role: 'user', content: 'hola' };
const m2 = { role: 'assistant', content: 'respuesta' };
const cp = { id: 'cp1', blocks: [] };
const blocks = [{ type: 'Paragraph', text: 'x' }];

function session(overrides: Record<string, unknown> = {}) {
    return { id: 's1', title: 'T', documentFormat: 'apa7', blocks, chatThread: [m1, m2], checkpoints: [cp], canvasHistory: [], ...overrides };
}

describe('sessionDelta', () => {
    const base = session();
    const baseline = createSessionBaseline(base, base, checkpointContext(base), 3);

    it('detects nothing when every field and element is the same object', () => {
        const next = session({ chatThread: [...base.chatThread] });
        expect(isEmptyDelta(diffSession(next, next, baseline))).toBe(true);
    });

    it('sends only new or replaced elements and changed fields', () => {
        const m2b = { ...m2, content: 'editada' };
        const m3 = { role: 'user', content: 'nuevo' };
        const next = session({ title: 'Nuevo', chatThread: [m1, m2b, m3] });
        const delta = diffSession(next, next, baseline);
        expect(delta.header).toEqual({ title: 'Nuevo' });
        expect(delta.collections).toEqual({ chatThread: { length: 3, items: [[1, m2b], [2, m3]] } });
    });

    it('reports a shorter array with no items', () => {
        const next = session({ chatThread: [m1] });
        expect(diffSession(next, next, baseline).collections).toEqual({ chatThread: { length: 1, items: [] } });
    });

    it('takes values from the normalized session but identity from the raw one', () => {
        const normalized = session({ checkpoints: [{ ...cp, documentFormat: 'apa7' }] });
        const delta = diffSession(base, normalized, baseline);
        expect(delta.collections).toEqual({});
    });

    it('resends every checkpoint when the format they are normalized with changes', () => {
        const next = session({ documentFormat: 'ieee' });
        const delta = diffSession(next, next, baseline);
        expect(delta.header).toEqual({ documentFormat: 'ieee' });
        expect(delta.collections.checkpoints).toEqual({ length: 1, items: [[0, cp]] });
    });

    it('baseline keeps its own copies of the arrays', () => {
        const thread = [m1];
        const raw = session({ chatThread: thread });
        const own = createSessionBaseline(raw, raw, checkpointContext(raw), 1);
        thread.push(m2);
        expect(own.collections.chatThread).toEqual([m1]);
    });
});
