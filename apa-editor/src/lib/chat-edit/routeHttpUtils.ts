import { calculateGeminiCost, type GeminiUsageMetadata } from '@/lib/geminiCostCalculator';

export type ChatEditErrorKind =
    | 'rate_limit'
    | 'auth'
    | 'auth_permanent'
    | 'billing'
    | 'context_overflow'
    | 'timeout'
    | 'unknown';

export function sse(data: object): string {
    return `data: ${JSON.stringify(data)}\n\n`;
}

export function isStreamAbortError(error: unknown): boolean {
    const message = String((error as any)?.message ?? error ?? '').toLowerCase();
    return message.includes('responseaborted')
        || message.includes('aborted')
        || message.includes('invalid state: writablestream is closed');
}

export function createSseStreamSender(writer: WritableStreamDefaultWriter<Uint8Array>) {
    const encoder = new TextEncoder();
    let streamAborted = false;

    const send = async (data: object) => {
        if (streamAborted) return;
        try {
            await writer.write(encoder.encode(sse(data)));
        } catch (error) {
            if (isStreamAbortError(error)) {
                streamAborted = true;
                throw error;
            }
            throw error;
        }
    };

    return {
        send,
        isAborted: () => streamAborted,
    };
}

export function attachElapsedTimeToCostInfo(data: object, startedAtMs: number, nowMs = Date.now()): object {
    if (!data || typeof data !== 'object' || !('cost_info' in data)) return data;
    const costInfo = (data as { cost_info?: unknown }).cost_info;
    if (!costInfo || typeof costInfo !== 'object') return data;

    return {
        ...data,
        cost_info: {
            ...costInfo,
            durationMs: Math.max(0, nowMs - startedAtMs),
        },
    };
}

export async function sendGeminiCostInfo(params: {
    capturedUsageInfo: { model: string; usage: GeminiUsageMetadata } | null;
    send: (data: object) => Promise<void>;
    info: (message: string) => void;
}): Promise<void> {
    if (!params.capturedUsageInfo) return;

    const costBreakdown = calculateGeminiCost(params.capturedUsageInfo.model, params.capturedUsageInfo.usage);
    if (!costBreakdown) return;

    params.info(`[cost] ${costBreakdown.model}: ${costBreakdown.inputTokens} in + ${costBreakdown.outputTokens} out = ${costBreakdown.totalCost} ${costBreakdown.currency}`);
    await params.send({
        cost_info: {
            model: costBreakdown.model,
            inputTokens: costBreakdown.inputTokens,
            outputTokens: costBreakdown.outputTokens,
            cacheHitTokens: costBreakdown.cacheHitTokens,
            billableInputTokens: costBreakdown.billableInputTokens,
            inputCost: costBreakdown.inputCost,
            outputCost: costBreakdown.outputCost,
            totalCost: costBreakdown.totalCost,
            currency: costBreakdown.currency,
        },
    });
}

export function buildCommentResolutionContext(
    solving: { id: string; text: string; blockIndices: number[]; selection: string } | undefined,
    related: { id: string; text: string; blockIndices: number[] }[],
): string {
    if (!solving) return '';
    const lines: string[] = [
        '\n\nCONTEXTO DE RESOLUCION DE COMENTARIOS:',
        `Comentario principal (id: "${solving.id}"): "${solving.text}"`,
        `Fragmento: "${String(solving.selection).slice(0, 200)}"`,
    ];
    if (related?.length > 0) {
        lines.push('\nComentarios relacionados pendientes (evalua si tu cambio los resuelve tambien):');
        for (const comment of related.slice(0, 5)) {
            lines.push(`  - id:"${comment.id}" | "${comment.text}" | bloques:[${comment.blockIndices.join(',')}]`);
        }
    }
    lines.push('\nSi resuelves algun comentario relacionado, incluye sus IDs en resolved_comment_ids del JSON.');
    return lines.join('\n');
}

export function classifyError(err: any): ChatEditErrorKind {
    const msg = String(err?.message ?? '').toLowerCase();
    const status = err?.status ?? 0;
    const name = String(err?.name ?? '').toLowerCase();
    const code = Number(err?.code ?? 0);
    if (status === 429 || msg.includes('429') || ['quota', 'rate limit', 'resource_exhausted'].some(key => msg.includes(key))) return 'rate_limit';
    if (status === 402 || ['billing', 'payment required', 'insufficient quota'].some(key => msg.includes(key))) return 'billing';
    if ((status === 403 && ['api_key_invalid', 'permission_denied', 'invalid api key'].some(key => msg.includes(key.toLowerCase()))) ||
        msg.includes('api_key_invalid')) return 'auth_permanent';
    if (status === 401 || status === 403 || ['invalid api key', 'permission'].some(key => msg.includes(key))) return 'auth';
    if (['context length', 'token limit', 'too many tokens', 'context window', 'maximum context'].some(key => msg.includes(key))) return 'context_overflow';
    if (
        status === 408
        || code === 23
        || name.includes('timeouterror')
        || name === 'aborterror'
        || ['timeout', 'timed out', 'aborted'].some(key => msg.includes(key))
    ) return 'timeout';
    return 'unknown';
}
