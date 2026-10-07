import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from './helpers/pgliteDb';
import { pgSessionStore, SessionRevisionMismatchError } from '../src/lib/storage/pgSessionStore';
import { chatMessages } from '../src/lib/db/schema';
import type { Db } from '../src/lib/db/client';

async function readJson(id: string) {
    const result = await pgSessionStore.read(id);
    if (!result) return null;
    return JSON.parse(await new Response(result.body).text());
}

describe('pgSessionStore', () => {
    let db: Db;
    let reset: () => Promise<void>;
    let close: () => Promise<void>;

    beforeAll(async () => {
        ({ db, reset, close } = await useTestDb());
    });

    beforeEach(async () => {
        await reset();
    });

    afterAll(async () => {
        await close();
    });

    const base = {
        id: 's1',
        title: 'Primera',
        createdAt: 1000,
        lastMessageAt: 2000,
        blocks: [{ type: 'Paragraph', text: 'Hola \u0000 mundo' }],
        chatThread: Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `m${i}` })),
        checkpoints: [{ id: 'cp1', blocks: [] }],
        citationStyle: 'apa',
    };

    it('round-trips a session exactly, including every array element', async () => {
        await pgSessionStore.patch(base as any);
        expect(await readJson('s1')).toEqual(base);
    });

    it('lists summaries ordered by recency with the message count', async () => {
        await pgSessionStore.patch(base as any);
        await pgSessionStore.patch({ id: 's2', title: 'Nueva', createdAt: 5000, chatThread: [] } as any);
        const list = await pgSessionStore.list();
        expect(list.map(s => s.id)).toEqual(['s2', 's1']);
        expect(list[1]).toMatchObject({ id: 's1', title: 'Primera', messageCount: 30, lastMessageAt: 2000 });
        expect(list[1]).not.toHaveProperty('favorite', null);
    });

    it('only rewrites changed messages and trims removed ones', async () => {
        await pgSessionStore.patch(base as any);
        const before = await db.select().from(chatMessages);

        const thread = [...base.chatThread.slice(0, 10)];
        thread[3] = { role: 'assistant', text: 'editado' };
        await pgSessionStore.patch({ id: 's1', chatThread: thread } as any);

        const after = await db.select().from(chatMessages);
        expect(after).toHaveLength(10);
        const changed = after.filter(row => before.find(b => b.position === row.position)?.dataHash !== row.dataHash);
        expect(changed.map(r => r.position)).toEqual([3]);
        expect((await readJson('s1')).chatThread).toEqual(thread);
    });

    it('PATCH merges top-level fields and keeps arrays it was not sent', async () => {
        await pgSessionStore.patch(base as any);
        await pgSessionStore.patch({ id: 's1', title: 'Renombrada', isRenamed: true } as any);
        const session = await readJson('s1');
        expect(session).toEqual({ ...base, title: 'Renombrada', isRenamed: true });
    });

    it('PUT replaces the session, dropping arrays it no longer has', async () => {
        await pgSessionStore.patch(base as any);
        await pgSessionStore.putMany([{ id: 's1', title: 'Reemplazo', messageCount: 0 } as any]);
        expect(await readJson('s1')).toEqual({ id: 's1', title: 'Reemplazo', messageCount: 0 });
        expect(await db.select().from(chatMessages)).toHaveLength(0);
    });

    it('deletes a session with its rows', async () => {
        await pgSessionStore.patch(base as any);
        await pgSessionStore.remove('s1');
        expect(await readJson('s1')).toBeNull();
        expect(await db.select().from(chatMessages)).toHaveLength(0);
    });
});

describe('pgSessionStore deltas', () => {
    let reset: () => Promise<void>;
    let close: () => Promise<void>;

    beforeAll(async () => {
        ({ reset, close } = await useTestDb());
    });

    beforeEach(async () => {
        await reset();
    });

    afterAll(async () => {
        await close();
    });

    const full = {
        id: 'd1',
        title: 'Delta',
        blocks: [{ type: 'Paragraph', text: 'a' }],
        chatThread: [{ text: 'm0' }, { text: 'm1' }, { text: 'm2' }],
        checkpoints: [{ id: 'c0' }],
        canvasHistory: [{ blocks: [] }],
    };

    it('applies changed fields and elements on top of the base revision', async () => {
        const revision = await pgSessionStore.patch(full as any);
        const next = await pgSessionStore.patchDelta({ id: 'd1', title: 'Cambiado' } as any, {
            baseRevision: revision,
            collections: { chatThread: { length: 4, items: [[1, { text: 'm1b' }], [3, { text: 'm3' }]] } },
        });
        expect(next).toBe(revision + 1);
        expect(await readJson('d1')).toEqual({
            ...full,
            title: 'Cambiado',
            chatThread: [{ text: 'm0' }, { text: 'm1b' }, { text: 'm2' }, { text: 'm3' }],
        });
        expect((await pgSessionStore.list())[0]).toMatchObject({ messageCount: 4, title: 'Cambiado' });
    });

    it('trims arrays to the new length', async () => {
        const revision = await pgSessionStore.patch(full as any);
        await pgSessionStore.patchDelta({ id: 'd1' } as any, { baseRevision: revision, collections: { chatThread: { length: 1, items: [] } } });
        expect((await readJson('d1')).chatThread).toEqual([{ text: 'm0' }]);
    });

    it('rejects a stale base revision without writing anything', async () => {
        const revision = await pgSessionStore.patch(full as any);
        await pgSessionStore.patch({ id: 'd1', title: 'Otro cliente' } as any);
        await expect(pgSessionStore.patchDelta({ id: 'd1', title: 'Viejo' } as any, { baseRevision: revision, collections: {} }))
            .rejects.toBeInstanceOf(SessionRevisionMismatchError);
        expect((await readJson('d1')).title).toBe('Otro cliente');
    });

    it('rejects a delta that assumes elements the server does not have', async () => {
        const revision = await pgSessionStore.patch(full as any);
        await expect(pgSessionStore.patchDelta({ id: 'd1' } as any, { baseRevision: revision, collections: { chatThread: { length: 6, items: [[5, { text: 'm5' }]] } } }))
            .rejects.toBeInstanceOf(SessionRevisionMismatchError);
        expect((await readJson('d1')).chatThread).toHaveLength(3);
    });

    it('reports the revision when reading', async () => {
        const revision = await pgSessionStore.patch(full as any);
        expect((await pgSessionStore.read('d1'))?.revision).toBe(revision);
    });
});
