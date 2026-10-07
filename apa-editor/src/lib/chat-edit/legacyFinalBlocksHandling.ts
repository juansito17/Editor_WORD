import { addStep } from '@/lib/thinkingChain';
import type { ReasoningStep, ThinkingChain } from '@/lib/thinkingChain';
import { snapshotVersion } from '@/lib/documentVersionStore';
import { applyOps } from '@/lib/document-ops/applyOps';
import { CITATION_CONTRACT_HINT, findChangedBlockCitationProblems } from '@/lib/citationContract';
import { isDangerouslyPartialLegacyBlocks } from './responseFormatting';
import { detectRiskyDeleteInsertRewrite } from './toolStepPresentation';
import { resolveImageTokens } from './blockImageTokens';
import { resolveOpsAreSequential } from './opsContract';

export type LegacyFinalBlocksHandlingResult =
    | { action: 'retry'; retryGenContext: string }
    | { action: 'ok'; finalBlocks: any[] | null; opsWarnings: string[] };

function buildFailedOpsRetryContext(params: {
    opsWarnings: string[];
    parsedOps: any[];
    blocks: any[] | null | undefined;
}): string {
    const targetIndices = new Set<number>();
    for (const op of params.parsedOps ?? []) {
        if (typeof op.index === 'number' && op.index >= 0) targetIndices.add(op.index);
        if (typeof op.from === 'number' && op.from >= 0) targetIndices.add(op.from);
        if (typeof op.to === 'number' && op.to >= 0) targetIndices.add(op.to);
    }
    const targetBlocks = (params.blocks ?? []).filter((_b: any, i: number) => targetIndices.has(i));
    const targetLines = targetBlocks.map((block: any) => {
        const idx = Array.isArray(params.blocks) ? params.blocks.indexOf(block) : -1;
        const text = typeof block?.text === 'string' ? block.text : '';
        const metaNote = typeof block?.metadata?.note === 'string' ? block.metadata.note : '';
        const metaTitle = typeof block?.metadata?.title === 'string' ? block.metadata.title : '';
        return `  [${idx}] ${block.type} | text: "${text.slice(0, 300)}" | metadata.note: "${metaNote.slice(0, 300)}" | metadata.title: "${metaTitle.slice(0, 100)}"`;
    });

    return [
        '\n\n[CORRECCION AUTOMATICA: tus ops fallaron - revisa cada motivo; si es una frase de busqueda, no coincide con el texto real del documento.]',
        'Motivos de fallo:',
        ...params.opsWarnings.map(w => `  - ${w}`),
        '',
        'CONTENIDO REAL DE LOS BLOQUES QUE INTENTASTE EDITAR (COPIA LITERALMENTE de aqui el search):',
        ...targetLines,
        '',
        'INSTRUCCIONES PARA ESTE INTENTO:',
        '1. El texto de arriba es el contenido REAL del documento. TU search DEBE ser una subcadena EXACTA de ese texto.',
        '2. Si ves "metadata.note: \"Nota. Elaboracion propia con datos...\"" usa EXACTAMENTE eso como search, NO "Nota. Elaboracion propia." a secas.',
        '3. Si no ves el texto que buscas en los bloques de arriba, NO inventes operaciones - devuelve blocks:null.',
        '4. ALTERNATIVA: Si estas intentando corregir citas, referencias o palabras pegadas, NO uses ops manuales. En su lugar, genera ---JSON--- con {"ops": []} y en la siguiente ronda USA las herramientas especializadas: correct_in_text_citations, correct_references o fix_merged_words. Estas herramientas analizan el documento estructuralmente y no requieren frases exactas.',
        '5. Si el motivo son citas declaradas inválidas, reenvia el bloque con metadata.presentation.citations segun el contrato indicado en el motivo.',
    ].join('\n');
}

async function emitRetry(params: {
    generationStep: ReasoningStep;
    chain: ThinkingChain;
    send: (data: object) => Promise<void>;
    label: string;
    detail: string;
}): Promise<void> {
    await params.send({ reasoning_step: { ...params.generationStep, status: 'completed', outcome: 'failed' } });
    const retryStep = addStep(params.chain, {
        phase: 'reflect',
        label: params.label,
        detail: params.detail,
        outcome: 'failed',
    });
    await params.send({ reasoning_step: retryStep });
}

export async function handleLegacyFinalBlocks(params: {
    parsed: any;
    explanation: string;
    blocks: any[] | null | undefined;
    sectionInfo: { start: number; end: number } | null;
    generationAttempt: number;
    generationStep: ReasoningStep;
    chain: ThinkingChain;
    hasDocument: boolean;
    taskType: string;
    sessionId?: string;
    snapshotMessage: string;
    chatImages: unknown[];
    send: (data: object) => Promise<void>;
}): Promise<LegacyFinalBlocksHandlingResult> {
    let finalBlocks: any[] | null = null;
    let opsWarnings: string[] = [];

    if (Array.isArray(params.parsed.ops) && params.parsed.ops.length > 0 && !params.sectionInfo) {
        const riskyRewrite = detectRiskyDeleteInsertRewrite(params.parsed.ops);
        if (riskyRewrite && params.generationAttempt < 2) {
            await emitRetry({
                generationStep: params.generationStep,
                chain: params.chain,
                send: params.send,
                label: 'Reintentando - edicion masiva bloqueada',
                detail: riskyRewrite,
            });
            return {
                action: 'retry',
                retryGenContext: [
                    '\n\n[CORRECCION AUTOMATICA: edicion masiva riesgosa bloqueada.]',
                    riskyRewrite,
                    'En este intento conserva los bloques existentes.',
                    'Para reordenar referencias o secciones usa operaciones move sobre los indices actuales.',
                    'Para corregir texto puntual usa patch_text o modify sobre los bloques leidos.',
                    'Despues de editar, verifica el rango afectado con read_blocks antes de cerrar.',
                ].join('\n'),
            };
        }

        if (params.sessionId && Array.isArray(params.blocks) && params.blocks.length > 0) {
            void snapshotVersion(params.sessionId, params.blocks, params.snapshotMessage);
        }
        const opsResult = applyOps(params.blocks ?? [], params.parsed.ops, resolveOpsAreSequential(params.parsed));
        finalBlocks = opsResult.blocks;
        opsWarnings = opsResult.warnings;

        if (opsWarnings.length > 0 && params.generationAttempt < 2) {
            await emitRetry({
                generationStep: params.generationStep,
                chain: params.chain,
                send: params.send,
                label: 'Reintentando - ops fallidas',
                detail: `${opsWarnings.length} op(s) omitidas`,
            });
            return {
                action: 'retry',
                retryGenContext: buildFailedOpsRetryContext({
                    opsWarnings,
                    parsedOps: params.parsed.ops ?? [],
                    blocks: params.blocks,
                }),
            };
        }
    } else if (Array.isArray(params.parsed.blocks)) {
        const dangerouslyPartial =
            params.hasDocument
            && !params.sectionInfo
            && isDangerouslyPartialLegacyBlocks(params.blocks, params.parsed.blocks, params.parsed?.replace_document);
        if (dangerouslyPartial && params.generationAttempt < 2) {
            await emitRetry({
                generationStep: params.generationStep,
                chain: params.chain,
                send: params.send,
                label: 'Reintentando - salida parcial',
                detail: `blocks legacy parcial: ${params.parsed.blocks.length}/${params.blocks?.length ?? 0}`,
            });
            return {
                action: 'retry',
                retryGenContext: [
                    '\n\n[CORRECCION AUTOMATICA: devolviste muy pocos bloques para un documento completo.]',
                    `El documento original tiene ${params.blocks?.length ?? 0} bloques y tu respuesta legacy blocks solo devolvio ${params.parsed.blocks.length}.`,
                    'Esto puede borrar contenido no relacionado. En este intento usa ops quirurgicas para modificar solo los bloques necesarios.',
                    'Si de verdad necesitas reemplazar todo el documento, devuelve replace_document:true y conserva todo el contenido requerido.',
                ].join('\n'),
            };
        }
        if (dangerouslyPartial) {
            finalBlocks = Array.isArray(params.blocks) ? params.blocks : null;
            opsWarnings.push(
                `Salida parcial bloqueada: ${params.parsed.blocks.length}/${params.blocks?.length ?? 0} bloques sin replace_document:true.`,
            );
        } else {
            finalBlocks = params.parsed.blocks;
            // With a section target the model returns only that section, so it is compared against it.
            const previousBlocks = params.sectionInfo && Array.isArray(params.blocks)
                ? params.blocks.slice(params.sectionInfo.start, params.sectionInfo.end + 1)
                : params.blocks ?? [];
            const citationProblems = findChangedBlockCitationProblems(finalBlocks ?? [], previousBlocks);
            if (citationProblems.length > 0) {
                const detail = `${citationProblems.slice(0, 5).join(' ')} ${CITATION_CONTRACT_HINT}`;
                if (params.generationAttempt < 2) {
                    await emitRetry({
                        generationStep: params.generationStep,
                        chain: params.chain,
                        send: params.send,
                        label: 'Reintentando - citas declaradas inválidas',
                        detail: `${citationProblems.length} cita(s) sin contrato válido`,
                    });
                    return {
                        action: 'retry',
                        retryGenContext: [
                            '\n\n[CORRECCION AUTOMATICA: los bloques devueltos declaran citas inválidas.]',
                            detail,
                            'En este intento corrige metadata.presentation.citations en esos bloques y conserva el resto del contenido.',
                        ].join('\n'),
                    };
                }
                // A section result is spliced into the document below, so keeping the document means no change.
                finalBlocks = params.sectionInfo || !Array.isArray(params.blocks) ? null : params.blocks;
                opsWarnings.push(`Bloques rechazados por citas declaradas inválidas; documento conservado. ${detail}`);
            }
        }
        if (finalBlocks && params.sectionInfo && Array.isArray(params.blocks)) {
            finalBlocks = [
                ...params.blocks.slice(0, params.sectionInfo.start),
                ...finalBlocks,
                ...params.blocks.slice(params.sectionInfo.end + 1),
            ];
        }
    }

    if (!finalBlocks && !Array.isArray(params.parsed.ops) && params.hasDocument && params.generationAttempt < 2) {
        const changeWords = /\b(modifiqu[eé]|cambi[eé]|reemplac[eé]|actualic[eé]|correg[ií]|agregu[eé]|insert[eé]|elimin[eé]|edit[eé]|aplic[eé]|ajust[eé])\b/i;
        if (changeWords.test(params.explanation)) {
            await emitRetry({
                generationStep: params.generationStep,
                chain: params.chain,
                send: params.send,
                label: 'Reintentando - alucinacion',
                detail: 'La explicacion describe cambios pero no hay ops',
            });
            return {
                action: 'retry',
                retryGenContext: [
                    '\n\n[CORRECCION AUTOMATICA: tu explicacion describe cambios pero no emitiste operaciones.]',
                    'Dijiste que hiciste modificaciones en la explicacion, pero devolviste blocks:null y sin ops.',
                    'En este intento DEBES emitir las operaciones quirurgicas (ops) correspondientes a los cambios que describiste.',
                    'Usa replace_text o patch_text con frases exactas del documento (copia el texto literal del CONTEXTO DE LECTURA).',
                    'Si los cambios son correcciones de citas, referencias o palabras pegadas, mejor genera {"ops": []} y en la siguiente ronda usa las herramientas especializadas (correct_in_text_citations, correct_references, fix_merged_words).',
                    'Si realmente no necesitas hacer cambios, no menciones modificaciones en la explicacion.',
                ].join('\n'),
            };
        }
    }

    if (finalBlocks) {
        finalBlocks = resolveImageTokens(finalBlocks, params.chatImages as any[], Array.isArray(params.blocks) ? params.blocks : undefined);
        const noBlockChanges = Array.isArray(params.blocks) && JSON.stringify(finalBlocks) === JSON.stringify(params.blocks);
        const explicitNoChangesNeeded = params.parsed?.no_changes_needed === true;
        if (noBlockChanges && !explicitNoChangesNeeded && params.hasDocument && params.taskType !== 'general_query' && params.generationAttempt < 2) {
            await emitRetry({
                generationStep: params.generationStep,
                chain: params.chain,
                send: params.send,
                label: 'Reintentando - sin cambios',
                detail: 'La salida era identica al documento original',
            });
            return {
                action: 'retry',
                retryGenContext: [
                    '\n\n[CORRECCION AUTOMATICA: devolviste un documento sin cambios para una solicitud editorial.]',
                    'La respuesta anterior no inserto, modifico ni elimino ningun bloque.',
                    'En este intento debes aplicar la instruccion del usuario con ops quirurgicas, o devolver blocks:null con no_changes_needed:true si realmente no hay nada que cambiar.',
                    `Si debes insertar contenido al final, usa: {"op":"insert","after":${Math.max(0, (params.blocks?.length ?? 1) - 1)},"block":{...}}`,
                    'Si debes insertar antes de la bibliografía, usa el índice del bloque que el documento/modelo haya declarado explícitamente como ReferenceHeading o metadata.role:"reference-heading".',
                ].join('\n'),
            };
        }
    }

    return { action: 'ok', finalBlocks, opsWarnings };
}
