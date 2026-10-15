import { preflightChatMedia } from '@/lib/media/preflight';
import { mediaHttpError } from '@/lib/media/store';
import { apiRoute } from '@/lib/auth/apiRoute';
export const runtime = 'nodejs';
async function handlePOST(req: Request) {
    try { await preflightChatMedia(await req.json()); return Response.json({ valid: true }); }
    catch (error) { return mediaHttpError(error); }
}

export const POST = apiRoute(handlePOST);
