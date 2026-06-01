import { applyOps, formatApplyOpResults, summarizeApplyOpResults } from '@/lib/document-ops/applyOps';
import { countAppliedOpsForDisplay } from '@/lib/chat-edit/responseFormatting';
import { detectRiskyDeleteInsertRewrite, formatEditDocumentDetail } from '@/lib/chat-edit/toolStepPresentation';
import { logToolCall } from './toolLogger';
import {
    appendLegacyToolContext,
    formatLegacyToolContextEntry,
} from './toolExecutionTracker';
import type { ToolCall } from './plannerToolDeclarations';
import type { ReasoningStep } from '@/lib/thinkingChain';
import { estimateDocumentPageMetrics, formatDocumentPageMetrics } from '@/lib/documentPageMetrics';

export type LegacyEditDocumentResult = {
    blocks: any[];
    editResult: string;
    opsCount: number;
    appliedCount: number;
    changedUnits: number;
    resultStatusSummary: string;
    editFailed: boolean;
    rawOps: any[];
    invalidOpsArgs: boolean;
};

export function handleLegacyEditDocument(params: {
    blocks: any[];
    callArgs: Record<string, any> | undefined;
    cumulativeOpsCount: number;
    warn: (message: string) => void;
    info: (message: string) => void;
}): LegacyEditDocumentResult {
    const rawOps: any[] = Array.isArray(params.callArgs?.ops) ? params.callArgs.ops : [];
    const opsCount = rawOps.length;
    let editResult = '';
    let appliedCount = 0;
    let changedUnits = 0;
    let resultStatusSummary = '';
    let editFailed = false;
    let nextBlocks = params.blocks;
    let nextCumulativeOpsCount = params.cumulativeOpsCount;
    let invalidOpsArgs = false;

    if (opsCount > 0) {
        const riskyRewrite = detectRiskyDeleteInsertRewrite(rawOps);
        if (riskyRewrite) {
            params.warn(`[edit_document] ${riskyRewrite}`);
            editResult = `ERROR DE SEGURIDAD: ${riskyRewrite} Reintenta con sort_references si quieres ordenar referencias, con operaciones move para reordenar otros bloques existentes, o patch_text/modify para corregir texto puntual. Despues verifica el rango editado con read_blocks.`;
            editFailed = true;
        } else {
            const applyResult = applyOps(params.blocks, rawOps, params.callArgs?.ops_are_sequential === true);
            nextBlocks = applyResult.blocks;
            changedUnits = applyResult.appliedCount ?? 0;
            appliedCount = countAppliedOpsForDisplay(opsCount, changedUnits, applyResult.warnings);
            const structuredResults = formatApplyOpResults(applyResult.results);
            const pageMetrics = `\n\nMETRICAS DESPUES DE EDITAR:\n${formatDocumentPageMetrics(estimateDocumentPageMetrics(nextBlocks))}`;
            resultStatusSummary = summarizeApplyOpResults(applyResult.results);
            if (changedUnits > 0) {
                nextCumulativeOpsCount += rawOps.length;
            }
            if (applyResult.warnings?.length > 0) {
                params.warn(`[edit_document] warnings: ${applyResult.warnings.join('; ')}`);
            }
            params.info(`[edit_document] ${appliedCount}/${opsCount} ops aplicadas en RAM (${changedUnits} cambio(s) internos) - total acumulado: ${nextCumulativeOpsCount}`);
            if (changedUnits === 0 && opsCount > 0) {
                editFailed = true;
                editResult = `ERROR: Ninguna de las ${opsCount} operaciones se pudo aplicar. Las frases de búsqueda NO coinciden con el texto real del documento. DEBES usar read_blocks para leer los bloques que quieres editar, copiar el texto EXACTO (incluyendo puntuación, acentos, mayúsculas) y usarlo como oldText/search. No fabriques el texto de búsqueda de memoria. Total acumulado: ${nextCumulativeOpsCount}.${applyResult.warnings?.length ? ' Advertencias: ' + applyResult.warnings.join('; ') : ''}${structuredResults}${pageMetrics}`;
            } else {
                editResult = `Operaciones aplicadas con éxito. Se ejecutaron ${appliedCount} de ${opsCount} operaciones (${changedUnits} cambio(s) internos). Total acumulado: ${nextCumulativeOpsCount}. Puedes usar read_blocks/search_document para verificar el resultado.${structuredResults}${pageMetrics}`;
            }
            if (applyResult.warnings?.length > 0 && changedUnits > 0) {
                editResult = `EDICIÓN PARCIAL: se aplicaron ${appliedCount} de ${opsCount} operaciones (${changedUnits} cambio(s) internos), pero quedaron operaciones omitidas. NO declares la tarea como completada hasta reparar o verificar estas advertencias. Total acumulado: ${nextCumulativeOpsCount}. Advertencias: ${applyResult.warnings.join('; ')}${structuredResults}${pageMetrics}`;
            }
        }
    } else if (params.callArgs && Array.isArray(params.callArgs.ops) && params.callArgs.ops.length === 0) {
        params.info(`[edit_document] Llamada explícita sin operaciones (ops=[]). No se requiere aplicar cambios.`);
        editResult = `Operaciones procesadas. No se enviaron operaciones (ops estaba vacío), asumiendo que verificaste que NO hay cambios que hacer. Si ya validaste todas las URLs requeridas, puedes detener el bucle o terminar.`;
    } else if (params.callArgs && Object.keys(params.callArgs).length === 0) {
        params.info(`[edit_document] Llamada explícita sin argumentos ({}). No se requiere aplicar cambios.`);
        editResult = `Operación recibida sin argumentos ({}). Asumiendo que determinaste que NO hay cambios necesarios tras analizar las fuentes. Si ya validaste todo, puedes proceder a finalizar.`;
    } else {
        params.warn(`[edit_document] args.ops inválido o vacío. Args recibidos: ${JSON.stringify(params.callArgs).slice(0, 200)}`);
        editResult = `Error: el campo 'ops' está vacío o tiene formato incorrecto. Recuerda: ops=[{type:"replace_text", oldText:"...", newText:"..."}]. Args recibidos: ${JSON.stringify(params.callArgs).slice(0, 150)}`;
        editFailed = true;
        invalidOpsArgs = true;
    }

    return {
        blocks: nextBlocks,
        editResult,
        opsCount,
        appliedCount,
        changedUnits,
        resultStatusSummary,
        editFailed,
        rawOps,
        invalidOpsArgs,
    };
}

export async function handleLegacyEditDocumentTool(params: {
    call: ToolCall;
    blocks: any[] | null | undefined;
    cumulativeOpsCount: number;
    plannedStep: ReasoningStep | undefined;
    send: (data: Record<string, unknown>) => Promise<void>;
    markStep: (call: object, status: 'running' | 'completed') => Promise<void>;
    toolContextStr: string;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    loopDetectionState: unknown;
    recordToolCallResults: (state: any, calls: ToolCall[], results: string[]) => void;
    warn: (message: string) => void;
    info: (message: string) => void;
}): Promise<{
    blocks: any[];
    rawOpsToAppend: any[];
    toolContextStr: string;
}> {
    const startedAt = Date.now();
    const editOutcome = handleLegacyEditDocument({
        blocks: params.blocks ?? [],
        callArgs: params.call.args as Record<string, any> | undefined,
        cumulativeOpsCount: params.cumulativeOpsCount,
        warn: params.warn,
        info: params.info,
    });

    logToolCall(
        params.call.name,
        Date.now() - startedAt,
        editOutcome.opsCount,
        params.call.args,
        editOutcome.invalidOpsArgs ? 'ops invalido' : undefined,
    );
    const toolContextStr = appendLegacyToolContext({
        toolContextStr: params.toolContextStr,
        call: params.call,
        entry: formatLegacyToolContextEntry({
            toolName: 'edit_document',
            lines: [`Resultado: ${editOutcome.editResult}`],
        }),
        executedToolNames: params.executedToolNames,
        executedToolKeys: params.executedToolKeys,
        guardReason: 'edit-document-result',
    });
    params.recordToolCallResults(params.loopDetectionState, [params.call], [editOutcome.editResult]);

    const opsDesc = formatEditDocumentDetail(params.call.args as Record<string, unknown> | undefined);
    const completionDetail = editOutcome.opsCount > 0
        ? `${editOutcome.editFailed ? 'Error' : `${editOutcome.appliedCount}/${editOutcome.opsCount} aplicadas`}${editOutcome.resultStatusSummary ? ` (${editOutcome.resultStatusSummary})` : ''} · ${opsDesc}`
        : opsDesc;
    if (params.plannedStep) {
        await params.send({
            reasoning_step: {
                ...params.plannedStep,
                detail: completionDetail,
                status: 'completed',
                outcome: editOutcome.editFailed ? 'failed' as const : (editOutcome.appliedCount > 0 || editOutcome.opsCount === 0 ? 'ok' as const : 'failed' as const),
            },
        });
    } else {
        await params.markStep(params.call, 'completed');
    }

    return {
        blocks: editOutcome.blocks,
        rawOpsToAppend: editOutcome.changedUnits > 0 ? editOutcome.rawOps : [],
        toolContextStr,
    };
}
