import { afterEach, describe, expect, it } from 'vitest';
import {
    acknowledgeChatJob,
    cancelChatJob,
    getChatJob,
    listChatJobs,
    resetChatJobsForTest,
    startChatJob,
    subscribeChatJob,
} from '../src/lib/chat-edit/chatJobs';

async function readAll(stream: ReadableStream<Uint8Array>): Promise<any[]> {
    const text = await new Response(stream).text();
    return text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
}

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    return { promise, resolve };
}

afterEach(() => resetChatJobsForTest());

describe('chat jobs', () => {
    it('keeps running after the first reader leaves and replays every event to a new reader', async () => {
        const gate = deferred();
        const job = startChatJob({
            id: 'job-1',
            sessionId: 'session-1',
            context: { userMsg: 'hola' },
            run: async ({ send }) => {
                await send({ delta: 'uno' });
                await gate.promise;
                await send({ explanation: 'listo' });
            },
        });
        expect(job.id).toBe('job-1');

        // The first reader disconnects (chat switched, page reloaded).
        await subscribeChatJob('job-1')!.cancel();
        expect(getChatJob('job-1')?.status).toBe('running');

        gate.resolve();
        const events = await readAll(subscribeChatJob('job-1')!);
        expect(events).toEqual([{ delta: 'uno' }, { explanation: 'listo' }, { job_end: 'done' }]);
        expect(getChatJob('job-1')).toMatchObject({ status: 'done', sessionId: 'session-1', context: { userMsg: 'hola' } });
    });

    it('resumes a stream from the given event index', async () => {
        startChatJob({
            id: 'job-2',
            run: async ({ send }) => {
                await send({ delta: 'a' });
                await send({ delta: 'b' });
            },
        });
        await readAll(subscribeChatJob('job-2')!);
        expect(await readAll(subscribeChatJob('job-2', 1)!)).toEqual([{ delta: 'b' }, { job_end: 'done' }]);
    });

    it('marks a job whose turn reported an error', async () => {
        startChatJob({
            id: 'job-3',
            run: async ({ send, markFailed }) => {
                markFailed();
                await send({ error: 'boom' });
            },
        });
        const events = await readAll(subscribeChatJob('job-3')!);
        expect(events.at(-1)).toEqual({ job_end: 'error' });
    });

    it('cancels a running job and aborts its signal', async () => {
        let aborted = false;
        startChatJob({
            id: 'job-4',
            run: ({ signal }) => new Promise<void>(resolve => {
                signal.addEventListener('abort', () => { aborted = true; resolve(); });
            }),
        });
        expect(cancelChatJob('job-4')).toBe(true);
        expect(aborted).toBe(true);
        const events = await readAll(subscribeChatJob('job-4')!);
        expect(events).toEqual([{ cancelled: true }, { job_end: 'cancelled' }]);
    });

    it('drops a finished job once the client acknowledges it, but never a running one', async () => {
        const gate = deferred();
        startChatJob({ id: 'job-5', run: () => gate.promise });
        expect(acknowledgeChatJob('job-5')).toBe(false);
        gate.resolve();
        await readAll(subscribeChatJob('job-5')!);
        expect(acknowledgeChatJob('job-5')).toBe(true);
        expect(listChatJobs()).toEqual([]);
        expect(subscribeChatJob('job-5')).toBeNull();
    });

    it('ignores unsafe ids and generates its own', () => {
        const job = startChatJob({ id: '../etc', run: async () => { } });
        expect(job.id).not.toBe('../etc');
        expect(job.id).toMatch(/^[A-Za-z0-9_-]+$/);
    });
});
