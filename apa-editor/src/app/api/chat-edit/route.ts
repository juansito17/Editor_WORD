import { apiRoute } from '@/lib/auth/apiRoute';
import { createChatEditResponse } from '@/lib/chat-edit/chatEditRouteHandler';

// POST /api/chat-edit: one chat turn handled by the agent loop.
export const POST = apiRoute(createChatEditResponse, { aiRequest: true });
