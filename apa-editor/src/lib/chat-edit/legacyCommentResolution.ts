import { addStep } from '@/lib/thinkingChain';
import type { ThinkingChain } from '@/lib/thinkingChain';
import type { ToolCall } from './plannerToolDeclarations';
import { markLegacyToolExecuted } from './toolExecutionTracker';

export type CompressedReviewComment = {
    id: string;
    t: string;
    b: number[];
};

export function buildLegacyResolveCommentsContext(params: {
    solvingComment: unknown;
    compressedComments: unknown;
    skillContext: string;
}): {
    skillContext: string;
    commentCount: number;
} {
    if (params.solvingComment) {
        return { skillContext: params.skillContext, commentCount: 0 };
    }

    const compressed: CompressedReviewComment[] = Array.isArray(params.compressedComments)
        ? params.compressedComments as CompressedReviewComment[]
        : [];
    if (compressed.length === 0) {
        return { skillContext: params.skillContext, commentCount: 0 };
    }

    const commentLines = compressed
        .map(comment => `  - id:"${comment.id}" | bloques:[${comment.b.join(',')}] | "${comment.t}"`)
        .join('\n');

    return {
        commentCount: compressed.length,
        skillContext: `${params.skillContext}\n\nCOMENTARIOS DE REVISION PENDIENTES:\n${commentLines}\n\nResuelve los que sean aplicables segun el mensaje del usuario e incluye sus IDs en resolved_comment_ids del JSON.`,
    };
}

export async function handleLegacyResolveCommentsTool(params: {
    call: ToolCall;
    solvingComment: unknown;
    compressedComments: unknown;
    skillContext: string;
    chain: ThinkingChain;
    send: (data: Record<string, unknown>) => Promise<void>;
    markStep: (call: object, status: 'running' | 'completed') => Promise<void>;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
}): Promise<{
    skillContext: string;
}> {
    await params.markStep(params.call, 'running');
    const commentContextResult = buildLegacyResolveCommentsContext({
        solvingComment: params.solvingComment,
        compressedComments: params.compressedComments,
        skillContext: params.skillContext,
    });
    if (commentContextResult.commentCount > 0) {
        const commentStep = addStep(params.chain, {
            phase: 'execute',
            label: `Cargando ${commentContextResult.commentCount} comentarios pendientes`,
            detail: 'Contexto de revision disponible para el editor',
            toolName: params.call.name,
            outcome: 'ok',
        });
        await params.send({
            reasoning_step: commentStep,
            thought: `Procesando ${commentContextResult.commentCount} comentarios de revision pendientes.`,
        });
    }
    markLegacyToolExecuted(params.call, params.executedToolNames, params.executedToolKeys);

    return {
        skillContext: commentContextResult.skillContext,
    };
}
