import { info } from '@/lib/logger';
import { enforceParentheticalInTextCitations, findUnusedReferences } from '@/lib/citationCorrection';
import { buildReferenceLookupContext } from './referenceLookupContext';
import {
    buildCitationAuditIssuePreview,
    countStructuredReviewChanges,
    getCitationAuditCounts,
} from './reviewReportUtils';
import { normalizeSpacing } from '@/lib/document-ops/applyOps';
import { logToolCall } from './toolLogger';
import type { CitationStyle } from '@/lib/citationStyle';
import type { ToolCall } from './plannerToolDeclarations';
import {
    appendLegacyToolContext,
    formatLegacyToolContextEntry,
} from './toolExecutionTracker';
import type { ReasoningStep } from '@/lib/thinkingChain';

export function handleLegacyParentheticalCitationTool(params: {
    call: ToolCall;
    blocks: any[] | null | undefined;
    toolContextStr: string;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    citationStyle: CitationStyle;
}): {
    blocks: any[];
    parentheticalCitationResult: ReturnType<typeof enforceParentheticalInTextCitations>;
    toolContextStr: string;
} {
    if (params.citationStyle !== 'apa7') {
        return {
            blocks: params.blocks ?? [],
            parentheticalCitationResult: {
                blocks: params.blocks ?? [],
                modifiedBlocks: 0,
                modifiedCitations: 0,
            } as ReturnType<typeof enforceParentheticalInTextCitations>,
            toolContextStr: appendLegacyToolContext({
                toolContextStr: params.toolContextStr,
                call: params.call,
                entry: formatLegacyToolContextEntry({
                    toolName: params.call.name,
                    lines: [
                        'Herramienta omitida: enforce_parenthetical_citations es exclusiva de APA 7. En IEEE usa correct_in_text_citations para producir citas numericas [n].',
                    ],
                }),
                executedToolNames: params.executedToolNames,
                executedToolKeys: params.executedToolKeys,
            }),
        };
    }
    const startedAt = Date.now();
    const parentheticalCitationResult = enforceParentheticalInTextCitations(params.blocks ?? []);
    const blocks = parentheticalCitationResult.blocks;
    logToolCall(params.call.name, Date.now() - startedAt, parentheticalCitationResult?.modifiedBlocks ?? 0, params.call.args);
    const modifiedBlockCount = parentheticalCitationResult?.modifiedBlocks ?? 0;
    const modifiedCitationCount = parentheticalCitationResult?.modifiedCitations ?? 0;
    info(`[loop enforce_parenthetical_citations] ${modifiedBlockCount} bloques ajustados, ${modifiedCitationCount} citas normalizadas (${Date.now() - startedAt}ms)`);

    const toolContextStr = appendLegacyToolContext({
        toolContextStr: params.toolContextStr,
        call: params.call,
        entry: formatLegacyToolContextEntry({
            toolName: params.call.name,
            lines: [
                `Resultado: ${modifiedBlockCount > 0 ? `${modifiedBlockCount} bloques ajustados a formato parentetico` : 'Citas ya estaban en formato parentetico APA 7'}.`,
            ],
        }),
        executedToolNames: params.executedToolNames,
        executedToolKeys: params.executedToolKeys,
    });

    return {
        blocks,
        parentheticalCitationResult,
        toolContextStr,
    };
}

export async function handleLegacyAuditInTextCitationsTool<TCitationAuditResult>(params: {
    call: ToolCall;
    blocks: any[] | null | undefined;
    llmToolProviderInput: Record<string, unknown>;
    userMessage: string;
    toolContextStr: string;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    runCitationAuditWithAi: (params: any) => Promise<TCitationAuditResult>;
    citationStyle: CitationStyle;
}): Promise<{
    citationAuditResult: TCitationAuditResult;
    toolContextStr: string;
}> {
    const startedAt = Date.now();
    const citationAuditResult = await params.runCitationAuditWithAi({
        blocks: params.blocks ?? [],
        ...params.llmToolProviderInput,
        userMessage: params.userMessage,
        citationStyle: params.citationStyle,
    });
    logToolCall(
        params.call.name,
        Date.now() - startedAt,
        (citationAuditResult as any)?.explanation?.length ?? 0,
        params.call.args,
    );
    const auditCounts = getCitationAuditCounts(citationAuditResult as any);
    const auditLines = buildCitationAuditIssuePreview(citationAuditResult as any);
    const toolContextStr = appendLegacyToolContext({
        toolContextStr: params.toolContextStr,
        call: params.call,
        entry: formatLegacyToolContextEntry({
            toolName: params.call.name,
            lines: [
                `Resultado: ${auditCounts.total} citas revisadas, ${auditCounts.unmatched} sin correspondencia, ${auditCounts.issues} problemas.`,
                auditLines.length > 0 ? `Pendientes detectados:\n${auditLines.join('\n')}` : '',
            ],
        }),
        executedToolNames: params.executedToolNames,
        executedToolKeys: params.executedToolKeys,
    });

    return {
        citationAuditResult,
        toolContextStr,
    };
}

export async function handleLegacyCorrectInTextCitationsTool<TCitationCorrectionResult extends { blocks?: any[]; explanation?: string }>(params: {
    call: ToolCall;
    blocks: any[] | null | undefined;
    llmToolProviderInput: Record<string, unknown>;
    userMessage: string;
    toolContextStr: string;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    runCitationCorrectionWithAi: (params: any) => Promise<TCitationCorrectionResult>;
    citationStyle: CitationStyle;
}): Promise<{
    blocks: any[];
    citationCorrectionResult: TCitationCorrectionResult;
    toolContextStr: string;
}> {
    const startedAt = Date.now();
    const citationCorrectionResult = await params.runCitationCorrectionWithAi({
        blocks: params.blocks ?? [],
        ...params.llmToolProviderInput,
        userMessage: params.userMessage,
        citationStyle: params.citationStyle,
    });
    const blocks = citationCorrectionResult.blocks ?? [];
    logToolCall(params.call.name, Date.now() - startedAt, blocks.length, params.call.args);
    const modifiedCount = countStructuredReviewChanges(citationCorrectionResult as any);
    const toolContextStr = appendLegacyToolContext({
        toolContextStr: params.toolContextStr,
        call: params.call,
        entry: formatLegacyToolContextEntry({
            toolName: params.call.name,
            lines: [
                `Resultado: ${modifiedCount > 0 ? `${modifiedCount} bloques con citas ajustados` : 'Sin cambios pendientes en citas intratextuales'}.`,
                `Explicacion: ${normalizeSpacing(citationCorrectionResult?.explanation ?? 'Revision completada.')}`,
            ],
        }),
        executedToolNames: params.executedToolNames,
        executedToolKeys: params.executedToolKeys,
    });

    return {
        blocks,
        citationCorrectionResult,
        toolContextStr,
    };
}

export function handleLegacyFindUnusedReferencesTool(params: {
    call: ToolCall;
    blocks: any[] | null | undefined;
    toolContextStr: string;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
}): {
    blocks: any[] | null | undefined;
    furSummary: { deletedCount: number; total: number; details: string[] };
    toolContextStr: string;
} {
    const startedAt = Date.now();
    const furResult = findUnusedReferences(params.blocks ?? []);
    const shouldDelete = params.call.args?.delete_unused === true;
    let blocks = params.blocks;
    let deletedCount = 0;

    if (shouldDelete && furResult.unusedReferences.length > 0 && Array.isArray(blocks)) {
        const sortedDesc = [...furResult.unusedReferences].sort((a, b) => b.blockIndex - a.blockIndex);
        for (const ref of sortedDesc) {
            if (ref.blockIndex >= 0 && ref.blockIndex < blocks.length && blocks[ref.blockIndex]?.type === 'Reference') {
                blocks.splice(ref.blockIndex, 1);
                deletedCount += 1;
            }
        }
    }

    logToolCall(params.call.name, Date.now() - startedAt, deletedCount, params.call.args);
    info(`[loop find_unused_references] ${furResult.totalReferences} refs totales, ${furResult.unusedReferences.length} sin uso, ${deletedCount} eliminadas (${Date.now() - startedAt}ms)`);

    const furLines = [
        '',
        `--- HERRAMIENTA: ${params.call.name} ---`,
        `Resultado: ${furResult.totalReferences} referencias totales, ${furResult.unusedReferences.length} sin citas en el texto.`,
    ];
    if (deletedCount > 0) {
        furLines.push(`Accion: ${deletedCount} referencia${deletedCount !== 1 ? 's' : ''} eliminada${deletedCount !== 1 ? 's' : ''} automaticamente.`);
        furLines.push(`Referencias eliminadas:\n${furResult.unusedReferences.map(ref => `  - Bloque ${ref.blockIndex}: ${ref.author} (${ref.year})`).join('\n')}`);
    } else if (furResult.unusedReferences.length > 0) {
        furLines.push(`Referencias sin uso (no eliminadas - verificar indices):\n${furResult.unusedReferences.map(ref => `  - Bloque ${ref.blockIndex}: ${ref.author} (${ref.year}) - "${ref.referenceText}"`).join('\n')}`);
    } else {
        furLines.push('Todas las referencias estan citadas en el texto.');
    }
    furLines.push('----------------------------');

    const toolContextStr = appendLegacyToolContext({
        toolContextStr: params.toolContextStr,
        call: params.call,
        entry: furLines.filter(Boolean).join('\n'),
        executedToolNames: params.executedToolNames,
        executedToolKeys: params.executedToolKeys,
    });

    return {
        blocks,
        furSummary: {
            deletedCount,
            total: furResult.totalReferences,
            details: furResult.unusedReferences.map(ref => `Bloque ${ref.blockIndex}: ${ref.author} (${ref.year}) - "${ref.referenceText}"`),
        },
        toolContextStr,
    };
}

export async function handleLegacyCorrectReferencesTool<TReferenceCorrectionResult extends { blocks?: any[]; explanation?: string }>(params: {
    call: ToolCall;
    blocks: any[] | null | undefined;
    llmToolProviderInput: Record<string, unknown>;
    userMessage: string;
    effectiveApiKey?: string;
    disableEnrichment: boolean;
    referenceContentContext: string;
    plannedSteps: Map<object, ReasoningStep>;
    send: (data: Record<string, unknown>) => Promise<void>;
    markStep: (call: object, status: 'running' | 'completed') => Promise<void>;
    toolContextStr: string;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    runReferenceCorrectionWithAi: (params: any) => Promise<TReferenceCorrectionResult>;
    citationStyle: CitationStyle;
}): Promise<{
    blocks: any[];
    referenceCorrectionResult: TReferenceCorrectionResult;
    toolContextStr: string;
}> {
    const hasSearchApiKey = Boolean(params.effectiveApiKey?.trim());
    const hasFetchedReferenceContent = Boolean(params.referenceContentContext.trim());
    const refDetail = params.disableEnrichment
        ? hasFetchedReferenceContent ? 'contenido leido de URLs' : 'solo contexto local del documento'
        : hasSearchApiKey ? 'busqueda externa + Crossref' : 'Crossref publico';
    const refPlanned = params.plannedSteps.get(params.call);
    if (refPlanned) {
        const updated = { ...refPlanned, detail: refDetail };
        params.plannedSteps.set(params.call, updated);
        await params.send({ reasoning_step: { ...updated, status: 'running' } });
    } else {
        await params.markStep(params.call, 'running');
    }

    if (!params.disableEnrichment) {
        await params.send({ status: 'searching' });
    }

    const startedAt = Date.now();
    const lookupContext = await buildReferenceLookupContext(
        params.userMessage,
        params.blocks ?? [],
        params.effectiveApiKey,
        params.disableEnrichment,
    );
    const combinedReferenceContext = [lookupContext, params.referenceContentContext]
        .filter(context => Boolean(context?.trim()))
        .join('\n\n');
    await params.send({ status: 'reviewing_references' });
    const referenceCorrectionResult = await params.runReferenceCorrectionWithAi({
        blocks: params.blocks ?? [],
        ...params.llmToolProviderInput,
        userMessage: params.userMessage,
        lookupContext: combinedReferenceContext,
        disableEnrichment: params.disableEnrichment,
        citationStyle: params.citationStyle,
        signal: AbortSignal.timeout(300_000),
    });
    const blocks = referenceCorrectionResult.blocks ?? [];
    logToolCall(params.call.name, Date.now() - startedAt, blocks.length, params.call.args);
    const refModCount = countStructuredReviewChanges(referenceCorrectionResult as any);
    const toolContextStr = appendLegacyToolContext({
        toolContextStr: params.toolContextStr,
        call: params.call,
        entry: formatLegacyToolContextEntry({
            toolName: params.call.name,
            lines: [
                `Resultado: ${refModCount > 0 ? `${refModCount} referencias ajustadas` : 'Sin cambios pendientes en referencias'}.`,
                `Explicacion: ${normalizeSpacing(referenceCorrectionResult?.explanation ?? 'Revision completada.')}`,
            ],
        }),
        executedToolNames: params.executedToolNames,
        executedToolKeys: params.executedToolKeys,
    });

    return {
        blocks,
        referenceCorrectionResult,
        toolContextStr,
    };
}
