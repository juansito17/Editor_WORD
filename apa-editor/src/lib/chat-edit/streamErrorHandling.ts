import { warn } from '@/lib/logger';
import { creditsExhaustedPayload } from '@/lib/billing/meter';
import { classifyError, isStreamAbortError } from './routeHttpUtils';

export async function sendChatEditStreamError(params: {
    error: any;
    send: (data: object) => Promise<void>;
}): Promise<{ streamAborted: boolean }> {
    const err = params.error;
    const safeSend = async (payload: object): Promise<boolean> => {
        try {
            await params.send(payload);
            return false;
        } catch (sendError) {
            if (!isStreamAbortError(sendError)) throw sendError;
            return true;
        }
    };

    // No AI credit left (commercial edition): expected, and never retried.
    const credits = creditsExhaustedPayload(err);
    if (credits) return { streamAborted: await safeSend(credits) };

    const kind = classifyError(err);
    if (kind === 'timeout') {
        warn('Timeout in chat-edit:', err);
    } else {
        console.error('Error in chat-edit:', err);
    }

    if (kind === 'rate_limit' && err?.usageLimit) {
        // The plan's limit resets in minutes or hours: say so, without an automatic retry.
        return { streamAborted: await safeSend({ error: err.message }) };
    }

    if (kind === 'rate_limit') {
        let waitSec = typeof err?.retryAfter === 'number'
            ? Math.max(1, Math.ceil(err.retryAfter))
            : 15;
        return { streamAborted: await safeSend({ error: 'rate_limit', waitSeconds: waitSec }) };
    }

    if (kind === 'timeout') {
        return {
            streamAborted: await safeSend({
                error: 'timeout',
                message: 'La solicitud tardo demasiado. Intenta de nuevo o reduce el alcance del pedido.',
            }),
        };
    }

    if (kind === 'context_overflow') {
        return {
            streamAborted: await safeSend({
                error: 'La conversación superó el contexto máximo del modelo. Pide la tarea por partes (por ejemplo, una sección del documento a la vez), inicia un chat nuevo o elige un modelo con más contexto.',
            }),
        };
    }

    return {
        streamAborted: await safeSend({ error: err?.message ?? 'Error interno del servidor.' }),
    };
}
