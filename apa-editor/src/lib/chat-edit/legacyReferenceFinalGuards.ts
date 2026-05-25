import type { SectionInfo } from '@/lib/prompts';
import { addStep, type ReasoningStep, type ThinkingChain } from '@/lib/thinkingChain';
import { analyzeReferenceScopeEdit } from './referenceScopeGuard';
import { analyzeReferenceUrlDomainChanges } from './referenceUrlUtils';

export type LegacyReferenceFinalGuardResult =
    | { action: 'ok' }
    | { action: 'retry'; retryGenContext: string };

export async function runLegacyReferenceFinalGuards(params: {
    finalBlocks: any[] | null;
    originalBlocks: any[] | null | undefined;
    editScope: string;
    sectionInfo: SectionInfo | null | undefined;
    parsedOps: unknown;
    generationAttempt: number;
    generationStep: ReasoningStep;
    chain: ThinkingChain;
    verifyContext: string;
    evidenceText: string;
    send: (data: object) => Promise<void>;
}): Promise<LegacyReferenceFinalGuardResult> {
    if (!params.finalBlocks || params.editScope !== 'references') {
        return { action: 'ok' };
    }

    const originalBlocks = params.originalBlocks ?? [];
    const opCount = Array.isArray(params.parsedOps) ? params.parsedOps.length : 0;

    if (!params.sectionInfo) {
        const referenceScopeAnalysis = analyzeReferenceScopeEdit(originalBlocks, params.finalBlocks, opCount);
        if (referenceScopeAnalysis.tooBroad && params.generationAttempt < 2) {
            await emitReferenceRetry(params, {
                label: 'Reintentando - alcance excesivo',
                detail: referenceScopeAnalysis.detail,
            });
            return {
                action: 'retry',
                retryGenContext: [
                    '\n\n[CORRECCION AUTOMATICA: tu edicion de referencias afecto demasiados bloques del documento.]',
                    `Diagnostico: ${referenceScopeAnalysis.detail}`,
                    'En este intento debes limitarte a la bibliografia existente.',
                    'Reglas obligatorias:',
                    '- Modifica solo bloques Reference o URLs dentro de referencias.',
                    '- No reescribas el documento completo.',
                    '- Si solo cambia una URL dentro de una referencia, usa patch_text o modify sobre ese bloque puntual.',
                    '- No cambies parrafos, headings ni secciones fuera de References.',
                ].join('\n'),
            };
        }
    }

    const suspiciousUrlChanges = analyzeReferenceUrlDomainChanges({
        originalBlocks,
        finalBlocks: params.finalBlocks,
        verifyContext: params.verifyContext,
        evidenceText: params.evidenceText,
    });
    if (suspiciousUrlChanges.suspicious && params.generationAttempt < 2) {
        await emitReferenceRetry(params, {
            label: 'Reintentando - URL sospechosa',
            detail: suspiciousUrlChanges.detail,
        });
        return {
            action: 'retry',
            retryGenContext: [
                '\n\n[CORRECCION AUTOMATICA: cambiaste una URL de referencia por un dominio sospechoso o no respaldado.]',
                `Diagnostico: ${suspiciousUrlChanges.detail}`,
                'Reglas obligatorias para este reintento:',
                '- No sustituyas una URL cuyo dominio original ya estaba activo, salvo evidencia externa inequivoca del mismo recurso.',
                '- No cambies a un dominio que no aparezca en la evidencia obtenida por check_link_connectivity/web_search/verify_reference_content_APA7.',
                '- Si la URL original ya funcionaba, conservala.',
                '- Si necesitas corregir una referencia, cambia solo el bloque puntual afectado.',
            ].join('\n'),
        };
    }

    return { action: 'ok' };
}

async function emitReferenceRetry(
    params: {
        generationStep: ReasoningStep;
        chain: ThinkingChain;
        send: (data: object) => Promise<void>;
    },
    retry: { label: string; detail: string },
): Promise<void> {
    await params.send({ reasoning_step: { ...params.generationStep, status: 'completed', outcome: 'failed' } });
    const retryStep = addStep(params.chain, {
        phase: 'reflect',
        label: retry.label,
        detail: retry.detail,
        outcome: 'failed',
    });
    await params.send({ reasoning_step: retryStep });
}
