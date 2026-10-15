import { and, asc, count, desc, eq, gte, inArray, isNotNull, lt, ne, notInArray } from 'drizzle-orm';
import { currentOwnerId } from '@/lib/auth/owner';
import { getDb, isPostgresEnabled } from '@/lib/db/client';
import { chatJobEvents, chatJobs } from '@/lib/db/schema';
import { warn } from '@/lib/logger';
import type { ChatJobStatus, ChatJobSummary } from './chatJobs';

/**
 * Write-behind persistence of chat jobs, so a finished turn can still be replayed after the
 * server restarts. The in-memory registry in chatJobs.ts stays the source of truth while the
 * process lives; events are batched instead of written one INSERT per token.
 */

const FLUSH_DELAY_MS = 250;
const PRUNE_INTERVAL_MS = 60_000;

type PendingJob = { nextSeq: number; buffer: string[]; timer?: ReturnType<typeof setTimeout> };

type StoreState = { pending: Map<string, PendingJob>; queue: Promise<unknown>; recovered?: Promise<void>; lastPrune?: number };
const state: StoreState = ((globalThis as any).__apaChatJobsStore ??= { pending: new Map(), queue: Promise.resolve() });

function enqueue(operation: () => Promise<unknown>): Promise<void> {
    const run = state.queue.then(operation, operation);
    state.queue = run.catch(error => warn(`[chat-jobs] persistence failed: ${String(error)}`));
    return state.queue.then(() => undefined);
}

/** Jobs still `running` in the database were cut off by a restart: nobody will finish them. */
function recoverInterruptedJobs(): Promise<void> {
    state.recovered ??= (async () => {
        const db = await getDb();
        const live = [...state.pending.keys()];
        await db.update(chatJobs)
            .set({ status: 'error', finishedAt: Date.now() })
            .where(live.length ? and(eq(chatJobs.status, 'running'), notInArray(chatJobs.id, live)) : eq(chatJobs.status, 'running'));
    })().catch(error => {
        state.recovered = undefined;
        throw error;
    });
    return state.recovered;
}

function flushEvents(jobId: string) {
    const pending = state.pending.get(jobId);
    if (!pending || pending.buffer.length === 0) return enqueue(async () => {});
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = undefined;
    const events = pending.buffer.splice(0);
    const firstSeq = pending.nextSeq;
    pending.nextSeq += events.length;
    return enqueue(async () => {
        const db = await getDb();
        await db.insert(chatJobEvents)
            .values(events.map((event, index) => ({ jobId, seq: firstSeq + index, event })))
            .onConflictDoNothing();
    });
}

export const chatJobsStore = {
    started(job: ChatJobSummary, ownerId: string) {
        if (!isPostgresEnabled()) return;
        state.pending.set(job.id, { nextSeq: 0, buffer: [] });
        void enqueue(async () => {
            await recoverInterruptedJobs();
            const db = await getDb();
            await db.insert(chatJobs).values({
                id: job.id,
                ownerId,
                sessionId: job.sessionId,
                status: job.status,
                createdAt: job.createdAt,
                context: job.context ?? null,
            }).onConflictDoNothing();
        });
    },

    event(jobId: string, event: string) {
        const pending = state.pending.get(jobId);
        if (!pending) return;
        pending.buffer.push(event);
        pending.timer ??= setTimeout(() => void flushEvents(jobId), FLUSH_DELAY_MS);
    },

    finished(jobId: string, status: Exclude<ChatJobStatus, 'running'>, finishedAt: number) {
        if (!state.pending.has(jobId)) return;
        void flushEvents(jobId);
        state.pending.delete(jobId);
        void enqueue(async () => {
            const db = await getDb();
            await db.update(chatJobs).set({ status, finishedAt }).where(eq(chatJobs.id, jobId));
        });
    },

    removed(jobId: string) {
        if (!isPostgresEnabled()) return;
        state.pending.delete(jobId);
        void enqueue(async () => {
            const db = await getDb();
            await db.delete(chatJobs).where(eq(chatJobs.id, jobId));
        });
    },

    /** Same retention as the registry: finished jobs live 24 h, at most `maxFinished` of them. */
    async prune(ttlMs: number, maxFinished: number) {
        if (!isPostgresEnabled() || Date.now() - (state.lastPrune ?? 0) < PRUNE_INTERVAL_MS) return;
        state.lastPrune = Date.now();
        await enqueue(async () => {
            const db = await getDb();
            await db.delete(chatJobs).where(and(isNotNull(chatJobs.finishedAt), lt(chatJobs.finishedAt, Date.now() - ttlMs)));
            const keep = db.select({ id: chatJobs.id }).from(chatJobs)
                .where(ne(chatJobs.status, 'running'))
                .orderBy(desc(chatJobs.finishedAt))
                .limit(maxFinished);
            await db.delete(chatJobs).where(and(ne(chatJobs.status, 'running'), notInArray(chatJobs.id, keep)));
        });
    },

    /** Acknowledges a finished job that only exists in the database. */
    async acknowledgeStored(jobId: string): Promise<boolean> {
        if (!isPostgresEnabled()) return false;
        const ownerId = currentOwnerId();
        await state.queue;
        const db = await getDb();
        const deleted = await db.delete(chatJobs)
            .where(and(eq(chatJobs.id, jobId), eq(chatJobs.ownerId, ownerId), ne(chatJobs.status, 'running')))
            .returning({ id: chatJobs.id });
        return deleted.length > 0;
    },

    /** Finished jobs that only exist in the database (the process restarted since). */
    async listStored(excludeIds: string[]): Promise<ChatJobSummary[]> {
        if (!isPostgresEnabled()) return [];
        const ownerId = currentOwnerId();
        await state.queue;
        await recoverInterruptedJobs();
        const db = await getDb();
        const rows = await db.select().from(chatJobs)
            .where(and(eq(chatJobs.ownerId, ownerId), excludeIds.length ? notInArray(chatJobs.id, excludeIds) : undefined))
            .orderBy(desc(chatJobs.createdAt));
        const counts = new Map<string, number>();
        if (rows.length) {
            const grouped = await db.select({ jobId: chatJobEvents.jobId, events: count() }).from(chatJobEvents)
                .where(inArray(chatJobEvents.jobId, rows.map(row => row.id)))
                .groupBy(chatJobEvents.jobId);
            for (const row of grouped) counts.set(row.jobId, row.events);
        }
        return rows.map(row => ({
            id: row.id,
            sessionId: row.sessionId,
            status: row.status as ChatJobStatus,
            createdAt: row.createdAt,
            finishedAt: row.finishedAt ?? undefined,
            eventCount: counts.get(row.id) ?? 0,
            context: row.context ?? undefined,
        }));
    },

    /** Replays a stored job's events from `from` on; null when the job is unknown. */
    async readEvents(jobId: string, from: number): Promise<string[] | null> {
        if (!isPostgresEnabled()) return null;
        const ownerId = currentOwnerId();
        await state.queue;
        const db = await getDb();
        const [job] = await db.select({ id: chatJobs.id }).from(chatJobs).where(and(eq(chatJobs.id, jobId), eq(chatJobs.ownerId, ownerId)));
        if (!job) return null;
        const rows = await db.select({ event: chatJobEvents.event }).from(chatJobEvents)
            .where(and(eq(chatJobEvents.jobId, jobId), gte(chatJobEvents.seq, Math.max(0, Math.floor(from) || 0))))
            .orderBy(asc(chatJobEvents.seq));
        return rows.map(row => row.event);
    },

    /** Waits for every queued write (tests). */
    async drain() {
        for (const jobId of state.pending.keys()) void flushEvents(jobId);
        await state.queue;
    },

    resetForTest() {
        for (const pending of state.pending.values()) if (pending.timer) clearTimeout(pending.timer);
        state.pending.clear();
        state.recovered = undefined;
        state.lastPrune = undefined;
    },
};
