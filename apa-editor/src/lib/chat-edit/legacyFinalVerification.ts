import { verifyEditWithAi, shouldVerifyEdit } from '@/lib/editVerifier';
import { verifyGeneratedBlocks } from './generatedBlocksVerifier';
import { addStep, type ReasoningStep, type ThinkingChain } from '@/lib/thinkingChain';
import type { EditScope } from '@/lib/prompts';

export async function emitLegacyFinalVerification(params: {
    finalBlocks: any[] | null;
    originalBlocks: any[] | null | undefined;
    editScope: EditScope;
    parsedOps: unknown;
    generationStep: ReasoningStep;
    chain: ThinkingChain;
    intentMessage: string;
    effectiveMessage: string;
    callModelForSummary: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>;
    send: (data: object) => Promise<void>;
    documentFormat?: unknown;
}): Promise<void> {
    const originalBlocks = params.originalBlocks ?? [];
    const ops = Array.isArray(params.parsedOps) ? params.parsedOps : null;
    const opCount = ops ? ops.length : 0;

    if (params.finalBlocks) {
        await params.send({ reasoning_step: { ...params.generationStep, status: 'completed', outcome: 'ok' } });
        const verificationData = verifyGeneratedBlocks(
            originalBlocks,
            params.finalBlocks,
            params.editScope,
            ops,
            { documentFormat: params.documentFormat },
        );

        const verifyStep = addStep(params.chain, {
            phase: 'verify',
            label: verificationData.passed ? 'Verificacion completada' : 'Verificacion con advertencias',
            detail: verificationData.checks.map(c => `${c.name}: ${c.result}`).join(' | '),
            outcome: verificationData.passed ? 'ok' : 'partial',
        });
        await params.send({ reasoning_step: verifyStep });
        await params.send({ verification_result: verificationData });
    } else {
        await params.send({ reasoning_step: { ...params.generationStep, status: 'completed', outcome: 'ok' } });
    }

    if (params.finalBlocks && shouldVerifyEdit(params.editScope, opCount)) {
        verifyEditWithAi({
            originalBlocks,
            finalBlocks: params.finalBlocks,
            userMessage: params.intentMessage || params.effectiveMessage,
            editScope: params.editScope,
            opCount,
            callModel: params.callModelForSummary,
            documentFormat: params.documentFormat,
        }).then(result => {
            if (!result.passed && result.issues.length > 0) {
                params.send({ verification_ai: result }).catch(() => { });
            }
        }).catch(() => { });
    }

    const changedBlockCount = params.finalBlocks
        ? Array.from({ length: Math.max(originalBlocks.length, params.finalBlocks.length) })
            .filter((_, i) => JSON.stringify(originalBlocks[i] ?? null) !== JSON.stringify(params.finalBlocks?.[i] ?? null))
            .length
        : 0;
    const opsCount = ops ? ops.length : changedBlockCount;
    const reflectDetail = params.finalBlocks
        ? `${opsCount} operacion${opsCount !== 1 ? 'es' : ''} aplicada${opsCount !== 1 ? 's' : ''} al documento`
        : 'Respuesta generada sin modificar el documento';
    const legacyBlocksReflectDetail = params.finalBlocks && !ops
        ? `${changedBlockCount} bloque${changedBlockCount !== 1 ? 's' : ''} cambiado${changedBlockCount !== 1 ? 's' : ''} (total: ${params.finalBlocks.length})`
        : null;
    const reflectStep = addStep(params.chain, {
        phase: 'reflect',
        label: params.finalBlocks ? 'Cambios aplicados' : 'Sin cambios necesarios',
        detail: legacyBlocksReflectDetail ?? reflectDetail,
        outcome: 'ok',
    });
    await params.send({ reasoning_step: reflectStep });
}
