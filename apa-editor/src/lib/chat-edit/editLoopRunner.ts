import { warn, info } from '@/lib/logger';
import { jsonrepair } from 'jsonrepair';
import { calculateGeminiCost, type GeminiUsageMetadata } from '@/lib/geminiCostCalculator';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '@/lib/llm';
import type { CodexNativeWebSearchCitation, CodexNativeWebSearchEvent } from '@/lib/llm/providers/codex/agent-transport';
import type { CitationStyle } from '@/lib/citationStyle';
import type { ToolCall, ToolDeclaration } from '@/lib/chat-edit/plannerToolDeclarations';
import { normalizePlannerTextArg } from '@/lib/chat-edit/plannerToolDeclarations';
import { buildCumulativePlannerOpsExplanation, isTerminalLocalEditRound } from '@/lib/chat-edit/plannerRuntimeUtils';
import { buildTextToolDescriptions, stripAllToolMarkers, TOOL_CALL_END, TOOL_CALL_MARKER, TOOL_RESULT_END, TOOL_RESULT_MARKER } from '@/lib/chat-edit/textModeToolCalls';
import { findSeparatorSpan, shouldRetryPlainTextNoEdit } from '@/lib/chat-edit/editLoopUtils';
import { guardAggregateToolContext, guardToolResult } from '@/lib/chat-edit/toolResultGuards';
import { logToolCall } from '@/lib/chat-edit/toolLogger';
import { countAppliedOpsForDisplay, fixMarkdownTablesInText, formatReviewReportForChat, isDangerouslyPartialLegacyBlocks } from '@/lib/chat-edit/responseFormatting';
import { buildVerificationPendingItems, countStructuredReviewChanges } from '@/lib/chat-edit/reviewReportUtils';
import { dedupeSameRoundToolCallsForTest, getFetchBatchEndIndex, trimCoveredReferenceRangeCallsForTest } from '@/lib/chat-edit/referenceToolCallFilters';
import { buildToolExecutionEvidence, buildToolExecutionKey, buildToolExecutionPendingItems, hasRunnableEditOps, recordToolExecution, type ToolExecutionRecord } from '@/lib/chat-edit/toolExecutionTracker';
import { detectRiskyDeleteInsertRewrite, formatEditDocumentDetail, resultLooksLikeToolError, toolStepInfo } from '@/lib/chat-edit/toolStepPresentation';
import { normalizeBlocksSpacing } from '@/lib/document-ops/applyOps';
import { promotePlainTextToolCalls } from '@/lib/chat-edit/plainTextToolCallCompat';
export interface RunEditLoopResult {
    text: string;
    blocks: any[];
    toolCalls: ToolCall[];
    loopCount: number;
    exitReason: string;
    blocksModifiedByTools: boolean;
    toolWarnings: string[];
    nativeWebSearchCitations: CodexNativeWebSearchCitation[];
}

export interface RunEditLoopParams {
    provider?: string;
    systemPrompt: string;
    messages: LLMMessage[];
    tools: ToolDeclaration[];
    llmProvider: LLMProvider;
    llmOptions: LLMStreamOptions;
    blocks: any[];
    maxLoops: number;
    send: (data: object) => Promise<void>;
    executeTool: (call: ToolCall) => Promise<string>;
    /** 'native' = API function calling (Gemini, Copilot, DeepSeek). 'text' = <|tool_call|> markers (Ollama, ZAI, ClaudeCode, etc.) */
    mode?: 'native' | 'text';
    /** Solo revisión/auditoría: permitir inspección y cerrar con informe, sin exigir edición. */
    reviewOnly?: boolean;
    /** Modo plan: investigar y proponer una edicion aprobable sin aplicarla. */
    planOnly?: boolean;
    citationStyle?: CitationStyle;
}

export function summarizeToolResultForUser(result: string): string {
    const lines = result
        .split('\n')
        .map(line => line.trim())
        .filter(line => line && !line.includes('HERRAMIENTA:') && !isToolSeparatorLine(line));

    const resultLine = lines.find(line => line.toLowerCase().startsWith('resultado:'));
    if (resultLine) return textAfterFirstColon(resultLine);

    const explanationLine = lines.find(line => line.toLowerCase().startsWith('explicacion:'));
    if (explanationLine) return textAfterFirstColon(explanationLine);

    return lines[0] ?? result.slice(0, 120).trim();
}

function normalizeNativeToolCallPayload(payload: unknown): ToolCall | null {
    if (!payload || typeof payload !== 'object') return null;
    const record = payload as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name) return null;

    const rawArgs = record.args ?? record.arguments ?? record.argumentsJson ?? {};
    let args: Record<string, unknown> = {};
    if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
        args = rawArgs as Record<string, unknown>;
    } else if (typeof rawArgs === 'string' && rawArgs.trim()) {
        try {
            const parsed = JSON.parse(rawArgs);
            args = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? parsed as Record<string, unknown>
                : {};
        } catch {
            try {
                const repaired = JSON.parse(jsonrepair(rawArgs));
                args = repaired && typeof repaired === 'object' && !Array.isArray(repaired)
                    ? repaired as Record<string, unknown>
                    : {};
            } catch {
                args = {};
            }
        }
    }

    return { name, args };
}

export function parseNativeToolCallChunk(chunk: string): ToolCall | null {
    if (!chunk.startsWith('\x00TOOL_CALL\x00')) return null;
    try {
        return normalizeNativeToolCallPayload(JSON.parse(chunk.slice('\x00TOOL_CALL\x00'.length)));
    } catch {
        return null;
    }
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

export async function runEditLoop(params: RunEditLoopParams): Promise<RunEditLoopResult> {
    const {
        systemPrompt,
        messages,
        tools,
        llmProvider,
        llmOptions,
        blocks,
        maxLoops,
        send: rawSend,
        executeTool,
        mode = 'native',
        reviewOnly = false,
    } = params;

    const send = async (data: object) => {
        try {
            await Promise.resolve(rawSend(data));
        } catch {
            // Progress streaming is best-effort; provider/tool loops must keep running.
        }
    };

    const isTextMode = mode === 'text';

    // In text mode, append tool descriptions to system prompt
    const effectiveSystem = isTextMode
        ? systemPrompt + buildTextToolDescriptions(tools, params.citationStyle)
        : systemPrompt;

    let loopCount = 0;
    const allToolCalls: ToolCall[] = [];
    let exitReason = 'max_loops';
    let textBuffer = '';
    let rawBuffer = ''; // Only used in text mode for marker scanning
    let consecutiveInspectionRounds = 0;
    let consecutiveResearchRoundsWithoutEdit = 0;
    let researchToolsLocked = false;
    let usedSpecializedCorrection = false;
    let blocksModifiedByTools = false;
    let forceFinalNoTools = false;
    const softLoopLimit = maxLoops;
    const hardLoopLimit = Math.max(maxLoops, 80);
    let loopLimit = hardLoopLimit;
    let softLimitNoticeSent = false;
    let finalizationReserved = false;
    const toolWarnings: string[] = [];
    const nativeWebSearchCitations = new Map<string, CodexNativeWebSearchCitation>();
    const nativeWebSearchStepIndices = new Map<string, number>();
    const activeNativeWebSearches = new Set<string>();
    let nextAnonymousNativeWebSearchId = 0;
    let nextNativeWebSearchStepOffset = 0;
    let bibliographyRewriteRepairPending = false;
    let warningRepairAttempts = 0;
    const MAX_WARNING_REPAIR_ATTEMPTS = 2;
    let emptyResponseRetries = 0;
    const MAX_EMPTY_RESPONSE_RETRIES = 2;
    const readBlockCoverage = new Set<number>();
    const inspectionToolNames = new Set(['read_blocks', 'search_document', 'grep_search', 'get_document_stats']);
    // Active research tools gather NEW information — they don't count as passive inspection
    const researchToolNames = new Set(['web_search', 'web_fetch', 'check_link_connectivity', 'resolve_doi', 'fetch_batch_references', 'verify_reference_content_APA7']);
    const correctionToolNames = new Set(['correct_in_text_citations', 'correct_references', 'fix_merged_words', 'enforce_parenthetical_citations']);
    const auditToolNames = new Set(['audit_in_text_citations', 'find_unused_references']);
    const specializedToolNames = new Set([...correctionToolNames, ...auditToolNames]);
    const resultLooksLikeWarning = (callName: string, result: string) => {
        if (callName !== 'edit_document') return false;
        return /EDICI[ÓO]N PARCIAL|Advertencias:|Op .*omitida|rechazada|no se pudo aplicar/i.test(result);
    };
    const callHasRiskyBibliographyRewrite = (call: ToolCall) =>
        call.name === 'edit_document'
        && detectRiskyDeleteInsertRewrite(Array.isArray(call.args?.ops) ? call.args.ops : []) !== null;
    const hasRiskyBibliographyRewriteWarning = () => bibliographyRewriteRepairPending;
    const clearResolvedToolWarnings = (callName: string) => {
        if (hasRiskyBibliographyRewriteWarning() && callName !== 'correct_references') {
            return;
        }
        if (correctionToolNames.has(callName)) {
            if (callName === 'correct_references') bibliographyRewriteRepairPending = false;
            toolWarnings.length = 0;
            return;
        }
        if (callName !== 'edit_document') return;
        toolWarnings.length = 0;
    };
    const resultLooksModified = (callName: string, result: string) => {
        if (resultLooksLikeToolError(result)) return false;
        if (callName === 'edit_document') {
            const match = result.match(/(\d+)\s*\/\s*(\d+)\s+operaciones ejecutadas/i);
            return match ? Number(match[1]) > 0 : true;
        }
        if (callName === 'enforce_parenthetical_citations') {
            return !/ya estaban|sin cambios/i.test(result);
        }
        if (correctionToolNames.has(callName)) {
            return !/sin cambios|no se detectaron|ya estaban/i.test(result);
        }
        return false;
    };
    // Acumula resultados de herramientas de corrección para el resumen final dinámico
    const toolResultLog: { name: string; summary: string }[] = [];
    let capturedUsageInfo: { model: string; usage: GeminiUsageMetadata } | null = null;
    const accumulateUsage = (model: string, rawUsage: any) => {
        const promptTokenCount = Number(rawUsage?.promptTokenCount ?? rawUsage?.input_tokens ?? rawUsage?.prompt_tokens ?? 0);
        const candidatesTokenCount = Number(rawUsage?.candidatesTokenCount ?? rawUsage?.output_tokens ?? rawUsage?.completion_tokens ?? 0);
        const totalTokenCount = Number(rawUsage?.totalTokenCount ?? rawUsage?.total_tokens ?? promptTokenCount + candidatesTokenCount);
        const cacheHitTokens = Number(rawUsage?.cacheHitTokens ?? rawUsage?.prompt_cache_hit_tokens ?? rawUsage?.promptTokensDetails?.cachedTokens ?? 0);
        if (!capturedUsageInfo || capturedUsageInfo.model !== model) {
            capturedUsageInfo = {
                model,
                usage: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0, cacheHitTokens: 0 },
            };
        }
        capturedUsageInfo.usage.promptTokenCount += promptTokenCount;
        capturedUsageInfo.usage.candidatesTokenCount += candidatesTokenCount;
        capturedUsageInfo.usage.totalTokenCount += totalTokenCount;
        capturedUsageInfo.usage.cacheHitTokens = (capturedUsageInfo.usage.cacheHitTokens ?? 0) + cacheHitTokens;
    };
    const getReadCoverage = () => {
        const total = Array.isArray(blocks) ? blocks.length : 0;
        if (total === 0) return { complete: true, covered: 0, total: 0, nextMissing: 0 };
        let nextMissing = -1;
        for (let i = 0; i < total; i++) {
            if (!readBlockCoverage.has(i)) {
                nextMissing = i;
                break;
            }
        }
        return {
            complete: nextMissing === -1,
            covered: readBlockCoverage.size,
            total,
            nextMissing: nextMissing === -1 ? total : nextMissing,
        };
    };

    while (loopCount < loopLimit) {
        const toolCallsThisTurn: ToolCall[] = [];
        textBuffer = '';
        rawBuffer = '';

        // ── Emit progress: LLM deciding ──
        info(`[single-loop] Ronda ${loopCount + 1}/${loopLimit}: consultando LLM...`);
        const roundStepIndex = 1000 + loopCount * 100;
        try {
            await Promise.resolve(send({
                reasoning_step: {
                    phase: 'plan',
                    stepIndex: roundStepIndex,
                    label: `Ronda ${loopCount + 1}/${loopLimit}`,
                    detail: 'El LLM está decidiendo si necesita herramientas o generar la respuesta final...',
                    status: 'running',
                },
            }));
        } catch {
            // A disconnected progress stream should not cancel the edit loop.
        }

        const toolsForThisRound = researchToolsLocked && !reviewOnly
            ? tools.filter(tool => !researchToolNames.has(tool.name))
            : tools;
        const streamOptions: LLMStreamOptions = {
            ...llmOptions,
            onCodexWebSearchEvent: async (event: CodexNativeWebSearchEvent) => {
                await llmOptions.onCodexWebSearchEvent?.(event);
                if (event.kind === 'citation') {
                    nativeWebSearchCitations.set(event.citation.url, event.citation);
                    return;
                }

                const itemId = event.itemId?.trim();
                const eventKey = itemId || `anonymous-${nextAnonymousNativeWebSearchId++}`;
                const activeKey = itemId || 'anonymous';
                if (event.status === 'completed') activeNativeWebSearches.delete(activeKey);
                else activeNativeWebSearches.add(activeKey);

                // Codex emits several lifecycle events for one search. Reuse the
                // same step for that item, but allocate a new step for every
                // different search so the UI keeps the complete search history.
                const stepKey = `${loopCount}:${eventKey}`;
                let stepIndex = nativeWebSearchStepIndices.get(stepKey);
                if (stepIndex === undefined) {
                    stepIndex = 3000 + loopCount * 100 + nextNativeWebSearchStepOffset++;
                    nativeWebSearchStepIndices.set(stepKey, stepIndex);
                }

                const statusLabel = event.status === 'completed'
                    ? 'Búsqueda nativa de Codex completada'
                    : event.status === 'searching'
                        ? 'Codex está buscando en la web'
                        : 'Codex inició una búsqueda web nativa';
                try {
                    await send({
                        reasoning_step: {
                            phase: 'execute',
                            stepIndex,
                            label: statusLabel,
                            detail: itemId ? `ID: ${itemId}` : 'Herramienta web_search de Codex',
                            toolName: 'web_search',
                            status: event.status === 'completed' ? 'completed' : 'running',
                            outcome: 'ok',
                        },
                    });
                    await send({
                        status: activeNativeWebSearches.size > 0 ? 'searching' : 'thinking',
                        webSearchSource: 'codex-native',
                        webSearchItemId: itemId,
                    });
                } catch {
                    // El cierre del stream de progreso no debe cancelar el loop.
                }
            },
            ...(isTextMode || forceFinalNoTools
                ? {} // Text mode: no tools/toolChoice passed to API
                : {
                    tools: toolsForThisRound as unknown[],
                    toolChoice: { mode: 'AUTO' },
                }),
        };
        info(`[single-loop] Ronda ${loopCount + 1}: mode=${mode} isTextMode=${isTextMode} forceFinalNoTools=${forceFinalNoTools} tools=${(streamOptions.tools as any[])?.length ?? 0}`);

        const stream = llmProvider.stream(effectiveSystem, messages, streamOptions);

        let streamChunkCount = 0;
        let streamToolCount = 0;
        let streamThoughtCount = 0;
        let streamTextChars = 0;
        let streamUsageCount = 0;
        let thoughtBuffer = ''; // Accumulate reasoning_content for DeepSeek thinking mode
        let thinkingStartedForRound = false;
        const tStreamStart = Date.now();

        for await (const chunk of stream) {
            streamChunkCount++;
            if (!isTextMode && chunk.startsWith('\x00TOOL_CALL\x00')) {
                streamToolCount++;
                const call = parseNativeToolCallChunk(chunk);
                if (call) {
                    toolCallsThisTurn.push(call);
                } else {
                    warn(`[single-loop] Ronda ${loopCount + 1}: tool call malformado: ${chunk.slice(0, 200)}`);
                }
            } else if (chunk.startsWith('\x00THOUGHT\x00')) {
                streamThoughtCount++;
                const thoughtChunk = chunk.slice('\x00THOUGHT\x00'.length);
                thoughtBuffer += thoughtChunk;
                try {
                    if (!thinkingStartedForRound) {
                        thinkingStartedForRound = true;
                        await send({ thinking_start: true });
                    }
                    await send({ thinking_delta: thoughtChunk });
                } catch { /* ignore */ }
            } else if (chunk.startsWith('\x00USAGE\x00')) {
                streamUsageCount++;
                try {
                    const usagePayload = JSON.parse(chunk.slice('\x00USAGE\x00'.length));
                    const usage = usagePayload.usage ?? usagePayload;
                    const usageModel = String(usagePayload.model ?? 'unknown');
                    accumulateUsage(usageModel, usage);
                    info(`[single-loop] Ronda ${loopCount + 1}: usage — input=${usage.input_tokens ?? '?'} output=${usage.output_tokens ?? '?'} maxOutput=${usage.max_output_tokens ?? '?'}`);
                } catch { /* ignore */ }
            } else {
                streamTextChars += chunk.length;
                textBuffer += chunk;
                if (isTextMode) rawBuffer += chunk;
            }
        }

        const streamDuration = Date.now() - tStreamStart;
        info(`[single-loop] Ronda ${loopCount + 1}: stream terminó — chunks=${streamChunkCount} tools=${streamToolCount} thoughts=${streamThoughtCount} usages=${streamUsageCount} textChars=${streamTextChars} duration=${streamDuration}ms`);

        // ── Text mode: scan for tool call markers ──
        try {
            await send({
                reasoning_step: {
                    phase: 'plan',
                    stepIndex: roundStepIndex,
                    label: `Ronda ${loopCount + 1}/${loopLimit}`,
                    detail: toolCallsThisTurn.length > 0
                        ? `${toolCallsThisTurn.length} herramienta(s) seleccionada(s)`
                        : 'La ronda terminó sin solicitar herramientas',
                    status: 'completed',
                    outcome: 'ok',
                },
            });
        } catch { /* ignore */ }

        if (thinkingStartedForRound && thoughtBuffer) {
            try { await send({ thinking_end: thoughtBuffer }); } catch { /* ignore */ }
        }

        if (isTextMode && rawBuffer) {
            const parsed = promotePlainTextToolCalls(rawBuffer, toolsForThisRound);
            if (parsed?.calls.length) {
                toolCallsThisTurn.push(...parsed.calls);
                textBuffer = parsed.remaining;
            }
        } else if (!forceFinalNoTools && toolCallsThisTurn.length === 0 && textBuffer.trim()) {
            const promoted = promotePlainTextToolCalls(textBuffer, toolsForThisRound);
            if (promoted?.calls.length) {
                info(`[single-loop] Ronda ${loopCount + 1}: promoviendo tool call textual a nativo (${promoted.calls.map(call => call.name).join(', ')})`);
                toolCallsThisTurn.push(...promoted.calls);
                textBuffer = promoted.remaining;
            }
        }

        // ── No tool calls → LLM is done generating ──
        if (forceFinalNoTools && toolCallsThisTurn.length > 0) {
            warn(`[single-loop] Ronda ${loopCount + 1}: herramientas ignoradas porque forceFinalNoTools=true`);
            toolCallsThisTurn.length = 0;
            textBuffer = textBuffer.trim();
        }

        if (toolCallsThisTurn.length === 0) {
            const trimmedBuffer = textBuffer.trim();
            const finalJsonShape = reviewOnly ? '{ "blocks": null }' : '{ "blocks": [...] }';
            info(`[single-loop] Ronda ${loopCount + 1}: sin herramientas — trimmedBuffer=${trimmedBuffer.length} chars, textBuffer=${textBuffer.length} chars, loopCount=${loopCount}, rawBuffer=${rawBuffer.length} chars`);

                        const isTruncatedToolCallSystemError = trimmedBuffer.includes('[SYSTEM ERROR: The tool call') && trimmedBuffer.includes('truncated due to max_tokens limit');
            if (isTruncatedToolCallSystemError && loopCount < hardLoopLimit - 1) {
                warn(`[single-loop] Ronda ${loopCount + 1}: tool call truncado por max_tokens detectado en buffer. Extendiendo loop para reintento.`);
                const nextLoopLimit = Math.min(hardLoopLimit, loopLimit + 1);
                loopLimit = nextLoopLimit;
                messages.push({
                    role: 'user',
                    content: trimmedBuffer + '\n\n[RECORDATORIO CRÍTICO] Tu llamada a herramienta se cortó porque el JSON era demasiado grande para el límite de salida del modelo. Por favor, REINTENTA la operación pero DIVÍDELA en pasos más pequeños (ej: edita solo 1 o 2 referencias a la vez en lugar de todas juntas).',
                });
                textBuffer = ''; 
                loopCount++;
                continue;
            }

            // Detect truncated/incomplete tool call markers in text (native mode fallback)
            // If the LLM started generating tool calls as text but got cut off,
            // the buffer will contain <|tool_calls|> or similar markers with no tool content.
            const looksLikeTruncatedToolCalls = trimmedBuffer.length < 200
                && (/<\|tool_calls?\|?>?\s*$/.test(trimmedBuffer)
                    || /^\s*<\|tool_calls?\|?>?\s*$/.test(trimmedBuffer)
                    || trimmedBuffer.includes('<|tool_calls'));
            const looksLikeTextToolCall = /<[\|｜][^>]*(tool_calls?|invoke)[^>]*>/i.test(trimmedBuffer)
                || /<\/[\|｜][^>]*(tool_calls?|invoke)[^>]*>/i.test(trimmedBuffer)
                || trimmedBuffer.includes('DSML');
            if (forceFinalNoTools && looksLikeTextToolCall && loopCount < hardLoopLimit - 1) {
                if (loopCount >= loopLimit - 1) {
                    loopLimit = Math.min(hardLoopLimit, loopCount + 2);
                }
                const closureJsonShape = reviewOnly ? '{ "blocks": null }' : '{ "ops": [] }';
                warn(`[single-loop] Ronda ${loopCount + 1}: DeepSeek generó tool call textual con herramientas deshabilitadas. Reintentando cierre textual.`);
                messages.push({
                    role: 'user',
                    content: [
                        '[RECORDATORIO CRÍTICO] Tu respuesta anterior intentó llamar una herramienta como texto.',
                        'Las herramientas están deshabilitadas en este cierre. NO escribas etiquetas DSML, tool_calls, invoke ni JSON de herramientas.',
                        'Responde únicamente con:',
                        '---JSON---',
                        closureJsonShape,
                        '---EXPLICACIÓN---',
                        reviewOnly
                            ? 'El informe solicitado por el usuario, en texto normal.'
                            : 'Un cierre breve en texto normal indicando que los cambios aplicados ya quedaron incorporados.',
                    ].join('\n'),
                });
                loopCount++;
                continue;
            }
            if (looksLikeTruncatedToolCalls && loopCount < loopLimit - 1) {
                warn(`[single-loop] Ronda ${loopCount + 1}: respuesta truncada (posible tool call de texto) — raw="${trimmedBuffer.slice(0, 200)}". Reintentando ronda.`);
                messages.push({
                    role: 'user',
                    content: [
                        '[RECORDATORIO] Tu respuesta se cortó. NO uses marcadores de texto como <|tool_calls|> — usa las herramientas nativas (function calling) o genera directamente el JSON final.',
                        '',
                        'Si ya tienes toda la información necesaria, genera AHORA el resultado final:',
                        '```',
                        '---JSON---',
                        '{ "ops": [] }',
                        '---EXPLICACIÓN---',
                        'Tu explicación aquí.',
                        '```',
                    ].join('\n'),
                });
                // Also capture this as rawBuffer so text mode parser has a chance next round
                loopCount++;
                continue;
            }

            // If the LLM generated no meaningful text and didn't call tools,
            // it may be stuck or lost in context. Retry up to MAX_EMPTY_RESPONSE_RETRIES times.
            if (!trimmedBuffer && loopCount > 0) {
                emptyResponseRetries++;
                if (emptyResponseRetries > MAX_EMPTY_RESPONSE_RETRIES) {
                    // LLM is stuck in a pure-thinking loop — force final output
                    warn(`[single-loop] Ronda ${loopCount + 1}: LLM stuck after ${emptyResponseRetries} empty retries — forcing final response`);
                    forceFinalNoTools = true;
                    messages.push({
                        role: 'user',
                        content: [
                            '[CIERRE FORZADO] Has generado respuestas vacías repetidamente.',
                            'Debes generar AHORA el cierre final con los cambios ya aplicados. NO llames más herramientas.',
                            '',
                            'Formato obligatorio:',
                            '---JSON---',
                            '{"ops":[]}',
                            '---EXPLICACIÓN---',
                            'Resume los cambios ya realizados y cierra.',
                        ].join('\n'),
                    });
                } else {
                    warn(`[single-loop] Ronda ${loopCount + 1}: LLM no generó texto ni herramientas — inyectando recordatorio y reintentando (intento ${emptyResponseRetries}/${MAX_EMPTY_RESPONSE_RETRIES})`);
                    messages.push({
                        role: 'user',
                        content: [
                            '[RECORDATORIO] No se recibió tu respuesta. Debes generar AHORA el resultado final.',
                            '',
                            'Formato requerido:',
                            '```',
                            '---JSON---',
                            finalJsonShape,
                            '---EXPLICACIÓN---',
                            'Tu explicación aquí.',
                            '```',
                            '',
                            'NO llames herramientas en esta ronda. Solo genera el JSON y la explicación.',
                        ].join('\n'),
                    });
                }
                loopCount++;
                continue;
            }
            if (shouldRetryPlainTextNoEdit({
                reviewOnly,
                hasBlocks: Array.isArray(blocks) && blocks.length > 0,
                blocksModifiedByTools,
                text: trimmedBuffer,
                loopCount,
                loopLimit,
            })) {
                warn(`[single-loop] Ronda ${loopCount + 1}: texto plano sin ediciones aplicadas; solicitando accion estructurada`);
                textBuffer = '';
                messages.push({
                    role: 'user',
                    content: [
                        '[FORMATO ESTRUCTURADO REQUERIDO]',
                        blocksModifiedByTools 
                            ? 'Ya has realizado cambios en el documento, pero tu respuesta actual está en texto plano.' 
                            : 'Una respuesta en texto plano no modifica el documento.',
                        'Para cerrar la tarea, DEBES usar el formato estructurado:',
                        '---JSON---',
                        '{"ops":[]}',
                        '---EXPLICACIÓN---',
                        blocksModifiedByTools
                            ? 'Proporciona una explicación DETALLADA y COMPLETA de todos los cambios realizados y los resultados finales.'
                            : 'Explica detalladamente por qué no se aplicaron cambios y cuáles fueron tus hallazgos.',
                        'No cierres en texto plano.',
                    ].join('\n'),
                });
                loopCount++;
                continue;
            }
            if (!reviewOnly && toolWarnings.length > 0 && warningRepairAttempts < MAX_WARNING_REPAIR_ATTEMPTS && loopCount < hardLoopLimit - 1) {
                const latestWarnings = toolWarnings.slice(-3);
                const hasRiskyBibliographyRewriteWarning = bibliographyRewriteRepairPending;
                const nextLoopLimit = Math.max(loopLimit, Math.min(hardLoopLimit, loopCount + 2));
                if (nextLoopLimit > loopLimit) {
                    loopLimit = nextLoopLimit;
                    warn(`[single-loop] Extendiendo limite de rondas a ${loopLimit}/${hardLoopLimit} por advertencias de edicion antes del cierre`);
                }
                warningRepairAttempts++;
                textBuffer = '';
                messages.push({
                    role: 'user',
                    content: [
                        '[REPARACION REQUERIDA] No generes cierre final todavia.',
                        'Hay advertencias de herramientas de edicion: algunas operaciones no se aplicaron.',
                        '',
                        latestWarnings.map(w => `- ${w}`).join('\n'),
                        '',
                        hasRiskyBibliographyRewriteWarning
                            ? [
                                'REGLA ESPECIFICA PARA BIBLIOGRAFIA:',
                                '- No uses delete+insert para reconstruir la bibliografia.',
                                '- La siguiente accion debe ser llamar correct_references si esa herramienta esta disponible.',
                                '- correct_references debe convertir los ListItem que el modelo clasifique como fuentes finales a Reference y normalizarlas.',
                                '- Si ya tienes indices exactos de bloques existentes, usa modify o patch_text sobre esos bloques; conserva URLs y fuentes citadas.',
                                '- Solo despues de tener bloques Reference finales llama correct_in_text_citations para ajustar citas intratextuales.',
                                '- No generes cierre final mientras esta advertencia siga pendiente y no hayas intentado correct_references.',
                                '',
                            ].join('\n')
                            : '',
                        'Debes hacer una de estas dos cosas ahora:',
                        hasRiskyBibliographyRewriteWarning
                            ? '1. Llama correct_references ahora. Despues, si faltan cambios concretos, usa edit_document solo para cambios puntuales con indices/texto actuales.'
                            : '1. Si todavia faltan cambios concretos, lee los bloques exactos necesarios y aplica SOLO las correcciones pendientes con edit_document usando el texto actual del documento.',
                        '2. Si una advertencia ya no aplica o no puede corregirse con los datos disponibles, genera un cierre final que indique explicitamente que la ejecucion queda incompleta y enumere que puntos no pudieron verificarse o aplicarse.',
                        '',
                        'No afirmes que todos los problemas fueron corregidos mientras existan advertencias sin resolver.',
                    ].join('\n'),
                });
                loopCount++;
                continue;
            }
            exitReason = 'llm_finished';
            info(`[single-loop] Ronda ${loopCount + 1}: LLM terminó herramientas — generando respuesta final`);
            await send({
                reasoning_step: {
                    phase: 'reflect',
                    stepIndex: 1000 + loopCount * 100 + 90,
                    label: 'Generando respuesta final',
                    detail: 'El LLM tiene suficiente información. Escribiendo JSON y explicación...',
                    status: 'completed',
                    outcome: 'ok',
                },
            });
            break;
        }

        // ── Emit progress: tools chosen ──
        info(`[single-loop] Ronda ${loopCount + 1}/${loopLimit}: herramientas → ${toolCallsThisTurn.map(tc => tc.name).join(', ')}`);
        await send({
            reasoning_step: {
                phase: 'plan',
                stepIndex: 1000 + loopCount * 100 + 10,
                label: `${toolCallsThisTurn.length} herramienta(s) seleccionada(s)`,
                detail: toolCallsThisTurn.map(tc => tc.name.replace(/_/g, ' ')).join(', '),
                status: 'completed',
                outcome: 'ok',
            },
        });

        // Record tool calls
        allToolCalls.push(...toolCallsThisTurn);
        for (const call of toolCallsThisTurn) {
            if (call.name !== 'read_blocks' || !Array.isArray(blocks)) continue;
            const rawFrom = Number(call.args?.from);
            const rawTo = Number(call.args?.to);
            if (!Number.isFinite(rawFrom)) continue;
            const from = Math.max(0, Math.min(blocks.length - 1, Math.floor(rawFrom)));
            const requestedTo = Number.isFinite(rawTo) ? Math.floor(rawTo) : from;
            const to = Math.max(from, Math.min(blocks.length - 1, from + 29, requestedTo));
            for (let i = from; i <= to; i++) readBlockCoverage.add(i);
        }

        if (isTextMode) {
            // ── Text mode: append assistant message with tool call markers ──
            const assistantContent = toolCallsThisTurn
                .map(tc => `${TOOL_CALL_MARKER}${JSON.stringify({ name: tc.name, args: tc.args })}${TOOL_CALL_END}`)
                .join('\n');
            messages.push({ role: 'assistant', content: assistantContent });

            // Execute tools and collect results
            const resultBlocks: string[] = [];
            let sendPromise = Promise.resolve();
            const safeSend = (data: any) => {
                sendPromise = sendPromise.then(() => {
                    try {
                        return Promise.resolve(send(data)).catch(() => {});
                    } catch {
                        return undefined;
                    }
                });
                return sendPromise;
            };

            const executedTools = await Promise.all(toolCallsThisTurn.map(async (call, callIndex) => {
                const t0 = Date.now();
                const stepInfo = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
                const toolStepIndex = 1000 + loopCount * 100 + 20 + callIndex;
                await safeSend({
                    reasoning_step: {
                        phase: 'execute',
                        stepIndex: toolStepIndex,
                        label: stepInfo.label,
                        detail: stepInfo.detail || 'Ejecutando herramienta...',
                        toolName: call.name,
                        status: 'running',
                    },
                });

                let result: string;
                let status = 'ok';
                try {
                    result = await executeTool(call);
                } catch (err: any) {
                    result = `Error: ${err?.message ?? String(err)}`;
                    status = 'error';
                }

                // Reuse per-tool limits from guardToolResult (head+tail, tool-specific)
                result = guardToolResult(result, call.name);
                if (resultLooksLikeToolError(result)) status = 'error';

                const elapsed = Date.now() - t0;
                info(`[single-loop] ${call.name} → ${status === 'ok' ? 'OK' : 'ERROR'} en ${elapsed}ms (${result.length} chars)`);

                await safeSend({
                    reasoning_step: {
                        phase: 'execute',
                        stepIndex: toolStepIndex,
                        label: stepInfo.label,
                        detail: `${stepInfo.detail ? stepInfo.detail + ' · ' : ''}${status === 'ok' ? 'Completado' : 'Error'} · ${elapsed > 1000 ? `${(elapsed / 1000).toFixed(1)}s` : `${elapsed}ms`} · ${result.length} chars`,
                        toolName: call.name,
                        status: 'completed',
                        outcome: status === 'ok' ? 'ok' : 'failed',
                    },
                });

                return { call, status, result, elapsed };
            }));

            for (const { call, status, result } of executedTools) {
                if (callHasRiskyBibliographyRewrite(call)) {
                    bibliographyRewriteRepairPending = true;
                }
                if (status === 'ok' && resultLooksModified(call.name, result)) {
                    blocksModifiedByTools = true;
                }
                if (status === 'error' || resultLooksLikeWarning(call.name, result)) {
                    toolWarnings.push(`${call.name}: ${result.slice(0, 1200)}`);
                    if (call.name === 'edit_document') researchToolsLocked = true;
                } else if (status === 'ok') {
                    clearResolvedToolWarnings(call.name);
                }
                // Registrar resultado de herramientas de corrección para el resumen final
                if (status === 'ok' && specializedToolNames.has(call.name)) {
                    // Extraer primera línea útil del resultado (sin prefijos de error)
                    toolResultLog.push({ name: call.name, summary: summarizeToolResultForUser(result) });
                }

                resultBlocks.push([
                    TOOL_RESULT_MARKER,
                    `name: ${call.name}`,
                    `status: ${status}`,
                    `chars: ${result.length}`,
                    `───`,
                    result,
                    `───`,
                    TOOL_RESULT_END,
                ].join('\n'));
            }

            const usedCorrectionTool = toolCallsThisTurn.some(tc => correctionToolNames.has(tc.name));
            const usedAuditTool = toolCallsThisTurn.some(tc => auditToolNames.has(tc.name));
            const riskyBibliographyRepairFollowUp = hasRiskyBibliographyRewriteWarning()
                ? [
                    '⛔ REPARACION OBLIGATORIA DE BIBLIOGRAFIA:',
                    'La ultima edicion masiva de referencias fue bloqueada.',
                    'No uses delete+insert para bibliografia.',
                    'Llama correct_references AHORA para que el modelo convierta/corrija los ListItem de fuentes finales como Reference.',
                    'Despues llama correct_in_text_citations si el texto todavia tiene citas numericas o inconsistentes.',
                    'No generes cierre final hasta intentar esas herramientas especializadas.',
                ].join('\n')
                : '';
            const wrapUp = riskyBibliographyRepairFollowUp || usedCorrectionTool || usedAuditTool
                ? [
                    riskyBibliographyRepairFollowUp || (usedCorrectionTool ? '✅ La herramienta se ejecutó correctamente.' : '✅ La auditoría se ejecutó correctamente.'),
                    '',
                    riskyBibliographyRepairFollowUp
                        ? ''
                        : [
                            'AHORA:',
                            '- Si la tarea del usuario requiere OTRA herramienta especializada (correct_references, correct_in_text_citations, fix_merged_words), llámala AHORA.',
                            '- Si necesitas INSERTAR, ELIMINAR o MODIFICAR bloques (añadir referencias faltantes, eliminar huérfanas, corregir texto), usa edit_document AHORA con TODAS las operaciones en una sola llamada.',
                            '- Si YA aplicaste todos los cambios necesarios, genera el resultado final:',
                            '```',
                            '---JSON---',
                            '{ "ops": [] }',
                            '---EXPLICACIÓN---',
                            'Describe qué hizo cada herramienta y el resultado.',
                            '```',
                            '',
                            usedCorrectionTool
                                ? 'No sigas investigando si ya tienes los datos para editar. Usa edit_document.'
                                : 'Si esta es una revisión sin ediciones, puedes seguir inspeccionando lo necesario para completar la cobertura y luego emitir el informe.',
                        ].join('\n'),
                ].join('\n')
                : '';

            messages.push({
                role: 'user',
                content: wrapUp ? wrapUp + '\n\n' + resultBlocks.join('\n') : resultBlocks.join('\n'),
            });
        } else {
            // ── Native mode: use functionCall/functionResponse parts ──
            // Include reasoning_content (thoughtBuffer) so DeepSeek thinking mode
            // can receive it back on the next API call and avoid the
            // "reasoning_content must be passed back" error.
            const assistantParts: any[] = [];
            if (thoughtBuffer) {
                assistantParts.push({ reasoningContent: thoughtBuffer });
            }
            assistantParts.push(...toolCallsThisTurn.map(tc => ({
                functionCall: { name: tc.name, args: tc.args },
            })));
            messages.push({ role: 'assistant', content: '', parts: assistantParts });

            const functionResponseParts: any[] = [];
            let sendPromiseNative = Promise.resolve();
            const safeSendNative = (data: any) => {
                sendPromiseNative = sendPromiseNative.then(() => {
                    try {
                        return Promise.resolve(send(data)).catch(() => {});
                    } catch {
                        return undefined;
                    }
                });
                return sendPromiseNative;
            };

            const executedToolsNative = await Promise.all(toolCallsThisTurn.map(async (call, callIndex) => {
                const t0 = Date.now();
                const stepInfo = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
                const toolStepIndex = 1000 + loopCount * 100 + 20 + callIndex;
                await safeSendNative({
                    reasoning_step: {
                        phase: 'execute',
                        stepIndex: toolStepIndex,
                        label: stepInfo.label,
                        detail: stepInfo.detail || 'Ejecutando herramienta...',
                        toolName: call.name,
                        status: 'running',
                    },
                });

                let result: string;
                try {
                    result = await executeTool(call);
                } catch (err: any) {
                    result = `Error: ${err?.message ?? String(err)}`;
                }

                // Reuse per-tool limits from guardToolResult (head+tail, tool-specific)
                result = guardToolResult(result, call.name);
                const isError = resultLooksLikeToolError(result);

                const elapsed = Date.now() - t0;
                info(`[single-loop] ${call.name} → ${isError ? 'ERROR' : 'OK'} en ${elapsed}ms (${result.length} chars)`);

                await safeSendNative({
                    reasoning_step: {
                        phase: 'execute',
                        stepIndex: toolStepIndex,
                        label: stepInfo.label,
                        detail: `${stepInfo.detail ? stepInfo.detail + ' · ' : ''}Completado · ${elapsed > 1000 ? `${(elapsed / 1000).toFixed(1)}s` : `${elapsed}ms`} · ${result.length} chars`,
                        toolName: call.name,
                        status: 'completed',
                        outcome: isError ? 'failed' : 'ok',
                    },
                });

                return { call, result, isError, elapsed };
            }));

            for (const { call, result, isError } of executedToolsNative) {
                emptyResponseRetries = 0; // LLM called tools — reset stuck-detection counter
                if (callHasRiskyBibliographyRewrite(call)) {
                    bibliographyRewriteRepairPending = true;
                }
                if (resultLooksModified(call.name, result)) {
                    blocksModifiedByTools = true;
                }
                if (isError || resultLooksLikeWarning(call.name, result)) {
                    toolWarnings.push(`${call.name}: ${result.slice(0, 1200)}`);
                    if (call.name === 'edit_document') researchToolsLocked = true;
                } else if (!isError) {
                    clearResolvedToolWarnings(call.name);
                }
                // Registrar resultado de herramientas de corrección para el resumen final
                if (correctionToolNames.has(call.name)) {
                    toolResultLog.push({ name: call.name, summary: summarizeToolResultForUser(result) });
                }

                functionResponseParts.push({
                    functionResponse: {
                        name: call.name,
                        response: { result },
                    },
                });
            }
            const responseContent = toolCallsThisTurn
                .map((tc, i) => {
                    const resp = functionResponseParts[i]?.functionResponse?.response?.result ?? '';
                    const preview = typeof resp === 'string' ? resp.slice(0, 120) : '';
                    return `${tc.name}: ${preview}${preview.length > 119 ? '...' : ''}`;
                })
                .join('\n');

            // Si esta ronda ejecutó herramientas de corrección especializadas,
            // generar instrucciones de cierre como MENSAJE SEPARADO (nunca mezclado
            // con functionResponse parts). Esto evita que los providers tengan que
            // separar texto de tool results manualmente.
            const usedCorrectionTool = toolCallsThisTurn.some(tc => correctionToolNames.has(tc.name));
            const usedAuditTool = toolCallsThisTurn.some(tc => auditToolNames.has(tc.name));
            const riskyBibliographyRepairFollowUpNative = hasRiskyBibliographyRewriteWarning()
                ? [
                    '⛔ REPARACION OBLIGATORIA DE BIBLIOGRAFIA:',
                    'La ultima edicion masiva de referencias fue bloqueada.',
                    'No uses delete+insert para bibliografia.',
                    'Llama correct_references AHORA para que el modelo convierta/corrija los ListItem de fuentes finales como Reference.',
                    'Despues llama correct_in_text_citations si el texto todavia tiene citas numericas o inconsistentes.',
                    'No generes cierre final hasta intentar esas herramientas especializadas.',
                ].join('\n')
                : '';
            const wrapUpNative = riskyBibliographyRepairFollowUpNative || usedCorrectionTool || usedAuditTool
                ? [
                    riskyBibliographyRepairFollowUpNative || (usedCorrectionTool ? '✅ La herramienta aplicó las correcciones. Los cambios ya están en el documento.' : '✅ La auditoría se ejecutó correctamente.'),
                    riskyBibliographyRepairFollowUpNative
                        ? ''
                        : [
                            '---EXPLICACIÓN---',
                            'Proporciona una explicación DETALLADA y COMPLETA de qué corrigió cada herramienta, qué hallazgos hubo en la auditoría y el resultado final.',
                            'No cierres en texto plano.',
                            '',
                            usedCorrectionTool
                                ? 'No sigas investigando si ya tienes los datos para editar. Usa edit_document.'
                                : 'Si esta es una revisión sin ediciones, puedes seguir inspeccionando lo necesario para completar la cobertura y luego emitir el informe.',
                        ].join('\n'),
                ].join('\n')
                : '';

            // Tool results: functionResponse parts only, no text mixing
            messages.push({
                role: 'user',
                content: responseContent,
                parts: functionResponseParts,
            });

            // Instructions as a SEPARATE user message — never mixed with parts.
            // Each provider serializes this cleanly without needing workarounds.
            if (wrapUpNative) {
                messages.push({
                    role: 'user',
                    content: wrapUpNative,
                });
            }
        }

        // ── Detección de rounds repetitivos de inspección ──
        if (toolCallsThisTurn.length > 0) {
            const usedEditDocumentThisTurn = toolCallsThisTurn.some(tc => tc.name === 'edit_document');
            if (usedEditDocumentThisTurn || toolCallsThisTurn.some(tc => correctionToolNames.has(tc.name))) {
                usedSpecializedCorrection = true;
                consecutiveInspectionRounds = 0;
                consecutiveResearchRoundsWithoutEdit = 0;
                if (usedEditDocumentThisTurn) {
                    researchToolsLocked = true;
                    if (!hasRiskyBibliographyRewriteWarning()) {
                        messages.push({
                            role: 'user',
                            content: [
                                'Ya aplicaste cambios con edit_document.',
                                'No vuelvas a buscar fuentes externas en esta tarea. Si falta algo, usa read_blocks/search_document para verificar texto local y edit_document para corregirlo.',
                                'Si los cambios ya quedaron aplicados, genera el cierre final con ---JSON--- {"ops": []} y explica el resultado.',
                            ].join('\n'),
                        });
                    }
                } else if (toolWarnings.length === 0) {
                    researchToolsLocked = false;
                } else {
                    researchToolsLocked = true;
                }
            } else if (toolCallsThisTurn.some(tc => researchToolNames.has(tc.name))) {
                // Active research is useful only for a few rounds. If it keeps happening
                // without edits, lock research tools so the next rounds must edit or close.
                consecutiveInspectionRounds = 0;
                consecutiveResearchRoundsWithoutEdit++;
                if (!reviewOnly && !blocksModifiedByTools && consecutiveResearchRoundsWithoutEdit === 3) {
                    messages.push({
                        role: 'user',
                        content: [
                            '⚠️ Ya ejecutaste varias rondas de investigacion externa sin editar el documento.',
                            'En la siguiente ronda debes elegir fuentes candidatas con la evidencia disponible y llamar edit_document con los cambios concretos en referencias y citas.',
                            'No busques equivalentes perfectos. Si una fuente no tiene reemplazo suficiente, dejala como pendiente explicito y edita solo las sustituciones seguras.',
                        ].join('\n'),
                    });
                }
                if (!reviewOnly && !blocksModifiedByTools && consecutiveResearchRoundsWithoutEdit >= 4) {
                    researchToolsLocked = true;
                    messages.push({
                        role: 'user',
                        content: [
                            '⛔ BLOQUEO DE BUSQUEDA: web_search, web_fetch, verify_reference_content_APA7 y herramientas similares quedan fuera de alcance por exceso de investigacion sin ediciones.',
                            'Debes hacer una de estas dos cosas ahora:',
                            '- Usar edit_document con TODAS las sustituciones seguras ya sustentadas por la evidencia acumulada.',
                            '- O generar el cierre con ---JSON--- {"ops": []} explicando que la ejecucion quedo incompleta y listando pendientes.',
                            'No vuelvas a buscar fuentes en internet en esta tarea.',
                        ].join('\n'),
                    });
                }
            } else if (toolCallsThisTurn.every(tc => inspectionToolNames.has(tc.name))) {
                consecutiveInspectionRounds++;
                // Warning: inject reminder before hard-close so LLM has a chance to act
                if (reviewOnly && consecutiveInspectionRounds >= 3 && !forceFinalNoTools) {
                    const coverage = getReadCoverage();
                    if (!coverage.complete) {
                        const nextTo = Math.min(coverage.total - 1, coverage.nextMissing + 29);
                        warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección en revisión, pero faltan bloques (${coverage.covered}/${coverage.total})`);
                        messages.push({
                            role: 'user',
                            content: `Aún no leíste el documento completo: cobertura ${coverage.covered}/${coverage.total} bloques. NO generes informe todavía. Continúa con read_blocks desde ${coverage.nextMissing} hasta ${nextTo}.`,
                        });
                    } else {
                        forceFinalNoTools = true;
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección en revisión — solicitando informe final`);
                    messages.push({
                        role: 'user',
                        content: [
                            'Ya leíste suficiente contexto para avanzar. NO edites el documento.',
                            'Genera AHORA el informe solicitado con ---JSON--- {"blocks":null} y ---EXPLICACIÓN---.',
                            'El informe completo visible para el usuario debe ir DESPUÉS de ---EXPLICACIÓN---. No escribas análisis antes de ---JSON---.',
                            'No uses bloques de codigo ni fences Markdown. La primera linea de tu respuesta debe ser exactamente ---JSON---.',
                            'Formato obligatorio: Markdown limpio, titulo breve, introduccion en parrafo separado, secciones como "### 1. DATOS", subsecciones como "#### 4.1 ...", etiquetas en negrita en su propia linea y hallazgos con viñetas.',
                            'No pegues encabezados con texto, no uses "---" entre secciones y no uses tablas con tabs; si haces resumen final, usa tabla Markdown con pipes.',
                            'Enumera omisiones, sobrantes, errores de formato y jerarquía según la guía del usuario.',
                        ].join('\n'),
                    });
                    }
                } else if (!usedSpecializedCorrection && consecutiveInspectionRounds === 3) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección — advirtiendo al LLM`);
                    messages.push({
                        role: 'user',
                        content: '⚠️ Has pasado 3 rondas consecutivas investigando (web_search, read_blocks, web_fetch, etc.) sin aplicar ningún cambio al documento. En la SIGUIENTE ronda DEBES llamar edit_document (u otra herramienta de edición: correct_references, fix_merged_words, enforce_parenthetical_citations) para aplicar las correcciones encontradas. Si ya tienes toda la información necesaria, NO sigas investigando — edita el documento AHORA.',
                    });
                } else if (!usedSpecializedCorrection && consecutiveInspectionRounds === 5) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección — ultima advertencia`);
                    messages.push({
                        role: 'user',
                        content: '⚠️⚠️ ÚLTIMA ADVERTENCIA: Has pasado 5 rondas sin editar. En la próxima ronda se forzará el cierre. Si tienes cambios pendientes, aplica edit_document AHORA. Si no, genera el resultado final.',
                    });
                }
                // Warning for post-correction: tell LLM to act or wrap up
                // Post-correction is TIGHT: 1 warning, then kill. The audit already found everything.
                if (usedSpecializedCorrection && consecutiveInspectionRounds === 2) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección tras corrección especializada — ÚLTIMA advertencia`);
                    messages.push({
                        role: 'user',
                        content: '⛔ ALTO. Las herramientas de corrección YA terminaron su trabajo. Has pasado 2 rondas adicionales solo inspeccionando (grep_search, search_document, read_blocks). Esto es INACEPTABLE.\n\nEN LA PRÓXIMA RONDA DEBES:\n- Usar edit_document para aplicar los cambios pendientes, O\n- Usar web_search para buscar fuentes de citas huérfanas, O\n- Generar el resultado final con ---JSON--- {"ops": []}.\n\nPROHIBIDO: grep_search, search_document, read_blocks. La auditoría YA encontró todo.\nSi la siguiente ronda es de inspección, el loop se cerrará forzosamente.',
                    });
                }
                if (usedSpecializedCorrection && consecutiveInspectionRounds >= 3) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección tras corrección especializada — forzando cierre`);
                    exitReason = 'excessive_inspection';
                    const correctionDetails = toolResultLog.length > 0
                        ? toolResultLog.map(r => `• **${r.name.replace(/_/g, ' ')}**: ${r.summary}`).join('\n')
                        : 'Las herramientas de corrección fueron ejecutadas.';
                    textBuffer = `---JSON---\n{"ops": []}\n---EXPLICACIÓN---\nSe aplicaron las siguientes correcciones al documento:\n\n${correctionDetails}`;
                    break;
                }
                if (reviewOnly && consecutiveInspectionRounds >= 5 && getReadCoverage().complete && !forceFinalNoTools) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección en revisión — forzando informe pendiente`);
                    exitReason = 'excessive_inspection';
                    textBuffer = '---JSON---\n{"blocks":null}\n---EXPLICACIÓN---\nNo se pudo generar el informe final antes del límite de inspección. Reintenta la revisión; el documento no fue modificado.';
                    break;
                }
                if (!reviewOnly && consecutiveInspectionRounds >= 6) {
                    warn(`[single-loop] ${consecutiveInspectionRounds} rondas consecutivas de inspección sin acción — permitiendo continuar por documento grande`);
                    const coverage = getReadCoverage();
                    const coverageNote = coverage.total > 0
                        ? `Cobertura local leida: ${coverage.covered}/${coverage.total} bloques.`
                        : 'Continua leyendo solo si necesitas mas evidencia local.';
                    messages.push({
                        role: 'user',
                        content: [
                            'Has acumulado varias rondas de lectura sin editar.',
                            coverageNote,
                            'Puedes seguir leyendo si el documento es grande y aun falta contexto necesario.',
                            'Cuando tengas evidencia suficiente, aplica cambios con edit_document o una herramienta especializada; si determinas que no hay cambios seguros, cierra explicando esa conclusion sin afirmar que editaste.',
                        ].join('\n'),
                    });
                }
            } else {
                consecutiveInspectionRounds = 0;
            }
        }

        const reachedSoftLimit = loopCount + 1 >= softLoopLimit;
        const nextRoundWouldExhaustLimit = loopCount + 1 >= loopLimit;
        if (reachedSoftLimit && !softLimitNoticeSent && !reviewOnly && !textBuffer.trim()) {
            softLimitNoticeSent = true;
            warn(`[single-loop] Limite suave ${softLoopLimit} alcanzado; continuando hasta ${hardLoopLimit} mientras haya progreso`);
            messages.push({
                role: 'user',
                content: [
                    `[PRESUPUESTO SUAVE ALCANZADO] Ya llegaste a ${softLoopLimit} rondas, pero puedes continuar si necesitas leer o editar mas partes del documento.`,
                    'No cierres solo por el contador. Sigue trabajando por pasos si hay progreso real.',
                    'Cuando termines las ediciones y verificaciones necesarias, genera el cierre final con ---JSON--- {"ops": []} y ---EXPLICACION---.',
                ].join('\n'),
            });
        }
        const canAddFinalizationRoundAfterEdit = !reviewOnly
            && (nextRoundWouldExhaustLimit || reachedSoftLimit)
            && toolCallsThisTurn.some(call => call.name === 'edit_document')
            && blocksModifiedByTools
            && toolWarnings.length === 0
            && !textBuffer.trim()
            && !finalizationReserved;
        if (canAddFinalizationRoundAfterEdit) {
            finalizationReserved = true;
            forceFinalNoTools = true;
            warn(`[single-loop] Reservando cierre textual tras edit_document`);
            messages.push({
                role: 'user',
                content: [
                    '[CIERRE REQUERIDO]',
                    'Ya aplicaste los cambios con edit_document.',
                    'No llames mas herramientas. Genera ahora el cierre final con:',
                    '---JSON---',
                    '{"ops":[]}',
                    '---EXPLICACIÓN---',
                    'Proporciona una explicación DETALLADA y COMPLETA de todos los cambios realizados (agregados o modificados), las fuentes verificadas y cualquier limitación o punto que no se pudo validar.',
                ].join('\n'),
            });
        }
        const canAddFinalizationRoundAfterVerificationRead = !reviewOnly
            && (nextRoundWouldExhaustLimit || reachedSoftLimit)
            && toolCallsThisTurn.every(call => inspectionToolNames.has(call.name))
            && blocksModifiedByTools
            && toolWarnings.length === 0
            && !textBuffer.trim()
            && !canAddFinalizationRoundAfterEdit
            && !finalizationReserved;
        if (canAddFinalizationRoundAfterVerificationRead) {
            finalizationReserved = true;
            forceFinalNoTools = true;
            warn(`[single-loop] Reservando cierre textual tras verificacion local`);
            messages.push({
                role: 'user',
                content: [
                    '[CIERRE REQUERIDO]',
                    'Ya aplicaste cambios al documento y acabas de verificar bloques locales.',
                    'No llames mas herramientas. Genera ahora el cierre final con:',
                    '---JSON---',
                    '{"ops":[]}',
                    '---EXPLICACIÓN---',
                    'Resume las ediciones aplicadas, menciona cualquier operación omitida o pendiente real, y no afirmes verificaciones que no realizaste.',
                ].join('\n'),
            });
        }

        loopCount++;
    }

    if (!textBuffer.trim() && blocksModifiedByTools) {
        exitReason = exitReason || 'max_loops';
        const correctionDetails = toolResultLog.length > 0
            ? toolResultLog.map(r => `- **${r.name.replace(/_/g, ' ')}**: ${r.summary}`).join('\n')
            : 'Se aplicaron algunas ediciones mediante herramientas, pero el cierre final no fue generado por el modelo.';
        textBuffer = [
            '---JSON---',
            '{"ops": []}',
            `---EXPLICACI${String.fromCharCode(211)}N---`,
            'Se alcanzo el limite de iteraciones antes de una verificacion final. El documento incluye las ediciones que si se aplicaron, pero la ejecucion debe tratarse como incompleta hasta revisar los pendientes.',
            '',
            correctionDetails,
        ].join('\n');
        warn(`[single-loop] Synthesized incomplete fallback response after max_loops with modified blocks`);
    } else if (!textBuffer.trim() && !blocksModifiedByTools) {
        exitReason = exitReason || 'max_loops';
        const usedTools = allToolCalls.map(call => call.name).join(', ') || 'ninguna';
        textBuffer = [
            '---JSON---',
            '{"ops": []}',
            `---EXPLICACI${String.fromCharCode(211)}N---`,
            'La ejecucion alcanzo el limite de iteraciones sin aplicar cambios al documento.',
            '',
            `Herramientas usadas: ${usedTools}.`,
            '',
            'No se realizaron modificaciones. Reintenta con un alcance mas acotado o selecciona las fuentes concretas que deben reemplazarse.',
        ].join('\n');
        warn(`[single-loop] Synthesized incomplete fallback response after max_loops without edits`);
    }
    // Strip any unprocessed tool call/result markers from the final text.
    // Uses indexOf instead of regex — immune to encoding quirks, invisible chars,
    // catastrophic backtracking, and other regex edge cases.
    const cleanText = stripAllToolMarkers(textBuffer ?? '').trim();

    // Debug: log what the LLM actually generated when the final text is empty
    if (!cleanText && textBuffer) {
        warn(`[single-loop] Final text became empty after stripping. Raw textBuffer (${textBuffer.length} chars): ${JSON.stringify(textBuffer.slice(0, 300))}`);
    }

    if (capturedUsageInfo) {
        const costBreakdown = calculateGeminiCost(capturedUsageInfo.model, capturedUsageInfo.usage);
        if (costBreakdown) {
            await send({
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
    }

    return {
        text: cleanText,
        blocks: normalizeBlocksSpacing(blocks, params.provider),
        toolCalls: allToolCalls,
        loopCount,
        exitReason,
        blocksModifiedByTools,
        toolWarnings,
        nativeWebSearchCitations: [...nativeWebSearchCitations.values()],
    };
}

// ── Handler principal ─────────────────────────────────────────────────────────
