import { warn } from '@/lib/logger';
import { jsonrepair } from 'jsonrepair';
import { appendUnusedReferencesDetails } from './reviewReportUtils';
import { fixMarkdownTablesInText, formatReviewReportForChat, isDangerouslyPartialLegacyBlocks } from './responseFormatting';
import { detectRiskyDeleteInsertRewrite } from './toolStepPresentation';
import { normalizeBlocksSpacing, normalizeSpacing, applyOps } from '@/lib/document-ops/applyOps';
import { snapshotVersion } from '@/lib/documentVersionStore';
import { addStep, type ThinkingChain } from '@/lib/thinkingChain';
import type { SectionInfo } from '@/lib/prompts';
import type { TaskType } from '@/lib/taskClassifier';
import type { CodexNativeWebSearchCitation } from '@/lib/llm/providers/codex/agent-transport';
import { extractJsonObject, robustJsonParse } from '@/lib/jsonUtils';
import { recoverJsonFromFinalText, splitFinalResponse } from './finalResponseParsing';
import { runEditLoop, type RunEditLoopParams, type RunEditLoopResult } from './editLoopRunner';
import { resolveOpsAreSequential } from './opsContract';
import { isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';
import { buildSrsSkeleton } from '@/lib/srsTemplate';

export function formatSingleLoopExplanationText(explanationText: string, reviewOnly: boolean): string {
    if (!explanationText) return explanationText;
    const normalized = normalizeSpacing(fixMarkdownTablesInText(stripInternalToolOutput(explanationText)));
    return reviewOnly ? formatReviewReportForChat(normalized) : normalized;
}

export function stripInternalToolOutput(text: string): string {
    const lines = text.split('\n');
    const kept: string[] = [];
    let skippingToolBlock = false;

    for (const line of lines) {
        if (line.includes('HERRAMIENTA:')) {
            skippingToolBlock = true;
            continue;
        }
        if (skippingToolBlock) {
            const trimmed = line.trim();
            const lower = trimmed.toLowerCase();
            if (lower.startsWith('resultado:') || lower.startsWith('explicacion:')) {
                kept.push(textAfterFirstColon(trimmed));
            }
            if (isToolSeparatorLine(trimmed)) {
                skippingToolBlock = false;
            }
            continue;
        }
        kept.push(line);
    }

    return kept.join('\n').trim();
}

function textAfterFirstColon(line: string): string {
    const colonIndex = line.indexOf(':');
    return colonIndex >= 0 ? line.slice(colonIndex + 1).trim() : line.trim();
}

function isToolSeparatorLine(line: string): boolean {
    const compact = line.trim();
    return compact.length >= 8
        && !compact.includes(':')
        && !Array.from(compact).some(char => {
            const code = char.charCodeAt(0);
            return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
        });
}

export async function runAndFinalizeSingleLoop(params: {
    runParams: RunEditLoopParams;
    getBlocks: () => any[];
    getBlocksModifiedByTools: () => boolean;
    markBlocksModifiedByTools: () => void;
    reviewOnly: boolean;
    hasDocument: boolean;
    documentCreationRequested?: boolean;
    documentFormat?: DocumentFormat;
    taskType: TaskType;
    sectionInfo?: SectionInfo | null;
    sessionId?: string;
    snapshotMessage: string;
    furSummary: any;
    chain: ThinkingChain;
    loopCount: number;
    send: (data: object) => Promise<void>;
}): Promise<RunEditLoopResult> {
    const loopResult = await runEditLoop(params.runParams);
    if (loopResult.blocksModifiedByTools) {
        params.markBlocksModifiedByTools();
    }
    const currentBlocks = params.getBlocks();
    const nativeWebSearchCitations = Array.isArray(loopResult.nativeWebSearchCitations)
        ? loopResult.nativeWebSearchCitations
        : [];

    const documentCreationRequested = params.documentCreationRequested === true;
    const loopCompletionWarnings = buildSingleLoopCompletionWarnings(loopResult, documentCreationRequested);
    const loopCompletionWarningSuffix = loopCompletionWarnings.length > 0
        ? `\n\n⚠️ ${loopCompletionWarnings.join('\n\n')}`
        : '';

    const finalText = loopResult.text;
    let { jsonRaw, explanationText, sepEndIdx } = splitFinalResponse(finalText);
    explanationText = formatSingleLoopExplanationText(explanationText, params.reviewOnly);
    ({ jsonRaw, explanationText, sepEndIdx } = recoverJsonFromFinalText({
        finalText,
        jsonRaw,
        explanationText,
        sepEndIdx,
        hasDocument: params.hasDocument,
    }));

    const jStart = jsonRaw.indexOf('{');
    const jEnd = jsonRaw.lastIndexOf('}');
    if (jStart !== -1 && jEnd !== -1 && jsonRaw) {
        let parsed: any;
        try {
            const jsonToParse = extractJsonObject(jsonRaw);
            parsed = robustJsonParse(jsonToParse, jsonrepair);
        } catch (parseErr: any) {
            warn(`[single-loop] JSON parse error: ${parseErr.message}`);
            if (documentCreationRequested) {
                const fallback = resolveCreationFallback({
                    documentFormat: params.documentFormat,
                    text: explanationText || finalText,
                    request: params.snapshotMessage,
                    citations: nativeWebSearchCitations,
                });
                const fallbackBlocks = fallback.blocks;
                if (fallbackBlocks.length > 0) {
                    await params.send({
                        blocks: normalizeBlocksSpacing(fallbackBlocks, params.runParams.provider),
                        explanation: fallback.explanation ?? 'El informe se creó en el documento con una estructura APA 7. La respuesta estructurada del modelo no pudo interpretarse por completo; revisa las advertencias y las fuentes incompletas.',
                    });
                    return loopResult;
                }
            }
            await sendSingleLoopJsonParseFallback({
                provider: params.runParams.provider,
                fallbackBlocks: params.getBlocksModifiedByTools() ? currentBlocks : null,
                explanationText,
                finalText,
                send: params.send,
            });
            return loopResult;
        }

        if (documentCreationRequested
            && (!Array.isArray(parsed.blocks) || parsed.blocks.length === 0)
            && (!Array.isArray(parsed.ops) || parsed.ops.length === 0)) {
            const fallback = resolveCreationFallback({
                documentFormat: params.documentFormat,
                text: explanationText || parsed.explanation || finalText,
                request: params.snapshotMessage,
                citations: nativeWebSearchCitations,
            });
            const fallbackBlocks = fallback.blocks;
            if (fallbackBlocks.length > 0) {
                parsed.blocks = fallbackBlocks;
                parsed.explanation = fallback.explanation ?? 'El informe se creó en el documento con una estructura APA 7. Las fuentes cuyos datos no pudieron completarse quedaron marcadas para revisión.';
                explanationText = parsed.explanation;
            }
        }

        await handleSingleLoopParsedFinalResponse({
            parsed,
            explanationText,
            reviewOnly: params.reviewOnly,
            loopCompletionWarningSuffix,
            loopCompletionWarnings,
            furSummary: params.furSummary,
            chain: params.chain,
            loopCount: params.loopCount,
            blocks: currentBlocks,
            blocksModifiedByTools: params.getBlocksModifiedByTools(),
            hasDocument: params.hasDocument,
            taskType: params.taskType,
            sectionInfo: params.sectionInfo,
            provider: params.runParams.provider,
            sessionId: params.sessionId,
            snapshotMessage: params.snapshotMessage,
            send: params.send,
        });
        return loopResult;
    }

    if (documentCreationRequested) {
        const fallback = resolveCreationFallback({
            documentFormat: params.documentFormat,
            text: explanationText || finalText,
            request: params.snapshotMessage,
            citations: nativeWebSearchCitations,
        });
        const fallbackBlocks = fallback.blocks;
        if (fallbackBlocks.length > 0) {
            await params.send({
                blocks: normalizeBlocksSpacing(fallbackBlocks, params.runParams.provider),
                explanation: fallback.explanation ?? 'El informe se creó en el documento con una estructura APA 7. Las fuentes cuyos datos no pudieron completarse quedaron marcadas para revisión.',
            });
            return loopResult;
        }
    }

    const plainTextFinal = await sendSingleLoopPlainTextFinal({
        provider: params.runParams.provider,
        reviewOnly: params.reviewOnly,
        blocks: currentBlocks,
        blocksModifiedByTools: params.getBlocksModifiedByTools(),
        explanationText,
        finalText,
        loopCompletionWarningSuffix,
        furSummary: params.furSummary,
        chain: params.chain,
        send: params.send,
    });
    if (!plainTextFinal.plainExplanation) {
        warn('[single-loop] Final text is empty - LLM may have hit token limit or generated an empty response');
    }

    return loopResult;
}

function buildSingleLoopCompletionWarnings(loopResult: RunEditLoopResult, documentCreationRequested = false): string[] {
    const warnings: string[] = [];
    const nativeWebSearchCitations = Array.isArray(loopResult.nativeWebSearchCitations)
        ? loopResult.nativeWebSearchCitations
        : [];
    if (loopResult.exitReason === 'max_loops') {
        warnings.push('Se alcanzo el limite de iteraciones antes de una finalizacion normal; trata la ejecucion como incompleta hasta verificar los puntos pendientes.');
    }
    if (loopResult.exitReason === 'excessive_inspection') {
        warnings.push('El loop se cerro forzosamente por demasiadas rondas de inspeccion despues de editar; verifica el documento antes de considerar la tarea completamente cerrada.');
    }
    if (loopResult.blocksModifiedByTools && finalTextReportsPendingWork(loopResult.text)) {
        warnings.push('El cierre del modelo reporto problemas o cambios pendientes; la ejecucion debe tratarse como parcial.');
    }
    if (loopResult.toolWarnings.length > 0) {
        warnings.push(`Advertencias de herramientas:\n${loopResult.toolWarnings.map(warning => `- ${warning}`).join('\n')}`);
    }
    if (!documentCreationRequested && nativeWebSearchCitations.length > 0) {
        const sources = nativeWebSearchCitations
            .slice(0, 8)
            .map(citation => `- ${citation.title ? `${citation.title}: ` : ''}${citation.url}`)
            .join('\n');
        warnings.push(`Fuentes detectadas por búsqueda nativa de Codex (conservadas como evidencia; no se inventaron metadatos):\n${sources}`);
    }
    return warnings;
}

/**
 * Recovery when a creation request produced no usable blocks. An SRS never
 * falls back to the APA-shaped report: it receives the deterministic template
 * so the document keeps the format's structure.
 */
export function resolveCreationFallback(params: {
    documentFormat?: DocumentFormat;
    text: string;
    request: string;
    citations: CodexNativeWebSearchCitation[];
}): { blocks: any[]; explanation?: string } {
    if (isSrsFormat(normalizeDocumentFormat(params.documentFormat))) {
        return {
            blocks: buildSrsSkeleton(),
            explanation: 'Se insertó la plantilla IEEE 830 completa porque la respuesta del modelo no pudo interpretarse. Completa las secciones marcadas con [Completar] o pídeme que las redacte con la información que tengas.',
        };
    }
    return { blocks: buildCreationFallbackBlocks(params) };
}

export function buildCreationFallbackBlocks(params: {
    text: string;
    request: string;
    citations: CodexNativeWebSearchCitation[];
}): any[] {
    const cleanText = stripInternalToolOutput(params.text)
        .replace(/---(?:JSON|EXPLICACI[ÓO]N)---/gi, '')
        .trim();
    const firstLine = cleanText.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? '';
    const requestTitle = params.request
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
    const title = (firstLine || requestTitle)
        .replace(/^#{1,6}\s+/, '')
        .replace(/^\*{1,2}|\*{1,2}$/g, '')
        .trim()
        .slice(0, 140);

    // This is a recovery path, not an authoring decision.  Preserve only
    // literal text available from the request/model; do not invent a document
    // language, a title, or presentation labels.
    const blocks: any[] = title ? [{
        type: 'TitlePage',
        metadata: { title },
    }, {
        type: 'Heading1',
        text: title,
    }] : [];

    const bodyLines = cleanText
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && line !== title && line.replace(/^#{1,6}\s+/, '').trim() !== title);
    let paragraphLines: string[] = [];
    const flushParagraph = () => {
        const text = paragraphLines.join(' ').replace(/\s+/g, ' ').trim();
        if (text) blocks.push({ type: 'Paragraph', text });
        paragraphLines = [];
    };

    for (const line of bodyLines) {
        const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
        const boldHeadingMatch = line.match(/^\*\*(.+?)\*\*$/);
        if (headingMatch || boldHeadingMatch) {
            flushParagraph();
            const headingText = (headingMatch?.[2] ?? boldHeadingMatch?.[1] ?? '').trim();
            if (headingText && headingText !== title) {
                const level = Math.min(3, Math.max(1, headingMatch?.[1].length ?? 2));
                blocks.push({ type: `Heading${level}`, text: headingText });
            }
            continue;
        }
        paragraphLines.push(line);
    }
    flushParagraph();

    const uniqueCitations = Array.from(new Map(
        params.citations
            .filter(citation => /^https?:\/\//i.test(citation.url))
            .map(citation => [citation.url, citation]),
    ).values());
    if (uniqueCitations.length > 0) {
        for (const citation of uniqueCitations) {
            const citationTitle = citation.title?.trim() || '';
            blocks.push({
                // This is a recovery path for an explicit native web citation,
                // not a classifier of arbitrary prose. Preserve it as a
                // semantic role while keeping the visual label open.
                type: 'BibliographicSource',
                text: [citationTitle, citation.url].filter(Boolean).join(' '),
                metadata: {
                    semanticRole: 'reference',
                    title: citationTitle || undefined,
                    url: citation.url,
                    incomplete: true,
                    source: 'codex-native',
                },
            });
        }
    }

    return blocks.length > 0 ? blocks : [];
}

function finalTextReportsPendingWork(text: string): boolean {
    try {
        const jsonRaw = extractJsonObject(text);
        if (!jsonRaw) return false;
        const parsed = robustJsonParse(jsonRaw, jsonrepair);
        return parsed && parsed.pending_work === true;
    } catch {
        return false;
    }
}

export function replaceSectionInDocument(
    documentBlocks: any[],
    sectionInfo: SectionInfo,
    replacementBlocks: any[],
): any[] | null {
    const { start, end } = sectionInfo;
    const validRange = Number.isInteger(start)
        && Number.isInteger(end)
        && start >= 0
        && end >= start
        && end < documentBlocks.length;
    if (!validRange) return null;

    return [
        ...documentBlocks.slice(0, start),
        ...replacementBlocks,
        ...documentBlocks.slice(end + 1),
    ];
}

export async function handleSingleLoopParsedFinalResponse(params: {
    provider?: string;
    parsed: any;
    explanationText: string;
    reviewOnly: boolean;
    loopCompletionWarningSuffix: string;
    loopCompletionWarnings: string[];
    furSummary: any;
    chain: ThinkingChain;
    loopCount: number;
    blocks: any[];
    blocksModifiedByTools: boolean;
    hasDocument: boolean;
    taskType: TaskType;
    sectionInfo?: SectionInfo | null;
    sessionId?: string;
    snapshotMessage: string;
    send: (data: object) => Promise<void>;
}): Promise<void> {
    const parsed = params.parsed;
    let explanation = (params.reviewOnly
        ? formatReviewReportForChat(normalizeSpacing(fixMarkdownTablesInText(stripInternalToolOutput((params.explanationText || parsed.explanation || 'Hecho.').trim()))))
        : normalizeSpacing(fixMarkdownTablesInText(stripInternalToolOutput((params.explanationText || parsed.explanation || 'Hecho.').trim()))))
        + params.loopCompletionWarningSuffix;
    explanation = appendUnusedReferencesDetails(explanation, params.furSummary);

    if (Array.isArray(parsed.memory_set) && parsed.memory_set.length > 0) {
        await params.send({ memory_set: parsed.memory_set });
    }

    const aiSkill: string | undefined = typeof parsed.selected_skill === 'string' && parsed.selected_skill.trim()
        ? parsed.selected_skill.trim()
        : undefined;
    if (aiSkill) {
        const skillRouteStep = addStep(params.chain, {
            phase: 'skill_route',
            label: aiSkill.replace(/_/g, ' '),
            detail: '',
            toolName: aiSkill,
            outcome: 'ok',
        });
        await params.send({ reasoning_step: { ...skillRouteStep, stepIndex: 500 } });
    }

    let finalBlocks: any[] | null = null;
    let opsWarnings: string[] = [];
    let appliedOpsCount = 0;

    if (Array.isArray(parsed.ops) && parsed.ops.length > 0) {
        const riskyRewrite = detectRiskyDeleteInsertRewrite(parsed.ops);
        if (riskyRewrite) {
            opsWarnings.push(riskyRewrite);
        } else {
            if (params.sessionId && Array.isArray(params.blocks) && params.blocks.length > 0) {
                snapshotVersion(params.sessionId, params.blocks, params.snapshotMessage);
            }
            // A section prompt exposes only sectionInfo.section. Therefore any
            // terminal ops are interpreted against that local snapshot, never
            // against coincidentally matching indices in the full document.
            const operationBase = params.sectionInfo?.section ?? params.blocks;
            const opsResult = applyOps(operationBase, parsed.ops, resolveOpsAreSequential(parsed));
            opsWarnings = opsResult.warnings;
            if (params.sectionInfo) {
                const mergedBlocks = replaceSectionInDocument(params.blocks, params.sectionInfo, opsResult.blocks);
                if (mergedBlocks) {
                    finalBlocks = mergedBlocks;
                    appliedOpsCount = opsResult.appliedCount ?? 0;
                } else {
                    finalBlocks = params.blocks;
                    opsWarnings.push('No se aplicaron las ops de sección porque el rango aislado ya no es válido.');
                }
            } else {
                finalBlocks = opsResult.blocks;
                appliedOpsCount = opsResult.appliedCount ?? 0;
            }
            if (opsWarnings.length > 0) {
                warn(`[single-loop] ops warnings: ${opsWarnings.join('; ')}`);
                params.loopCompletionWarnings.push(`Ops no aplicadas:\n${opsWarnings.map((warning: string) => `- ${warning}`).join('\n')}`);
            }
        }
    } else if (Array.isArray(parsed.blocks)) {
        if (params.sectionInfo) {
            const mergedBlocks = replaceSectionInDocument(params.blocks, params.sectionInfo, parsed.blocks);
            if (mergedBlocks) {
                finalBlocks = mergedBlocks;
            } else {
                finalBlocks = params.blocks;
                params.loopCompletionWarnings.push('Salida de sección bloqueada: el rango aislado ya no es válido.');
            }
        } else {
            const dangerouslyPartial = params.hasDocument
                && isDangerouslyPartialLegacyBlocks(params.blocks, parsed.blocks, parsed.replace_document);
            if (dangerouslyPartial) {
                finalBlocks = params.blocks;
                params.loopCompletionWarnings.push(
                    `Salida parcial bloqueada: el modelo devolvio ${parsed.blocks.length}/${params.blocks.length} bloques sin replace_document:true.`,
                );
            } else {
                finalBlocks = parsed.blocks;
            }
        }
    } else if ((params.hasDocument || params.blocksModifiedByTools) && (params.blocksModifiedByTools || params.reviewOnly)) {
        finalBlocks = params.blocks;
    }

    const noEditsApplied = !params.reviewOnly
        && params.hasDocument
        && params.taskType !== 'general_query'
        && !params.blocksModifiedByTools
        && appliedOpsCount === 0
        && !Array.isArray(parsed.ops)
        && !Array.isArray(parsed.blocks);
    if (noEditsApplied) {
        finalBlocks = null;
        explanation = [
            '**Ejecucion incompleta.**',
            '',
            'El modelo no aplico cambios al documento: no llamo una herramienta de edicion ni emitio operaciones ejecutables.',
            '',
            'No se modifico el documento. Reintenta la solicitud o acota el cambio para que pueda aplicarse con operaciones concretas.',
        ].join('\n');
        params.loopCompletionWarnings.push('El cierre afirmaba una edicion sin operaciones aplicadas.');
    }

    if (params.loopCompletionWarnings.length > 0) {
        explanation = [
            '**Ejecucion parcial con advertencias.**',
            '',
            'No todos los cambios solicitados quedaron verificados o aplicados. Revisa los pendientes antes de considerar la tarea completada.',
            '',
            ...params.loopCompletionWarnings.map(warning => `- ${warning}`),
            '',
            explanation,
        ].join('\n');
    }

    const doneStep = addStep(params.chain, {
        phase: 'reflect',
        label: params.loopCompletionWarnings.length > 0 ? 'Completado con advertencias' : 'Completado',
        detail: 'Respuesta generada con single-LLM-loop',
        outcome: params.loopCompletionWarnings.length > 0 ? 'failed' : 'ok',
    });
    await params.send({ reasoning_step: { ...doneStep, stepIndex: 9000 + params.loopCount } });

    const warningsSuffix = opsWarnings.length > 0
        ? '\n\n⚠️ Ops no aplicadas. Si son correcciones de citas, referencias o palabras pegadas, usa las herramientas especializadas (correct_in_text_citations, correct_references, fix_merged_words). Si es otro cambio, verifica el texto exacto con read_blocks:\n' + opsWarnings.map((warning: string) => `- ${warning}`).join('\n')
        : '';

    if (parsed.no_changes_needed === true) {
        await params.send({ plan_no_changes: true });
    }

    await params.send({
        blocks: finalBlocks ? normalizeBlocksSpacing(finalBlocks, params.provider) : null,
        explanation: explanation + warningsSuffix,
        ...(Array.isArray(parsed.resolved_comment_ids) && parsed.resolved_comment_ids.length > 0
            ? { resolvedCommentIds: parsed.resolved_comment_ids } : {}),
        ...(Array.isArray(parsed.new_comments) && parsed.new_comments.length > 0
            ? { newComments: parsed.new_comments } : {}),
        ...(Array.isArray(parsed.edited_comments) && parsed.edited_comments.length > 0
            ? { editedComments: parsed.edited_comments } : {}),
    });
}

export async function sendSingleLoopJsonParseFallback(params: {
    provider?: string;
    fallbackBlocks: any[] | null;
    explanationText: string;
    finalText: string;
    send: (data: object) => Promise<void>;
}): Promise<void> {
    await params.send({
        blocks: params.fallbackBlocks ? normalizeBlocksSpacing(params.fallbackBlocks, params.provider) : null,
        explanation: (params.explanationText || params.finalText.trim() || 'El modelo genero una respuesta que no se pudo interpretar. Revisa los logs para mas detalles.')
            + (params.fallbackBlocks ? '\n\n⚠️ Se devolvieron los bloques modificados por las herramientas; la respuesta textual del modelo fallo.' : ''),
    });
}

export async function sendSingleLoopPlainTextFinal(params: {
    provider?: string;
    reviewOnly: boolean;
    blocks: any[] | null | undefined;
    blocksModifiedByTools: boolean;
    explanationText: string;
    finalText: string;
    loopCompletionWarningSuffix: string;
    furSummary: any;
    chain: ThinkingChain;
    send: (data: object) => Promise<void>;
}): Promise<{ plainExplanation: string }> {
    const plainTextWithoutEditsInDocumentTask = !params.reviewOnly
        && Array.isArray(params.blocks)
        && params.blocks.length > 0
        && !params.blocksModifiedByTools;
    const doneStep = addStep(params.chain, {
        phase: 'reflect',
        label: plainTextWithoutEditsInDocumentTask ? 'Incompleto' : 'Completado',
        detail: plainTextWithoutEditsInDocumentTask
            ? 'Respuesta en texto plano sin cambios aplicados'
            : 'Respuesta en texto plano',
        outcome: plainTextWithoutEditsInDocumentTask ? 'failed' : 'ok',
    });
    await params.send({ reasoning_step: doneStep });

    const plainExplanation = (params.reviewOnly
        ? formatReviewReportForChat(normalizeSpacing(fixMarkdownTablesInText(stripInternalToolOutput(params.explanationText || params.finalText.trim()))))
        : normalizeSpacing(fixMarkdownTablesInText(stripInternalToolOutput(params.explanationText || params.finalText.trim()))))
        + params.loopCompletionWarningSuffix;
    const plainExplanationWithUnusedReferences = appendUnusedReferencesDetails(plainExplanation, params.furSummary);
    const fallbackBlocks = params.blocksModifiedByTools && Array.isArray(params.blocks) ? params.blocks : null;
    const noJsonExplanation = plainTextWithoutEditsInDocumentTask
        ? [
            '**Ejecucion incompleta.**',
            '',
            'El modelo termino en texto plano sin emitir operaciones ni aplicar cambios al documento.',
            '',
            plainExplanationWithUnusedReferences || 'No se aplicaron cambios.',
        ].join('\n')
        : plainExplanationWithUnusedReferences || 'El modelo investigo pero no genero una respuesta textual. Revisa los logs para mas detalles.'
        + (fallbackBlocks && !plainExplanationWithUnusedReferences ? '\n\nSe devolvieron los bloques modificados por las herramientas; el texto del modelo llego vacio.' : '');

    await params.send({
        blocks: fallbackBlocks ? normalizeBlocksSpacing(fallbackBlocks, params.provider) : null,
        explanation: noJsonExplanation,
    });

    return { plainExplanation };
}
