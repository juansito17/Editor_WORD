import { currentOwnerId } from '@/lib/auth/owner';
import { sse } from './routeHttpUtils';
import { chatJobsStore } from './chatJobsStore';

/**
 * Chat turns run as server-side jobs, detached from the HTTP request that started them.
 * Every SSE event is kept in order, so a client that switched chats or reloaded the page
 * can re-attach and replay the turn from any point. Finished jobs stay until the client
 * acknowledges it has saved the result (or until they expire).
 */

export type ChatJobStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface ChatJobSummary {
    id: string;
    sessionId: string;
    status: ChatJobStatus;
    createdAt: number;
    finishedAt?: number;
    eventCount: number;
    /** Opaque data the client needs to replay the turn (user message, chat mode...). */
    context?: unknown;
}

type Listener = (event: string | null) => void;

interface ChatJob extends Omit<ChatJobSummary, 'eventCount'> {
    /** Only this owner can list, re-attach to, cancel or acknowledge the job. */
    ownerId: string;
    events: string[];
    controller: AbortController;
    listeners: Set<Listener>;
}

export const CHAT_JOB_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const FINISHED_JOB_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_FINISHED_JOBS = 100;
const MAX_CONTEXT_CHARS = 200_000;

// Next.js may load each route in its own module instance: the registry lives on globalThis.
const registry: Map<string, ChatJob> = ((globalThis as any).__apaChatJobs ??= new Map<string, ChatJob>());

function summarize(job: ChatJob): ChatJobSummary {
    return {
        id: job.id,
        sessionId: job.sessionId,
        status: job.status,
        createdAt: job.createdAt,
        finishedAt: job.finishedAt,
        eventCount: job.events.length,
        context: job.context,
    };
}

/** The job, when it exists and belongs to the requesting owner. */
function ownJob(id: string): ChatJob | undefined {
    const job = registry.get(id);
    return job && job.ownerId === currentOwnerId() ? job : undefined;
}

function pruneFinishedJobs(now = Date.now()) {
    const finished = [...registry.values()]
        .filter(job => job.status !== 'running')
        .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0));
    finished.forEach((job, index) => {
        if (index >= MAX_FINISHED_JOBS || now - (job.finishedAt ?? now) > FINISHED_JOB_TTL_MS) {
            registry.delete(job.id);
        }
    });
    void chatJobsStore.prune(FINISHED_JOB_TTL_MS, MAX_FINISHED_JOBS);
}

function boundedContext(context: unknown): unknown {
    if (context === undefined) return undefined;
    try {
        return JSON.stringify(context).length <= MAX_CONTEXT_CHARS ? context : undefined;
    } catch {
        return undefined;
    }
}

function push(job: ChatJob, data: object) {
    const event = sse(data);
    job.events.push(event);
    chatJobsStore.event(job.id, event);
    for (const listener of job.listeners) listener(event);
}

function finish(job: ChatJob, status: Exclude<ChatJobStatus, 'running'>) {
    if (job.status !== 'running') return;
    job.status = status;
    job.finishedAt = Date.now();
    // The last event tells a re-attached client the turn is over (and not just a dropped connection).
    push(job, { job_end: status });
    chatJobsStore.finished(job.id, status, job.finishedAt);
    for (const listener of job.listeners) listener(null);
    job.listeners.clear();
}

export interface StartChatJobParams {
    id?: string;
    sessionId?: string;
    context?: unknown;
    run: (params: { send: (data: object) => Promise<void>; signal: AbortSignal; markFailed: () => void }) => Promise<void>;
}

export function startChatJob(params: StartChatJobParams): ChatJobSummary {
    pruneFinishedJobs();
    const ownerId = currentOwnerId();
    const id = params.id && CHAT_JOB_ID_RE.test(params.id) && !registry.has(params.id)
        ? params.id
        : crypto.randomUUID();
    const job: ChatJob = {
        id,
        ownerId,
        sessionId: typeof params.sessionId === 'string' ? params.sessionId : '',
        status: 'running',
        createdAt: Date.now(),
        context: boundedContext(params.context),
        events: [],
        controller: new AbortController(),
        listeners: new Set(),
    };
    registry.set(id, job);
    chatJobsStore.started(summarize(job), ownerId);

    let failed = false;
    const send = async (data: object) => {
        if (job.status === 'running') push(job, data);
    };
    void (async () => {
        try {
            await params.run({ send, signal: job.controller.signal, markFailed: () => { failed = true; } });
            finish(job, job.controller.signal.aborted ? 'cancelled' : failed ? 'error' : 'done');
        } catch {
            finish(job, job.controller.signal.aborted ? 'cancelled' : 'error');
        }
    })();
    return summarize(job);
}

export function getChatJob(id: string): ChatJobSummary | null {
    const job = ownJob(id);
    return job ? summarize(job) : null;
}

export function listChatJobs(): ChatJobSummary[] {
    pruneFinishedJobs();
    const ownerId = currentOwnerId();
    return [...registry.values()].filter(job => job.ownerId === ownerId).map(summarize);
}

export function cancelChatJob(id: string): boolean {
    const job = ownJob(id);
    if (!job || job.status !== 'running') return false;
    push(job, { cancelled: true });
    job.controller.abort();
    finish(job, 'cancelled');
    return true;
}

/** The client saved the result: the job is no longer needed for recovery. */
export function acknowledgeChatJob(id: string): boolean {
    const job = ownJob(id);
    if (!job || job.status === 'running') return false;
    registry.delete(id);
    chatJobsStore.removed(id);
    return true;
}

/**
 * Streams the job's events from `from` on. Closing the stream only detaches this
 * reader: the job keeps running for whoever re-attaches later.
 */
export function subscribeChatJob(id: string, from = 0): ReadableStream<Uint8Array> | null {
    const job = ownJob(id);
    if (!job) return null;
    const encoder = new TextEncoder();
    let listener: Listener | null = null;

    return new ReadableStream<Uint8Array>({
        start(controller) {
            const start = Math.max(0, Math.min(Math.floor(from) || 0, job.events.length));
            for (const event of job.events.slice(start)) controller.enqueue(encoder.encode(event));
            if (job.status !== 'running') {
                controller.close();
                return;
            }
            listener = (event) => {
                try {
                    if (event === null) controller.close();
                    else controller.enqueue(encoder.encode(event));
                } catch {
                    if (listener) job.listeners.delete(listener);
                }
            };
            job.listeners.add(listener);
        },
        cancel() {
            if (listener) job.listeners.delete(listener);
        },
    });
}

export function chatJobStreamResponse(stream: ReadableStream<Uint8Array>, jobId: string): Response {
    return new Response(stream, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Chat-Job-Id': jobId,
        },
    });
}

/** Jobs of this process plus the finished ones persisted before a restart. */
export async function listAllChatJobs(): Promise<ChatJobSummary[]> {
    const live = listChatJobs();
    // Every job of this process, whoever owns it, is excluded: the stored copy of another owner's live job is not a finished one.
    const stored = await chatJobsStore.listStored([...registry.keys()]);
    return [...live, ...stored];
}

export async function acknowledgeAnyChatJob(id: string): Promise<boolean> {
    return acknowledgeChatJob(id) || (!registry.has(id) && await chatJobsStore.acknowledgeStored(id));
}

/** Like `subscribeChatJob`, falling back to replaying a job persisted before a restart. */
export async function subscribeAnyChatJob(id: string, from = 0): Promise<ReadableStream<Uint8Array> | null> {
    const live = subscribeChatJob(id, from);
    if (live) return live;
    const events = await chatJobsStore.readEvents(id, from);
    if (!events) return null;
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
        start(controller) {
            for (const event of events) controller.enqueue(encoder.encode(event));
            controller.close();
        },
    });
}

/** A guest signed in: its live jobs now belong to the account (the stored rows move in `adoptGuestData`). */
export function reassignChatJobs(fromOwnerId: string, toOwnerId: string): void {
    for (const job of registry.values()) if (job.ownerId === fromOwnerId) job.ownerId = toOwnerId;
}

export function resetChatJobsForTest() {
    registry.clear();
    chatJobsStore.resetForTest();
}
