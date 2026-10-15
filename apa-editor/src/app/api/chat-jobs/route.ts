import {
    acknowledgeAnyChatJob,
    cancelChatJob,
    CHAT_JOB_ID_RE,
    chatJobStreamResponse,
    listAllChatJobs,
    subscribeAnyChatJob,
} from '@/lib/chat-edit/chatJobs';
import { apiRoute } from '@/lib/auth/apiRoute';

/**
 * GET /api/chat-jobs: chat turns running (or finished but not yet saved by the client).
 * GET /api/chat-jobs?id=X&from=N: re-attach to a job's event stream from event N.
 * POST /api/chat-jobs { action: 'cancel' | 'ack', id }.
 */
async function handleGET(req: Request) {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    if (!id) return Response.json(await listAllChatJobs());
    if (!CHAT_JOB_ID_RE.test(id)) return Response.json({ error: 'Invalid id' }, { status: 400 });
    const stream = await subscribeAnyChatJob(id, Number(searchParams.get('from') ?? 0));
    if (!stream) return Response.json({ error: 'Not found' }, { status: 404 });
    return chatJobStreamResponse(stream, id);
}

async function handlePOST(req: Request) {
    let body: { action?: unknown; id?: unknown };
    try {
        body = await req.json();
    } catch {
        return Response.json({ error: 'Invalid JSON' }, { status: 400 });
    }
    const id = typeof body.id === 'string' ? body.id : '';
    if (!CHAT_JOB_ID_RE.test(id)) return Response.json({ error: 'Invalid id' }, { status: 400 });
    if (body.action === 'cancel') return Response.json({ ok: cancelChatJob(id) });
    if (body.action === 'ack') return Response.json({ ok: await acknowledgeAnyChatJob(id) });
    return Response.json({ error: 'Unknown action' }, { status: 400 });
}

export const GET = apiRoute(handleGET);
export const POST = apiRoute(handlePOST);
