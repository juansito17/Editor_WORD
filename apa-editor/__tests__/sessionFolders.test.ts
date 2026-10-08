import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from './helpers/pgliteDb';
import { pgSessionStore } from '../src/lib/storage/pgSessionStore';
import { parseSessionFolders, sessionFolderStore } from '../src/lib/storage/sessionFolderStore';

describe('session folders', () => {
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

    it('replaces the folder list and keeps its order', async () => {
        await sessionFolderStore().replace([
            { id: 'b', name: 'Investigación', createdAt: 2 },
            { id: 'a', name: 'UrabáGo', createdAt: 1 },
        ]);
        await sessionFolderStore().replace([
            { id: 'a', name: 'UrabáGo', createdAt: 1 },
            { id: 'c', name: 'Poli 2026-2', createdAt: 3 },
        ]);
        expect(await sessionFolderStore().list()).toEqual([
            { id: 'a', name: 'UrabáGo', createdAt: 1 },
            { id: 'c', name: 'Poli 2026-2', createdAt: 3 },
        ]);
    });

    it('keeps which folders are pinned', async () => {
        await sessionFolderStore().replace([
            { id: 'a', name: 'UrabáGo', createdAt: 1, pinned: true },
            { id: 'b', name: 'Investigación', createdAt: 2 },
        ]);
        expect(await sessionFolderStore().list()).toEqual([
            { id: 'a', name: 'UrabáGo', createdAt: 1, pinned: true },
            { id: 'b', name: 'Investigación', createdAt: 2 },
        ]);
        expect(parseSessionFolders([{ id: 'a', name: 'x', pinned: 'yes' }])).toEqual([
            expect.not.objectContaining({ pinned: expect.anything() }),
        ]);
    });

    it('lists the folder of each session and clears it with null', async () => {
        await pgSessionStore.patch({ id: 's1', title: 'Chat', createdAt: 1, chatThread: [] } as any);
        await pgSessionStore.patch({ id: 's1', folderId: 'a' } as any);
        expect((await pgSessionStore.list())[0]).toMatchObject({ id: 's1', title: 'Chat', folderId: 'a' });

        await pgSessionStore.patch({ id: 's1', folderId: null } as any);
        expect((await pgSessionStore.list())[0].folderId).toBeUndefined();
    });

    it('rejects malformed folder lists', () => {
        expect(parseSessionFolders({})).toBeNull();
        expect(parseSessionFolders([{ id: 'a', name: '  ' }])).toBeNull();
        expect(parseSessionFolders([{ id: 'a', name: 'x' }, { id: 'a', name: 'y' }])).toBeNull();
        expect(parseSessionFolders([{ id: '../x', name: 'x' }])).toBeNull();
        expect(parseSessionFolders([{ id: 'a', name: '  Tesis  ', createdAt: 5 }])).toEqual([{ id: 'a', name: 'Tesis', createdAt: 5 }]);
    });
});
