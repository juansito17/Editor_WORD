import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from './helpers/pgliteDb';
import { listVersions, restoreVersion, snapshotVersion } from '../src/lib/documentVersionStore';
import { clearCache, getFromCache, setToCache } from '../src/lib/cacheManager';
import { cacheEntries, chatJobs } from '../src/lib/db/schema';
import { chatJobsStore } from '../src/lib/chat-edit/chatJobsStore';
import {
    acknowledgeAnyChatJob,
    listAllChatJobs,
    resetChatJobsForTest,
    startChatJob,
    subscribeAnyChatJob,
} from '../src/lib/chat-edit/chatJobs';
import type { Db } from '../src/lib/db/client';

describe('Postgres-backed stores', () => {
    let db: Db;
    let reset: () => Promise<void>;
    let close: () => Promise<void>;

    beforeAll(async () => {
        ({ db, reset, close } = await useTestDb());
    });

    beforeEach(async () => {
        resetChatJobsForTest();
        await reset();
    });

    afterAll(async () => {
        await close();
    });

    describe('document versions', () => {
        it('skips duplicates, keeps the last 10 and restores exact blocks', async () => {
            const blocks = [{ type: 'Paragraph', text: 'v0' }];
            const first = await snapshotVersion('doc-1', blocks, 'm0');
            expect(await snapshotVersion('doc-1', blocks, 'igual')).toBeNull();
            for (let i = 1; i < 12; i++) void snapshotVersion('doc-1', [{ type: 'Paragraph', text: `v${i}` }], `m${i}`);
            const last = await snapshotVersion('doc-1', [{ type: 'Paragraph', text: 'final' }], 'final');

            const versions = await listVersions('doc-1');
            expect(versions).toHaveLength(10);
            expect(versions[0].messageSnippet).toBe('final');
            expect(versions[0]).not.toHaveProperty('blocks');
            expect(await restoreVersion('doc-1', last!.id)).toEqual([{ type: 'Paragraph', text: 'final' }]);
            expect(await restoreVersion('doc-1', first!.id)).toBeNull();
        });

        it('snapshots the blocks as they were when called', async () => {
            const blocks = [{ type: 'Paragraph', text: 'antes' }];
            const pending = snapshotVersion('doc-2', blocks, 'm');
            blocks[0].text = 'después';
            const version = await pending;
            expect(await restoreVersion('doc-2', version!.id)).toEqual([{ type: 'Paragraph', text: 'antes' }]);
        });
    });

    describe('cache', () => {
        it('stores, overwrites, expires and clears entries', async () => {
            await setToCache('k1', { a: 1 });
            await setToCache('k1', { a: 2 });
            expect(await getFromCache('k1')).toEqual({ a: 2 });
            await db.update(cacheEntries).set({ ts: 0 });
            expect(await getFromCache('k1')).toBeNull();
            await setToCache('k2', [1]);
            await clearCache();
            expect(await getFromCache('k2')).toBeNull();
        });
    });

    describe('chat jobs', () => {
        it('replays and acknowledges a finished job after the in-memory registry is lost', async () => {
            const job = startChatJob({
                sessionId: 'sess-1',
                context: { prompt: 'hola' },
                run: async ({ send }) => {
                    await send({ text: 'uno' });
                    await send({ text: 'dos' });
                },
            });
            await new Promise(resolve => setTimeout(resolve, 10));
            await chatJobsStore.drain();

            resetChatJobsForTest(); // simulates a server restart

            const listed = await listAllChatJobs();
            expect(listed).toEqual([expect.objectContaining({ id: job.id, sessionId: 'sess-1', status: 'done', eventCount: 3, context: { prompt: 'hola' } })]);

            const stream = await subscribeAnyChatJob(job.id, 1);
            const text = await new Response(stream!).text();
            expect(text).toContain('dos');
            expect(text).not.toContain('uno');
            expect(text).toContain('job_end');

            expect(await acknowledgeAnyChatJob(job.id)).toBe(true);
            expect(await db.select().from(chatJobs)).toHaveLength(0);
        });

        it('marks jobs left running by a previous process as failed', async () => {
            await db.insert(chatJobs).values({ id: 'orphan', sessionId: 's', status: 'running', createdAt: 1 });
            const [job] = await listAllChatJobs();
            expect(job).toMatchObject({ id: 'orphan', status: 'error' });
        });
    });
});
