import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from './helpers/pgliteDb';
import { currentOwnerId, LOCAL_OWNER_ID, MissingOwnerError, runAsOwner } from '../src/lib/auth/owner';
import { pgSessionStore, SessionOwnedByAnotherUserError } from '../src/lib/storage/pgSessionStore';
import { sessionFolderStore } from '../src/lib/storage/sessionFolderStore';
import { listVersions, restoreVersion, snapshotVersion } from '../src/lib/documentVersionStore';
import { deleteMedia, mediaId, readJob, readMedia, saveJob, saveMedia } from '../src/lib/media/store';
import { chatJobsStore } from '../src/lib/chat-edit/chatJobsStore';
import { acknowledgeAnyChatJob, cancelChatJob, listAllChatJobs, resetChatJobsForTest, startChatJob, subscribeAnyChatJob } from '../src/lib/chat-edit/chatJobs';
import type { MediaJob } from '../src/lib/media/types';

const ana = <T>(fn: () => T) => runAsOwner('user-ana', fn);
const beto = <T>(fn: () => T) => runAsOwner('user-beto', fn);

async function readSession(id: string) {
    const result = await pgSessionStore.read(id);
    return result ? JSON.parse(await new Response(result.body).text()) : null;
}

describe('owner scope', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('falls back to the local owner only in the personal edition', () => {
        expect(currentOwnerId()).toBe(LOCAL_OWNER_ID);
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
        expect(() => currentOwnerId()).toThrow(MissingOwnerError);
        expect(ana(() => currentOwnerId())).toBe('user-ana');
    });

    it('keeps the owner across awaits', async () => {
        const owner = await ana(async () => {
            await new Promise(resolve => setTimeout(resolve, 5));
            return currentOwnerId();
        });
        expect(owner).toBe('user-ana');
    });
});

describe('data isolation between accounts', () => {
    let reset: () => Promise<void>;
    let close: () => Promise<void>;
    let stateDir: string;

    beforeAll(async () => {
        ({ reset, close } = await useTestDb());
    });

    beforeEach(async () => {
        resetChatJobsForTest();
        await reset();
        stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'editor-owners-'));
        vi.stubEnv('APA_EDITOR_STATE_DIR', stateDir);
        vi.stubEnv('NEXT_PUBLIC_APA_EDITOR_EDITION', 'commercial');
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await fs.rm(stateDir, { recursive: true, force: true });
    });

    afterAll(async () => {
        await close();
    });

    it('lists, reads and deletes only the owner\'s sessions', async () => {
        await ana(() => pgSessionStore.patch({ id: 's-ana', title: 'Tesis de Ana', chatThread: [{ text: 'hola' }] } as any));
        await beto(() => pgSessionStore.patch({ id: 's-beto', title: 'SRS de Beto' } as any));

        expect((await ana(() => pgSessionStore.list())).map(s => s.id)).toEqual(['s-ana']);
        expect((await beto(() => pgSessionStore.list())).map(s => s.id)).toEqual(['s-beto']);
        expect(await beto(() => readSession('s-ana'))).toBeNull();

        await beto(() => pgSessionStore.remove('s-ana'));
        expect(await ana(() => readSession('s-ana'))).toMatchObject({ title: 'Tesis de Ana', chatThread: [{ text: 'hola' }] });
    });

    it('refuses to overwrite another owner\'s session id', async () => {
        await ana(() => pgSessionStore.patch({ id: 'shared-id', title: 'De Ana' } as any));
        await expect(beto(() => pgSessionStore.patch({ id: 'shared-id', title: 'Pisado' } as any))).rejects.toThrow(SessionOwnedByAnotherUserError);
        await expect(beto(() => pgSessionStore.putMany([{ id: 'shared-id', title: 'Pisado' } as any]))).rejects.toThrow(SessionOwnedByAnotherUserError);
        await expect(beto(() => pgSessionStore.patchDelta({ id: 'shared-id' } as any, { baseRevision: 1, collections: {} }))).rejects.toThrow(SessionOwnedByAnotherUserError);
        expect(await ana(() => readSession('shared-id'))).toMatchObject({ title: 'De Ana' });
    });

    it('keeps folder lists apart, even with the same folder ids', async () => {
        await ana(() => sessionFolderStore().replace([{ id: 'f1', name: 'Tesis', createdAt: 1 }]));
        await beto(() => sessionFolderStore().replace([{ id: 'f1', name: 'Ingeniería', createdAt: 2 }, { id: 'f2', name: 'Otra', createdAt: 3 }]));
        await beto(() => sessionFolderStore().replace([{ id: 'f2', name: 'Otra', createdAt: 3 }]));
        expect(await ana(() => sessionFolderStore().list())).toEqual([{ id: 'f1', name: 'Tesis', createdAt: 1 }]);
        expect(await beto(() => sessionFolderStore().list())).toEqual([{ id: 'f2', name: 'Otra', createdAt: 3 }]);
    });

    it('scopes document versions by owner for the same session id', async () => {
        const version = await ana(() => snapshotVersion('doc', [{ type: 'Paragraph', text: 'de Ana' }], 'm'));
        expect(await beto(() => listVersions('doc'))).toEqual([]);
        expect(await beto(() => restoreVersion('doc', version!.id))).toBeNull();
        expect(await ana(() => restoreVersion('doc', version!.id))).toEqual([{ type: 'Paragraph', text: 'de Ana' }]);
    });

    it('gives each owner their own copy of the same file', async () => {
        const bytes = Buffer.from('# Apuntes\n');
        const mine = await ana(() => saveMedia(bytes, 'notas.md', 'text/markdown'));
        const theirs = await beto(() => saveMedia(bytes, 'notas.md', 'text/markdown'));
        expect(mine.id).not.toBe(theirs.id);
        expect(mine.id).toBe(mediaId('user-ana', 'text/markdown', bytes));
        // The local owner keeps the unsalted hash, so ids saved before accounts stay valid.
        expect(mediaId(LOCAL_OWNER_ID, 'text/markdown', bytes)).not.toBe(mine.id);

        await expect(beto(() => readMedia(mine.id))).rejects.toMatchObject({ status: 404 });
        await beto(() => deleteMedia(mine.id));
        expect((await ana(() => readMedia(mine.id))).bytes.toString()).toBe('# Apuntes\n');

        await beto(() => deleteMedia(theirs.id));
        await expect(beto(() => readMedia(theirs.id))).rejects.toMatchObject({ status: 404 });
        expect((await ana(() => readMedia(mine.id))).attachment.name).toBe('notas.md');
    });

    it('never lets another owner read or overwrite a media job', async () => {
        const job = { id: '11111111-1111-4111-8111-111111111111', status: 'pending', updatedAt: 'a' } as MediaJob;
        await ana(() => saveJob(job));
        await expect(beto(() => readJob(job.id))).rejects.toMatchObject({ status: 404 });
        await beto(() => saveJob({ ...job, status: 'cancelled', updatedAt: 'b' } as MediaJob));
        expect((await ana(() => readJob(job.id))).status).toBe('pending');
    });

    it('shows chat jobs only to their owner, live and after a restart', async () => {
        const job = ana(() => startChatJob({ sessionId: 's', run: async ({ send }) => { await send({ text: 'hola' }); } }));
        await new Promise(resolve => setTimeout(resolve, 10));

        expect((await beto(() => listAllChatJobs())).map(j => j.id)).toEqual([]);
        expect(await beto(() => subscribeAnyChatJob(job.id))).toBeNull();
        expect(beto(() => cancelChatJob(job.id))).toBe(false);
        expect(await beto(() => acknowledgeAnyChatJob(job.id))).toBe(false);
        expect((await ana(() => listAllChatJobs())).map(j => j.id)).toEqual([job.id]);

        // After a restart only the stored copy is left.
        await chatJobsStore.drain();
        resetChatJobsForTest();
        expect(await beto(() => listAllChatJobs())).toEqual([]);
        expect(await beto(() => subscribeAnyChatJob(job.id))).toBeNull();
        expect(await beto(() => acknowledgeAnyChatJob(job.id))).toBe(false);
        expect((await ana(() => listAllChatJobs())).map(j => j.id)).toEqual([job.id]);
        expect(await ana(() => acknowledgeAnyChatJob(job.id))).toBe(true);
    });
});
