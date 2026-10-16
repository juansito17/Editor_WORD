import { snapshotVersion } from '@/lib/documentVersionStore';
import { runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runCitationAuditWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import { getCitationStyleProfile, type CitationStyle } from '@/lib/citationStyle';
import {
    applyOps,
    formatApplyOpResults,
} from '@/lib/document-ops/applyOps';
import { normalizeSpacingForProvider } from '@/lib/normalizeSpacing';
import { countAppliedOpsForDisplay } from '@/lib/chat-edit/responseFormatting';
import {
    buildCitationAuditIssuePreview,
    countStructuredReviewChanges,
    getCitationAuditCounts,
} from '@/lib/chat-edit/reviewReportUtils';
import { detectRiskyDeleteInsertRewrite } from '@/lib/chat-edit/toolStepPresentation';
import { enforceParentheticalInTextCitations, findUnusedReferences } from '@/lib/citationCorrection';
import { resolveDocumentPresentation } from '@/lib/modelPresentation';
import { fixMergedWordsWithCodex, type MergedWordsFixResult } from '@/lib/mergedWordsFixer';
import { buildReferenceLookupContext } from '@/lib/chat-edit/referenceLookupContext';
import type { ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';
import type { WebSearchModelId } from '@/lib/referenceTools';
import { describeDocumentPageMetrics } from '@/lib/documentPageMetrics';
import { getDocumentFormatProfile, isSrsFormat, type DocumentFormat } from '@/lib/documentFormat';
import { applyPageLayoutOverride, geometryOrientation, resolveBlockOrientation, resolvePageLayoutOverride, setBlocksOrientation, type PageOrientation } from '@/lib/pageLayout';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';
import { resolveOpsAreSequential } from './opsContract';
import { renderChartRequestBlocks, type ChartRenderer } from '@/lib/chartRendering';
import { buildSrsSkeleton, insertMissingSrsSections, insertSrsRequirement, type SrsRequirementInput, type SrsSkeletonOptions } from '@/lib/srsTemplate';

export type SingleLoopEditDocumentResult = {
    blocks: any[];
    modified: boolean;
    message: string;
};

/** Accepts an output only when it preserves every original character and inserts plain spaces. */
export function isOnlySpaceInsertion(original: string, corrected: string): boolean {
    if (corrected.length < original.length) return false;
    let sourceIndex = 0;
    for (let outputIndex = 0; outputIndex < corrected.length; outputIndex++) {
        if (sourceIndex < original.length && corrected[outputIndex] === original[sourceIndex]) {
            sourceIndex++;
            continue;
        }
        if (corrected[outputIndex] !== ' ') return false;
    }
    return sourceIndex === original.length;
}

/**
 * Recovery advice for an edit_document call where nothing applied. It follows the kind of ops that
 * failed: only text-addressed ops (search) fail because a phrase does not match; an index-addressed
 * modify fails on its expect_type/expect_text guards or on the content-loss guard, and telling the
 * model to "copy the exact search text" sends it rereading blocks it already has.
 */
function describeNoOpRecovery(rawOps: any[]): string {
    const hints: string[] = [];
    if (rawOps.some(op => typeof op?.search === 'string')) {
        hints.push('Para las ops por texto (search): la frase no coincide con el texto real. Usa read_blocks, copia el texto EXACTO (puntuacion, acentos, mayusculas) y no lo fabriques de memoria.');
    }
    if (rawOps.some(op => op?.op === 'modify')) {
        hints.push('Para las ops modify por indice: no hay frase de busqueda; corrige la causa indicada arriba. Si fue "riesgo de perdida de contenido", reenvia el bloque con TODO su texto (o usa patch_text para un cambio puntual). Si el tipo o el texto esperado no coinciden, ajusta o quita expect_type/expect_text segun el bloque actual mostrado; no hace falta volver a leerlo.');
    }
    if (hints.length === 0) {
        hints.push('Corrige la causa indicada en cada op antes de reintentar.');
    }
    return hints.join(' ');
}

export function handleSingleLoopEditDocument(params: {
    callArgs: Record<string, any> | undefined;
    blocks: any[];
    sessionId: unknown;
    snapshotMessage: string;
    warn: (message: string) => void;
    info: (message: string) => void;
    documentFormat?: DocumentFormat;
}): SingleLoopEditDocumentResult {
    const rawOps: any[] = Array.isArray(params.callArgs?.ops) ? params.callArgs.ops : [];
    if (rawOps.length === 0) {
        return {
            blocks: params.blocks,
            modified: false,
            message: 'Error: edit_document requiere un arreglo ops con al menos una operacion ejecutable.',
        };
    }

    const riskyRewrite = detectRiskyDeleteInsertRewrite(rawOps);
    if (riskyRewrite) {
        params.warn(`[single-loop edit_document] ${riskyRewrite}`);
        const bibliographyRepairHint = [
            'No intentes restaurar, ordenar o convertir una bibliografia con delete+insert masivo.',
            'Si las fuentes finales usan otro tipo visual, conserva ese tipo. Declara metadata.role o metadata.semanticRole como "reference" solo cuando el modelo determine explícitamente que cumplen ese rol, y luego usa correct_references para revisar su contenido.',
            'Si ya leiste un bloque concreto y solo debes cambiarlo, usa modify sobre ese indice exacto o patch_text puntual.',
            'Después de tener bloques de referencia explícitamente declarados, usa correct_in_text_citations para ajustar las citas intratextuales.',
        ].join(' ');
        return {
            blocks: params.blocks,
            modified: false,
            message: `ERROR DE SEGURIDAD: ${riskyRewrite} ${bibliographyRepairHint} Reintenta con operaciones puntuales sobre los bloques existentes (move, modify o patch_text) y verifica el rango editado con read_blocks.`,
        };
    }

    const applyResult = applyOps(params.blocks, rawOps, resolveOpsAreSequential(params.callArgs));
    const changedUnits = applyResult.appliedCount ?? 0;
    const appliedOps = countAppliedOpsForDisplay(rawOps.length, changedUnits, applyResult.warnings);
    const structuredResults = formatApplyOpResults(applyResult.results);
    const modified = changedUnits > 0;
    const pageMetrics = `\n\nMETRICAS DESPUES DE EDITAR:\n${describeDocumentPageMetrics(applyResult.blocks, params.documentFormat)}`;

    if (modified && typeof params.sessionId === 'string') {
        void snapshotVersion(params.sessionId, params.blocks, params.snapshotMessage);
    }
    if (applyResult.warnings?.length > 0) {
        params.warn(`[single-loop edit_document] warnings: ${applyResult.warnings.join('; ')}`);
    }
    params.info(`[single-loop edit_document] ${appliedOps}/${rawOps.length} ops aplicadas en RAM (${changedUnits} cambio(s) internos)`);

    if (changedUnits === 0) {
        return {
            blocks: applyResult.blocks,
            modified,
            message: `ERROR: Ninguna de las ${rawOps.length} operaciones se pudo aplicar. Motivo de cada op: ${applyResult.warnings.join('; ')}${structuredResults}\n\n${describeNoOpRecovery(rawOps)}`,
        };
    }
    if (applyResult.warnings?.length > 0) {
        return {
            blocks: applyResult.blocks,
            modified,
            message: `EDICION PARCIAL: ${appliedOps}/${rawOps.length} operaciones se aplicaron (${changedUnits} cambio(s) internos), pero quedaron operaciones omitidas. NO declares la tarea como completada hasta reparar o verificar estas advertencias. Advertencias: ${applyResult.warnings.join('; ')}${structuredResults}${pageMetrics}`,
        };
    }

    return {
        blocks: applyResult.blocks,
        modified,
        message: `Operaciones aplicadas con exito. ${appliedOps}/${rawOps.length} operaciones ejecutadas (${changedUnits} cambio(s) internos).${applyResult.warnings?.length ? ' Advertencias: ' + applyResult.warnings.join('; ') : ''}${structuredResults}${pageMetrics}`,
    };
}

/**
 * Deterministic IEEE 830 template insertion. An empty document receives the
 * complete template; a document with content only receives the sections it
 * lacks (existing blocks are never modified or removed).
 */
export function handleSingleLoopInsertSrsTemplate(params: {
    callArgs: Record<string, any> | undefined;
    blocks: any[];
    sessionId: unknown;
    snapshotMessage: string;
    info: (message: string) => void;
}): SingleLoopEditDocumentResult {
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    const options: SrsSkeletonOptions = {
        projectName: text(params.callArgs?.projectName),
        revision: text(params.callArgs?.revision),
        author: text(params.callArgs?.author),
        date: text(params.callArgs?.date),
        organization: text(params.callArgs?.organization),
    };
    const current = Array.isArray(params.blocks) ? params.blocks : [];

    if (current.length === 0) {
        const blocks = buildSrsSkeleton(options);
        params.info(`[single-loop insert_srs_template] plantilla completa insertada (${blocks.length} bloques)`);
        return {
            blocks,
            modified: true,
            message: `Plantilla IEEE 830 insertada: ${blocks.length} bloques (portada, ficha del documento, contenido y secciones 1 a 5). Ahora completa con edit_document solo las secciones para las que tengas información, sin escribir números en los títulos ni inventar datos; las secciones sin información conservan su marcador [Completar: …] o se marcan «NA» con justificación.`,
        };
    }

    const result = insertMissingSrsSections(current, options);
    if (result.insertedIds.length === 0) {
        return {
            blocks: current,
            modified: false,
            message: 'El documento ya contiene todas las secciones de la plantilla IEEE 830; no se insertó nada. Revisa o completa su contenido con edit_document.',
        };
    }
    if (typeof params.sessionId === 'string') void snapshotVersion(params.sessionId, current, params.snapshotMessage);
    params.info(`[single-loop insert_srs_template] secciones añadidas: ${result.insertedIds.join(', ')}`);
    return {
        blocks: result.blocks,
        modified: true,
        message: result.wholeTemplate
            ? `Plantilla IEEE 830 completa insertada antes del contenido existente (${result.blocks.length - current.length} bloques nuevos). El contenido previo NO se modificó: muévelo o reescríbelo dentro de las secciones de la plantilla con edit_document (op move/modify) y elimina después solo lo que quede duplicado, sin perder información.`
            : `Secciones de la plantilla añadidas sin tocar el contenido existente: ${result.insertedIds.join(', ')}. Completa su contenido con edit_document.`,
    };
}

/**
 * Adds one functional requirement (heading + table + description) at its
 * template position. The model provides the data; the runtime places the
 * blocks, so there are no insertion indices to get wrong.
 */
export function handleSingleLoopAddSrsRequirement(params: {
    callArgs: Record<string, any> | undefined;
    blocks: any[];
    sessionId: unknown;
    snapshotMessage: string;
    info: (message: string) => void;
}): SingleLoopEditDocumentResult {
    const args = params.callArgs ?? {};
    const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
    const input: SrsRequirementInput = {
        id: text(args.id) ?? '',
        name: text(args.name) ?? '',
        description: text(args.description),
        type: args.type === 'constraint' ? 'constraint' : args.type === 'requirement' ? 'requirement' : undefined,
        priority: args.priority === 'high' || args.priority === 'medium' || args.priority === 'low' ? args.priority : undefined,
        source: text(args.source),
        heading: text(args.heading),
        afterId: text(args.afterId),
    };
    const current = Array.isArray(params.blocks) ? params.blocks : [];
    const result = insertSrsRequirement(current, input);
    if (result.error || result.insertedAt === undefined) {
        return { blocks: current, modified: false, message: `add_srs_requirement no insertó nada: ${result.error ?? 'error desconocido'}` };
    }
    if (typeof params.sessionId === 'string') void snapshotVersion(params.sessionId, current, params.snapshotMessage);
    const first = result.insertedAt;
    const last = first + (result.insertedCount ?? 1) - 1;
    params.info(`[single-loop add_srs_requirement] ${input.id} insertado en los bloques ${first}-${last}`);
    return {
        blocks: result.blocks,
        modified: true,
        message: `Requisito ${input.id.trim()} añadido en los bloques [${first}–${last}] (título, tabla de requisito y descripción), en su posición de 3.2. Los índices de los bloques posteriores se desplazaron ${last - first + 1}. No lo muevas ni lo reinsertes; si falta algo, ajústalo con edit_document (modify) sobre esos índices.`,
    };
}

/** Orientation of the document's own page: the SRS template is portrait, the other formats follow their page setup. */
function resolveDocumentOrientation(blocks: any[], documentFormat?: DocumentFormat): PageOrientation {
    const profile = getDocumentFormatProfile(documentFormat);
    if (isSrsFormat(profile.id)) return geometryOrientation(profile.page);
    const presentation = resolveDocumentPresentation(blocks);
    return geometryOrientation(applyPageLayoutOverride(profile.page, resolvePageLayoutOverride(presentation.layout, presentation.word)));
}

/**
 * Turns blocks [from, to] to portrait or landscape (metadata.presentation.orientation). The Canvas
 * and Word give the stretch pages of its own, with a section break before and after it.
 */
export function handleSingleLoopSetPageOrientation(params: {
    callArgs: Record<string, any> | undefined;
    blocks: any[];
    sessionId: unknown;
    snapshotMessage: string;
    documentFormat?: DocumentFormat;
    info: (message: string) => void;
}): SingleLoopEditDocumentResult {
    const args = params.callArgs ?? {};
    const current = Array.isArray(params.blocks) ? params.blocks : [];
    const fail = (reason: string): SingleLoopEditDocumentResult => ({ blocks: current, modified: false, message: `set_page_orientation no cambió nada: ${reason}` });
    const orientation = args.orientation === 'landscape' || args.orientation === 'portrait' ? args.orientation as PageOrientation : undefined;
    if (!orientation) return fail('orientation debe ser "landscape" o "portrait".');
    if (current.length === 0) return fail('el documento está vacío.');

    const indexOfId = (value: unknown) => (typeof value === 'string' && value.trim()
        ? current.findIndex(block => block?.id === value.trim())
        : undefined);
    const fromId = indexOfId(args.fromId);
    const toId = indexOfId(args.toId);
    if (fromId === -1) return fail(`no existe un bloque con id "${args.fromId}".`);
    if (toId === -1) return fail(`no existe un bloque con id "${args.toId}".`);
    const asIndex = (value: unknown) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isInteger(Number(value))
        ? Number(value)
        : undefined;
    const from = fromId ?? asIndex(args.from);
    const to = toId ?? asIndex(args.to) ?? from;
    if (from === undefined || to === undefined) return fail('indica el rango de bloques con from/to (índices) o fromId/toId.');
    if (from < 0 || to >= current.length || from > to) return fail(`rango [${from}–${to}] fuera del documento (0–${current.length - 1}).`);

    const documentOrientation = resolveDocumentOrientation(current, params.documentFormat);
    const unchanged = current.slice(from, to + 1).every(block => (resolveBlockOrientation(block) ?? documentOrientation) === orientation);
    const label = orientation === 'landscape' ? 'horizontal' : 'vertical';
    if (unchanged) {
        return { blocks: current, modified: false, message: `Los bloques [${from}–${to}] ya están en ${label}; no hay nada que cambiar.` };
    }

    const blocks = setBlocksOrientation(current, from, to, orientation, documentOrientation);
    if (typeof params.sessionId === 'string') void snapshotVersion(params.sessionId, current, params.snapshotMessage);
    params.info(`[single-loop set_page_orientation] bloques ${from}-${to} → ${orientation}`);
    const turnedCount = blocks.filter(block => (resolveBlockOrientation(block) ?? documentOrientation) !== documentOrientation).length;
    return {
        blocks,
        modified: true,
        message: `Bloques [${from}–${to}] en orientación ${label}. El lienzo y Word los colocan en páginas propias con un salto de sección antes y después; el resto del documento conserva su orientación (${turnedCount} bloque(s) del documento quedan girados respecto a su página). No cambies el texto de esos bloques para esto.`,
    };
}

export async function handleSingleLoopCorrectInTextCitations(params: {
    blocks: any[];
    providerInput: Record<string, unknown>;
    userMessage: string;
    send: (data: object) => Promise<void>;
    sessionId: unknown;
    snapshotMessage: string;
    info: (message: string) => void;
    citationStyle: CitationStyle;
}): Promise<SingleLoopEditDocumentResult> {
    const t0 = Date.now();
    const keepAlive = setInterval(() => {
        params.send({ status: 'thinking' }).catch(() => {});
    }, 15000);

    const result = await runCitationCorrectionWithAi({
        blocks: params.blocks,
        ...params.providerInput,
        userMessage: params.userMessage,
        citationStyle: params.citationStyle,
        signal: AbortSignal.timeout(300_000),
    } as any).finally(() => clearInterval(keepAlive));

    const modCount = countStructuredReviewChanges(result);
    if (modCount > 0 && typeof params.sessionId === 'string') {
        void snapshotVersion(params.sessionId, params.blocks, params.snapshotMessage);
    }
    params.info(`[single-loop correct_in_text_citations] ${modCount} bloques ajustados (${Date.now() - t0}ms)`);

    return {
        blocks: result.blocks,
        modified: modCount > 0,
        message: [
            `━━━ HERRAMIENTA: correct_in_text_citations ━━━`,
            `Resultado: ${modCount > 0 ? `${modCount} bloques con citas ajustados` : 'Sin cambios pendientes en citas intratextuales'}.`,
            `Explicacion: ${normalizeSpacingForProvider(result.explanation ?? 'Revision completada.', params.providerInput.provider)}`,
            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        ].join('\n'),
    };
}

export async function handleSingleLoopCorrectReferences(params: {
    blocks: any[];
    providerInput: Record<string, unknown>;
    userMessage: string;
    lookupContext: string;
    disableEnrichment: boolean;
    sessionId: unknown;
    snapshotMessage: string;
    info: (message: string) => void;
    citationStyle: CitationStyle;
}): Promise<SingleLoopEditDocumentResult> {
    const t0 = Date.now();
    const result = await runReferenceCorrectionWithAi({
        blocks: params.blocks,
        ...params.providerInput,
        userMessage: params.userMessage,
        lookupContext: params.lookupContext,
        disableEnrichment: params.disableEnrichment,
        citationStyle: params.citationStyle,
        signal: AbortSignal.timeout(300_000),
    } as any);

    const modCount = countStructuredReviewChanges(result);
    if (modCount > 0 && typeof params.sessionId === 'string') {
        void snapshotVersion(params.sessionId, params.blocks, params.snapshotMessage);
    }
    params.info(`[single-loop correct_references] ${modCount} referencias ajustadas (${Date.now() - t0}ms)`);

    return {
        blocks: result.blocks,
        modified: modCount > 0,
        message: [
            `━━━ HERRAMIENTA: correct_references ━━━`,
            `Resultado: ${modCount > 0 ? `${modCount} referencias ajustadas` : 'Sin cambios pendientes en referencias'}.`,
            `Explicacion: ${normalizeSpacingForProvider(result.explanation ?? 'Revision completada.', params.providerInput.provider)}`,
            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        ].join('\n'),
    };
}

export function handleSingleLoopEnforceParentheticalCitations(params: {
    blocks: any[];
    info: (message: string) => void;
    citationStyle: CitationStyle;
}): SingleLoopEditDocumentResult {
    const t0 = Date.now();
    const result = enforceParentheticalInTextCitations(params.blocks);
    const modCount = result.modifiedBlocks ?? 0;
    const citCount = result.modifiedCitations ?? 0;
    params.info(`[loop enforce_parenthetical_citations] ${modCount} bloques ajustados, ${citCount} citas normalizadas (${Date.now() - t0}ms)`);

    return {
        blocks: result.blocks,
        modified: modCount > 0,
        message: [
            `━━━ HERRAMIENTA: enforce_parenthetical_citations ━━━`,
            `Resultado: ${modCount > 0 ? `${modCount} bloques ajustados a formato parentetico` : `Citas ya estaban en formato parentetico (${params.citationStyle.toUpperCase()})`}.`,
            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        ].join('\n'),
    };
}

export type SingleLoopUnusedReferencesResult = SingleLoopEditDocumentResult & {
    furSummary: { deletedCount: number; total: number; details: string[] };
};

export function handleSingleLoopFindUnusedReferences(params: {
    callArgs: Record<string, any> | undefined;
    blocks: any[];
}): SingleLoopUnusedReferencesResult {
    const result = findUnusedReferences(params.blocks);
    const shouldDelete = params.callArgs?.delete_unused === true;
    let blocks = params.blocks;
    let deletedCount = 0;

    if (shouldDelete && result.unusedReferences.length > 0) {
        blocks = [...params.blocks];
        const sortedDesc = [...result.unusedReferences].sort((a, b) => b.blockIndex - a.blockIndex);
        for (const ref of sortedDesc) {
            if (ref.blockIndex >= 0 && ref.blockIndex < blocks.length && isReferenceSemanticBlock(blocks[ref.blockIndex])) {
                blocks.splice(ref.blockIndex, 1);
                deletedCount++;
            }
        }
    }

    let lastRefIdxAfter = -1;
    for (let i = blocks.length - 1; i >= 0; i--) {
        if (isReferenceSemanticBlock(blocks[i])) {
            lastRefIdxAfter = i;
            break;
        }
    }

    const unusedLines = result.unusedReferences.length > 0
        ? deletedCount > 0
            ? `Referencias eliminadas:\n${result.unusedReferences.map(r => `  - Bloque ${r.blockIndex}: ${r.author} (${r.year}) - "${r.referenceText}"`).join('\n')}`
            : `Referencias sin uso (no eliminadas):\n${result.unusedReferences.map(r => `  - Bloque ${r.blockIndex}: ${r.author} (${r.year}) - "${r.referenceText}"`).join('\n')}`
        : 'Todas las referencias estan citadas en el texto.';

    const furSummary = {
        deletedCount,
        total: result.totalReferences,
        details: result.unusedReferences.map(r => `Bloque ${r.blockIndex}: ${r.author} (${r.year}) - "${r.referenceText}"`),
    };

    return {
        blocks,
        modified: deletedCount > 0,
        furSummary,
        message: [
            `━━━ HERRAMIENTA: find_unused_references ━━━`,
            `Resultado: ${result.totalReferences} referencias totales, ${result.unusedReferences.length} sin citas en el texto.`,
            deletedCount > 0 ? `Accion: ${deletedCount} referencia(s) eliminada(s) automaticamente.` : '',
            unusedLines,
            `Último índice de referencia tras limpieza: ${lastRefIdxAfter >= 0 ? lastRefIdxAfter : 'sin referencias'}.`,
            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        ].filter(Boolean).join('\n'),
    };
}

export async function handleSingleLoopFixMergedWords(params: {
    callArgs: Record<string, any> | undefined;
    blocks: any[];
    providerInput: Record<string, unknown>;
    sessionId: unknown;
    snapshotMessage: string;
    warn: (message: string) => void;
    info: (message: string) => void;
}): Promise<SingleLoopEditDocumentResult> {
    const t0 = Date.now();
    const from = typeof params.callArgs?.from === 'number' ? params.callArgs.from : -1;
    const to = typeof params.callArgs?.to === 'number' ? params.callArgs.to : from;
    if (from < 0 || from >= params.blocks.length) {
        return {
            blocks: params.blocks,
            modified: false,
            message: `Error: Indice de bloque invalido: ${from}. El documento tiene ${params.blocks.length} bloques.`,
        };
    }

    const endIdx = Math.min(to, params.blocks.length - 1);
    const targetBlocks: Array<{ index: number; type: string; text: string }> = [];
    for (let i = from; i <= endIdx; i++) {
        const block = params.blocks[i];
        if (block && typeof block.text === 'string') {
            targetBlocks.push({ index: i, type: block.type ?? 'unknown', text: block.text });
        }
    }
    if (targetBlocks.length === 0) {
        return {
            blocks: params.blocks,
            modified: false,
            message: `Error: No se encontraron bloques con texto entre los indices ${from} y ${endIdx}.`,
        };
    }

    let fixResult: MergedWordsFixResult;
    try {
        fixResult = await fixMergedWordsWithCodex({
            blocks: targetBlocks,
            locale: resolveDocumentPresentation(params.blocks).locale || undefined,
            providerConfig: params.providerInput as any,
            signal: AbortSignal.timeout(60_000),
        });
    } catch (err: any) {
        params.warn(`[single-loop fix_merged_words] Error: ${err?.message ?? String(err)}`);
        return {
            blocks: params.blocks,
            modified: false,
            message: `Error al corregir palabras pegadas: ${err?.message ?? String(err)}`,
        };
    }

    const blocks = params.blocks.map(block => (
        block && typeof block === 'object' ? { ...block } : block
    ));
    const allowedIndices = new Set(targetBlocks.map(block => block.index));
    const processedIndices = new Set<number>();
    let appliedCount = 0;
    const changesSummary: string[] = [];
    for (const fix of fixResult.blocks) {
        if (!Number.isInteger(fix.blockIndex)
            || !allowedIndices.has(fix.blockIndex)
            || processedIndices.has(fix.blockIndex)) {
            params.warn(`[single-loop fix_merged_words] indice rechazado: ${String(fix.blockIndex)}`);
            continue;
        }
        processedIndices.add(fix.blockIndex);
        const block = blocks[fix.blockIndex];
        if (block
            && typeof block.text === 'string'
            && fix.correctedText !== block.text
            && isOnlySpaceInsertion(block.text, fix.correctedText)) {
            block.text = fix.correctedText;
            appliedCount++;
            for (const change of fix.changes) {
                changesSummary.push(`"${change.before}" -> "${change.after}"`);
            }
        } else if (block && typeof block.text === 'string' && fix.correctedText !== block.text) {
            params.warn(`[single-loop fix_merged_words] cambio no aditivo rechazado en bloque ${fix.blockIndex}`);
        }
    }

    if (appliedCount > 0 && typeof params.sessionId === 'string') {
        void snapshotVersion(params.sessionId, params.blocks, params.snapshotMessage);
    }
    params.info(`[single-loop fix_merged_words] ${appliedCount} bloques corregidos, ${changesSummary.length} palabras separadas (${Date.now() - t0}ms)`);

    return {
        blocks,
        modified: appliedCount > 0,
        message: [
            `━━━ HERRAMIENTA: fix_merged_words ━━━`,
            `Resultado: ${appliedCount > 0 ? `${appliedCount} bloque(s) corregido(s) con ${changesSummary.length} palabra(s) separada(s)` : 'No se detectaron palabras pegadas en los bloques indicados.'}`,
            changesSummary.length > 0 ? `Cambios:\n${changesSummary.map(change => `  - ${change}`).join('\n')}` : '',
            fixResult.explanation ? `Explicacion: ${fixResult.explanation}` : '',
            `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
        ].filter(Boolean).join('\n'),
    };
}

export async function handleSingleLoopAuditInTextCitations(params: {
    blocks: any[];
    providerInput: Record<string, unknown>;
    userMessage: string;
    citationStyle: CitationStyle;
    info: (message: string) => void;
}): Promise<string> {
    const styleProfile = getCitationStyleProfile(params.citationStyle);
    const t0 = Date.now();
    const result = await runCitationAuditWithAi({
        blocks: params.blocks,
        ...params.providerInput,
        userMessage: params.userMessage,
        citationStyle: params.citationStyle,
    } as any);
    const auditCounts = getCitationAuditCounts(result);
    const auditLines = buildCitationAuditIssuePreview(result);
    params.info(`[single-loop audit_in_text_citations] ${auditCounts.total} revisadas, ${auditCounts.unmatched} sin correspondencia (${Date.now() - t0}ms)`);

    let lastRefIdx = -1;
    for (let i = params.blocks.length - 1; i >= 0; i--) {
        if (isReferenceSemanticBlock(params.blocks[i])) {
            lastRefIdx = i;
            break;
        }
    }

    const issueDetails: string[] = [];
    if (result?.issues && Array.isArray(result.issues)) {
        for (const issue of result.issues.slice(0, 10)) {
            const item = issue && typeof issue === 'object' ? issue as Record<string, unknown> : {};
            const citationText = typeof item.citationText === 'string' ? item.citationText : '';
            const blockIndex = typeof item.blockIndex === 'number' ? item.blockIndex : -1;
            const reason = typeof item.reason === 'string' ? item.reason : '';
            if (!citationText && blockIndex < 0) continue;

            let blockText = '';
            if (blockIndex >= 0 && blockIndex < params.blocks.length) {
                const block = params.blocks[blockIndex];
                blockText = typeof block?.text === 'string' ? block.text.slice(0, 300) : '';
            }
            issueDetails.push(
                `[CITA HUERFANA #${issueDetails.length + 1}]`,
                `  Cita: "${citationText}"`,
                `  Bloque ${blockIndex}${blockText ? ' - Contexto: "' + blockText + '"' : ''}`,
                reason ? `  Problema: ${reason}` : '',
            );
        }
    }

    const lines = [
        `━━━ HERRAMIENTA: audit_in_text_citations ━━━`,
        `Resultado: ${auditCounts.total} citas revisadas, ${auditCounts.unmatched} sin correspondencia, ${auditCounts.issues} problemas.`,
        auditLines.length > 0 ? `Pendientes detectados:\n${auditLines.join('\n')}` : '',
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    ].filter(Boolean);

    if (auditCounts.unmatched > 0 || auditCounts.issues > 0) {
        lines.push(
            '',
            `ACCION REQUERIDA: ${auditCounts.unmatched} citas huerfanas (sin referencia).`,
            '',
            'NO uses grep_search ni search_document para buscar estas citas - la auditoria YA las encontro.',
            'NO uses read_blocks para leer los bloques - el contexto YA esta extraido arriba.',
            '',
            'HAZ ESTO AHORA (en este orden, sin rondas intermedias de inspeccion):',
        );
        if (issueDetails.length > 0) {
            lines.push('', 'CITAS HUERFANAS CON CONTEXTO DEL DOCUMENTO:', ...issueDetails);
        }
        lines.push(
            '',
            `Índice del último bloque de referencia en el documento: ${lastRefIdx >= 0 ? lastRefIdx : 'NO ENCONTRADO'}`,
            '',
            'PASO 1: Busca CADA fuente huerfana en internet con web_search (una busqueda por fuente, agrupadas si es posible).',
            `PASO 2: Usa edit_document para anadir las referencias en formato ${styleProfile.label}. Formato EXACTO:`,
            '```',
            '{',
            '  "ops": [',
            `    {"op":"insert","after":${lastRefIdx >= 0 ? lastRefIdx : '<ULTIMO_INDICE_REFERENCE>'},"block":{"type":"<tipo visual elegido>","metadata":{"role":"reference"},"text":"<referencia ${styleProfile.label} completa>"}}`,
            '  ]',
            '}',
            '```',
            'Si anades varias referencias, cada una after: el indice anterior + 1, y usa "ops_are_sequential":true.',
            '',
            'NO investigues mas el documento. La auditoria ya termino. AHORA: web_search -> edit_document -> finalizar.',
        );
    }

    return lines.join('\n');
}

export function createSingleLoopToolDispatcher(params: {
    getBlocks: () => any[];
    setBlocks: (blocks: any[]) => void;
    markModified: () => void;
    setFurSummary: (summary: { deletedCount: number; total: number; details: string[] }) => void;
    providerInput: Record<string, unknown>;
    intentMessage: string;
    originalMessage: unknown;
    send: (data: object) => Promise<void>;
    sessionId: unknown;
    effectiveApiKey: string | undefined;
    disableEnrichment: boolean;
    referenceContentContext: string;
    citationStyle: CitationStyle;
    documentFormat?: DocumentFormat;
    webSearchPrimaryModel: WebSearchModelId | undefined;
    delegate: (call: ToolCall, blocks: any[], webSearchPrimaryModel: WebSearchModelId | undefined) => Promise<string>;
    warn: (message: string) => void;
    info: (message: string) => void;
    /** Replaces the Python chart renderer in tests. */
    renderChart?: ChartRenderer;
}): (call: ToolCall) => Promise<string> {
    const snapshotMessage = params.intentMessage || String(params.originalMessage ?? '') || '';

    return async (call: ToolCall): Promise<string> => {
        if (call.name === 'edit_document') {
            const result = handleSingleLoopEditDocument({
                callArgs: call.args,
                blocks: params.getBlocks(),
                sessionId: params.sessionId,
                snapshotMessage,
                warn: params.warn,
                info: params.info,
                documentFormat: params.documentFormat,
            });
            if (!result.modified) {
                params.setBlocks(result.blocks);
                return result.message;
            }
            // Charts render now, so a bad spec reaches the agent while it can still fix it.
            const charts = await renderChartRequestBlocks(result.blocks, getDocumentFormatProfile(params.documentFormat).chartStyle, params.renderChart);
            params.setBlocks(charts.blocks);
            params.markModified();
            if (!charts.report.length) return result.message;
            const chartLines = [
                '',
                'GRÁFICAS Y DIAGRAMAS:',
                ...charts.report.map(line => `- ${line}`),
                charts.failed
                    ? 'Corrige el spec de cada uno que falló y vuelve a aplicarlo con un modify por id con un nuevo "chart-request" (para uno muy grande, divídelo en varios). No declares la tarea terminada con diagramas fallidos.'
                    : 'Si el modelo admite imágenes, revísalas con view_document_images antes de terminar.',
            ];
            return `${result.message}\n${chartLines.join('\n')}`;
        }

        if (call.name === 'insert_srs_template') {
            const result = handleSingleLoopInsertSrsTemplate({
                callArgs: call.args,
                blocks: params.getBlocks() ?? [],
                sessionId: params.sessionId,
                snapshotMessage,
                info: params.info,
            });
            params.setBlocks(result.blocks);
            if (result.modified) params.markModified();
            return result.message;
        }

        if (call.name === 'add_srs_requirement') {
            const result = handleSingleLoopAddSrsRequirement({
                callArgs: call.args,
                blocks: params.getBlocks() ?? [],
                sessionId: params.sessionId,
                snapshotMessage,
                info: params.info,
            });
            params.setBlocks(result.blocks);
            if (result.modified) params.markModified();
            return result.message;
        }

        if (call.name === 'set_page_orientation') {
            const result = handleSingleLoopSetPageOrientation({
                callArgs: call.args,
                blocks: params.getBlocks() ?? [],
                sessionId: params.sessionId,
                snapshotMessage,
                documentFormat: params.documentFormat,
                info: params.info,
            });
            params.setBlocks(result.blocks);
            if (result.modified) params.markModified();
            return result.message;
        }

        if (call.name === 'correct_in_text_citations') {
            const result = await handleSingleLoopCorrectInTextCitations({
                blocks: params.getBlocks() ?? [],
                providerInput: params.providerInput,
                userMessage: params.intentMessage,
                send: params.send,
                sessionId: params.sessionId,
                    snapshotMessage,
                    info: params.info,
                    citationStyle: params.citationStyle,
                });
            params.setBlocks(result.blocks);
            if (result.modified) params.markModified();
            return result.message;
        }

        if (call.name === 'correct_references') {
            const lookupContext = await buildReferenceLookupContext(
                params.intentMessage,
                params.getBlocks() ?? [],
                params.effectiveApiKey,
                params.disableEnrichment,
            );
            const combinedCtx = [lookupContext, params.referenceContentContext || ''].filter(Boolean).join('\n\n');
            const result = await handleSingleLoopCorrectReferences({
                blocks: params.getBlocks() ?? [],
                providerInput: params.providerInput,
                userMessage: params.intentMessage,
                lookupContext: combinedCtx,
                disableEnrichment: params.disableEnrichment,
                sessionId: params.sessionId,
                snapshotMessage,
                    info: params.info,
                    citationStyle: params.citationStyle,
                });
            params.setBlocks(result.blocks);
            if (result.modified) params.markModified();
            return result.message;
        }

        if (call.name === 'audit_in_text_citations') {
            return handleSingleLoopAuditInTextCitations({
                blocks: params.getBlocks() ?? [],
                providerInput: params.providerInput,
                userMessage: params.intentMessage,
                citationStyle: params.citationStyle,
                info: params.info,
            });
        }

        if (call.name === 'enforce_parenthetical_citations') {
            const result = handleSingleLoopEnforceParentheticalCitations({
                blocks: params.getBlocks() ?? [],
                info: params.info,
                citationStyle: params.citationStyle,
            });
            params.setBlocks(result.blocks);
            if (result.modified) params.markModified();
            return result.message;
        }

        if (call.name === 'find_unused_references') {
            const result = handleSingleLoopFindUnusedReferences({
                callArgs: call.args,
                blocks: params.getBlocks() ?? [],
            });
            params.setBlocks(result.blocks);
            if (result.modified) params.markModified();
            params.setFurSummary(result.furSummary);
            return result.message;
        }

        if (call.name === 'fix_merged_words') {
            const result = await handleSingleLoopFixMergedWords({
                callArgs: call.args,
                blocks: params.getBlocks() ?? [],
                providerInput: params.providerInput,
                sessionId: params.sessionId,
                snapshotMessage,
                warn: params.warn,
                info: params.info,
            });
            params.setBlocks(result.blocks);
            if (result.modified) params.markModified();
            return result.message;
        }

        return params.delegate(
            call,
            params.getBlocks(),
            params.webSearchPrimaryModel,
        );
    };
}
