import { preflightChatMedia } from '@/lib/media/preflight';
import { mediaHttpError } from '@/lib/media/store';
export const runtime = 'nodejs';
export async function POST(req: Request) {
    try { await preflightChatMedia(await req.json()); return Response.json({ valid: true }); }
    catch (error) { return mediaHttpError(error); }
}
