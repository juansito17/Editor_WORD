import { warn, info } from '@/lib/logger';
import { jsonrepair } from 'jsonrepair';
import { calculateGeminiCost, type GeminiUsageMetadata } from '@/lib/geminiCostCalculator';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '@/lib/llm';
import { CODEX_REASONING_ITEM_CHUNK_PREFIX, type CodexNativeWebSearchCitation, type CodexNativeWebSearchEvent } from '@/lib/llm/providers/codex/agent-transport';
import type { CitationStyle } from '@/lib/citationStyle';
import type { ToolCall, ToolDeclaration } from '@/lib/chat-edit/plannerToolDeclarations';
import { buildTextToolDescriptions, stripAllToolMarkers, TOOL_CALL_END, TOOL_CALL_MARKER, TOOL_RESULT_END, TOOL_RESULT_MARKER } from '@/lib/chat-edit/textModeToolCalls';
import { guardToolResult } from '@/lib/chat-edit/toolResultGuards';
import { formatToolDraftDetail, formatWebSearchAction, resultLooksLikeToolError, toolStepInfo } from '@/lib/chat-edit/toolStepPresentation';
import { parseToolDraftChunk, TOOL_DRAFT_CHUNK_PREFIX, type ToolDraft } from '@/lib/llm/toolDrafts';
import { promotePlainTextToolCalls } from '@/lib/chat-edit/plainTextToolCallCompat';
import { createResearchLedger } from '@/lib/chat-edit/researchLedger';
import { compactAgentMessages, contextCharBudget } from '@/lib/chat-edit/contextCompaction';

/**
 * Agentic loop: the model alternates between calling tools and answering.
 *
 * Each turn streams the model. If it requests tools they run (in parallel),
 * their results go back into the conversation and the model continues. A turn
 * without tool calls is the final answer, written in Markdown for the user.
 * The loop does not count "rounds" for the UI; the only limit is a safety cap
 * on the number of turns. Between turns it may add a research memo (see
 * researchLedger) so the model does not repeat searches it already made.
 */

/** Safety cap on model turns. On reaching it the model answers without tools. */
export const AGENT_MAX_TURNS = 60;
const MAX_EMPTY_ANSWER_RETRIES = 2;
const MAX_TRUNCATED_CALL_RETRIES = 2;
/** Leading text that is never shown live: a legacy JSON contract or a textual tool call. */
const NON_STREAMABLE_PREFIX = /^(?:---\s*JSON|```|\{|<[|｜]|\[TOOL)/i;
const STREAM_HEAD_CHARS = 12;

/** `interrupted`: the provider failed after tools had already changed the document. */
export type AgentExitReason = 'completed' | 'turn_limit' | 'interrupted';

export interface AgentLoopParams {
    provider?: string;
    systemPrompt: string;
    messages: LLMMessage[];
    tools: ToolDeclaration[];
    llmProvider: LLMProvider;
    llmOptions: LLMStreamOptions;
    send: (data: object) => Promise<void>;
    executeTool: (call: ToolCall) => Promise<string>;
    /** Images tools produced during the last round (view_document_images); shown to the model next turn. */
    takeToolImages?: () => Array<{ data: string; mimeType: string }>;
    /** 'native' = API function calling. 'text' = <|tool_call|> markers inside the text. */
    mode?: 'native' | 'text';
    citationStyle?: CitationStyle;
    maxTurns?: number;
    /** The model's context window when known; long tasks cut old tool results to stay inside it. */
    contextWindowTokens?: number;
}

export interface AgentLoopResult {
    /** Final answer of the model, already free of tool markers. */
    text: string;
    toolCalls: ToolCall[];
    turns: number;
    exitReason: AgentExitReason;
    /** Last edit warnings that no later successful edit resolved. */
    unresolvedEditWarnings: string[];
    nativeWebSearchCitations: CodexNativeWebSearchCitation[];
    /** Provider error that ended an `interrupted` run. */
    interruption?: string;
}

export const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(['edit_document', 'correct_in_text_citations', 'correct_references', 'fix_merged_words', 'enforce_parenthetical_citations', 'insert_srs_template', 'add_srs_requirement', 'set_page_orientation']);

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
        for (const candidate of [rawArgs, () => jsonrepair(rawArgs)]) {
            try {
                const parsed = JSON.parse(typeof candidate === 'function' ? candidate() : candidate);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    args = parsed as Record<string, unknown>;
                    break;
                }
            } catch { /* try the next candidate */ }
        }
    }

    return {
        name, args,
        ...(typeof record.id === 'string' ? { id: record.id } : {}),
        ...(typeof record.thoughtSignature === 'string' ? { thoughtSignature: record.thoughtSignature } : {}),
    };
}

export function parseNativeToolCallChunk(chunk: string): ToolCall | null {
    if (!chunk.startsWith('\x00TOOL_CALL\x00')) return null;
    try {
        return normalizeNativeToolCallPayload(JSON.parse(chunk.slice('\x00TOOL_CALL\x00'.length)));
    } catch {
        return null;
    }
}

/**
 * Reads only the summary line the edit handler writes first: the rest of the
 * result quotes document text, which may contain any word in any language.
 */
export function editResultIsPartial(name: string, result: string): boolean {
    if (name !== 'edit_document') return false;
    const summary = result.trimStart().split('\n', 1)[0];
    return /^EDICI[ÓO]N PARCIAL\b/i.test(summary) || (/^Operaciones aplicadas/i.test(summary) && summary.includes('Advertencias:'));
}

function formatDuration(ms: number): string {
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`;
}

/**
 * Streams the visible text of one turn. The first characters are held back
 * until it is clear the turn is prose: a legacy JSON answer or a textual tool
 * call is never shown live (the final response is sent cleaned afterwards).
 */
export function createTurnTextStreamer(send: (data: object) => Promise<void>, enabled: boolean) {
    let head = '';
    let decided = !enabled;
    let streaming = false;
    let streamedAny = false;
    return {
        async push(chunk: string) {
            if (decided) {
                if (streaming) {
                    streamedAny = true;
                    await send({ delta: chunk });
                }
                return;
            }
            head += chunk;
            const trimmed = head.trimStart();
            if (trimmed.length < STREAM_HEAD_CHARS) return;
            decided = true;
            streaming = !NON_STREAMABLE_PREFIX.test(trimmed);
            if (streaming) {
                streamedAny = true;
                await send({ delta: head });
            }
        },
        async finish() {
            const trimmed = head.trimStart();
            if (!decided && trimmed && !NON_STREAMABLE_PREFIX.test(trimmed)) {
                streamedAny = true;
                await send({ delta: head });
            }
            decided = true;
        },
        /** Nothing more of this turn reaches the answer area. */
        stop() {
            decided = true;
            streaming = false;
        },
        get streamedAny() { return streamedAny; },
    };
}

/**
 * Prose a turn writes before its tool calls is a note for the timeline, not
 * the answer. It moves there as soon as the first call starts being written,
 * so the answer area never shows it as final while the call is still drafted;
 * the end of the turn updates the same entry with the complete text.
 */
export function createTurnNote(params: {
    send: (data: object) => Promise<void>;
    allocateStep: () => number;
    streamer: ReturnType<typeof createTurnTextStreamer>;
}) {
    let stepIndex: number | undefined;
    let sentDetail = '';
    let reset = false;
    let moved = false;
    return {
        get moved() { return moved; },
        async moveToTimeline(text: string) {
            moved = true;
            params.streamer.stop();
            const note = text.trim();
            if (note && note !== sentDetail) {
                stepIndex ??= params.allocateStep();
                sentDetail = note;
                await params.send({ reasoning_step: { phase: 'message', stepIndex, label: '', detail: note, status: 'completed', outcome: 'ok' } });
            }
            if (params.streamer.streamedAny && !reset) {
                reset = true;
                await params.send({ delta_reset: true });
            }
        },
    };
}

/** Why a tool failed, short enough for its timeline row: the first line of its error. */
export function toolErrorReason(result: string): string {
    const reason = result.trim().split('\n', 1)[0].replace(/^error(?: de seguridad)?\s*:?\s*/i, '').trim();
    if (!reason) return 'Error';
    return `Error: ${reason.length > 200 ? `${reason.slice(0, 199).trimEnd()}…` : reason}`;
}

/**
 * Runs one tool call and reports it as a timeline step (running, then
 * completed with its outcome). The result is size-guarded for the model.
 */
export function createToolRunner(params: {
    send: (data: object) => Promise<void>;
    executeTool: (call: ToolCall) => Promise<string>;
    allocateStep: () => number;
}) {
    /** `stepIndex`: the timeline entry already opened for this call while it was written. */
    return async (call: ToolCall, stepIndex: number = params.allocateStep()): Promise<{ call: ToolCall; result: string; failed: boolean }> => {
        const { label, detail } = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
        await params.send({ reasoning_step: { phase: 'execute', stepIndex, label, detail, toolName: call.name, status: 'running' } });
        const startedAt = Date.now();
        let result: string;
        try {
            result = await params.executeTool(call);
        } catch (err: any) {
            result = `Error: ${err?.message ?? String(err)}`;
        }
        result = guardToolResult(result, call.name);
        const failed = resultLooksLikeToolError(result);
        const elapsed = Date.now() - startedAt;
        info(`[agent] ${call.name} → ${failed ? 'ERROR' : 'OK'} en ${elapsed}ms (${result.length} chars)`);
        await params.send({
            reasoning_step: {
                phase: 'execute',
                stepIndex,
                label,
                detail: [detail, failed ? toolErrorReason(result) : '', formatDuration(elapsed)].filter(Boolean).join(' · '),
                toolName: call.name,
                status: 'completed',
                outcome: failed ? 'failed' : editResultIsPartial(call.name, result) ? 'partial' : 'ok',
            },
        });
        return { call, result, failed };
    };
}

/**
 * Timeline entries for tool calls the model is still writing. A draft becomes
 * a running step at once and its finished call claims that step, so the entry
 * goes from "writing" to "running" to done without a second row. Drafts no
 * call claimed by the end of the turn are closed as not executed.
 */
export function createDraftSteps(params: {
    send: (data: object) => Promise<void>;
    allocateStep: () => number;
}) {
    let drafts: Array<{ key: string; id?: string; name: string; stepIndex: number; claimed: boolean }> = [];
    const step = (entry: { name: string; stepIndex: number }, detail: string, done: boolean) => ({
        reasoning_step: {
            phase: 'execute',
            stepIndex: entry.stepIndex,
            label: toolStepInfo(entry.name).label,
            detail,
            toolName: entry.name,
            status: done ? 'completed' : 'running',
            ...(done ? { outcome: 'failed' } : {}),
        },
    });
    return {
        async update(draft: ToolDraft) {
            let entry = drafts.find(item => item.key === draft.key && !item.claimed);
            if (!entry) {
                entry = { key: draft.key, name: draft.name, stepIndex: params.allocateStep(), claimed: false };
                drafts.push(entry);
            }
            if (draft.id) entry.id = draft.id;
            await params.send(step(entry, formatToolDraftDetail(draft.name, draft), false));
        },
        /** The step opened for this call, matched by id, else by name when either side has no id. */
        claim(call: ToolCall): number | undefined {
            const open = drafts.filter(item => !item.claimed);
            const entry = (call.id ? open.find(item => item.id === call.id) : undefined)
                ?? open.find(item => item.name === call.name && (!item.id || !call.id));
            if (!entry) return undefined;
            entry.claimed = true;
            return entry.stepIndex;
        },
        async closeUnclaimed() {
            for (const entry of drafts.filter(item => !item.claimed)) {
                await params.send(step(entry, 'llamada incompleta · no se ejecutó', true));
            }
            drafts = [];
        },
    };
}

/** Edit warnings still pending after a tool ran: set by a partial or failed edit, cleared by a later successful one. */
export function nextEditWarnings(current: string[], executed: { call: ToolCall; result: string; failed: boolean }): string[] {
    const { call, result, failed } = executed;
    if (editResultIsPartial(call.name, result) || (failed && call.name === 'edit_document')) {
        return [`${call.name}: ${result.slice(0, 600)}`];
    }
    if (!failed && EDIT_TOOL_NAMES.has(call.name)) return [];
    return current;
}

export async function runAgentLoop(params: AgentLoopParams): Promise<AgentLoopResult> {
    const {
        systemPrompt,
        messages,
        tools,
        llmProvider,
        llmOptions,
        executeTool,
        mode = 'native',
    } = params;
    const maxTurns = Math.max(1, params.maxTurns ?? AGENT_MAX_TURNS);
    const contextBudget = contextCharBudget(params.contextWindowTokens);
    const isTextMode = mode === 'text';

    // Progress events are best-effort: a closed stream must not stop the work.
    const send = async (data: object) => {
        try { await params.send(data); } catch { /* ignore */ }
    };

    const effectiveSystem = isTextMode
        ? systemPrompt + buildTextToolDescriptions(tools, params.citationStyle)
        : systemPrompt;

    let nextStepIndex = 1;
    const allocateStep = () => nextStepIndex++;

    const allToolCalls: ToolCall[] = [];
    let unresolvedEditWarnings: string[] = [];
    const nativeWebSearchCitations = new Map<string, CodexNativeWebSearchCitation>();
    type NativeWebSearchStep = { stepIndex: number; done: boolean; detail: string; searchAction?: string };
    const nativeWebSearchSteps = new Map<string, NativeWebSearchStep>();
    const activeNativeWebSearches = new Set<string>();
    let anonymousSearchCounter = 0;
    // Cost is priced per turn (price tiers depend on each request's size) and
    // summed; kept in an object so the closure below can update it.
    const usageTotals = {
        seen: false,
        priced: true,
        model: '',
        inputTokens: 0,
        outputTokens: 0,
        cacheHitTokens: 0,
        billableInputTokens: 0,
        inputCost: 0,
        outputCost: 0,
        totalCost: 0,
    };

    const accumulateUsage = (model: string, raw: any) => {
        const promptTokenCount = Number(raw?.promptTokenCount ?? raw?.input_tokens ?? raw?.prompt_tokens ?? 0);
        const candidatesTokenCount = Number(raw?.candidatesTokenCount ?? raw?.output_tokens ?? raw?.completion_tokens ?? 0);
        const totalTokenCount = Number(raw?.totalTokenCount ?? raw?.total_tokens ?? promptTokenCount + candidatesTokenCount);
        const cacheHitTokens = Number(
            raw?.cacheHitTokens
            ?? raw?.cachedContentTokenCount
            ?? raw?.prompt_cache_hit_tokens
            ?? raw?.promptTokensDetails?.cachedTokens
            ?? raw?.input_tokens_details?.cached_tokens
            ?? 0,
        );
        const usage: GeminiUsageMetadata = { promptTokenCount, candidatesTokenCount, totalTokenCount, cacheHitTokens };
        const cost = calculateGeminiCost(model, usage);
        usageTotals.seen = true;
        usageTotals.model = model;
        usageTotals.inputTokens += promptTokenCount;
        usageTotals.outputTokens += candidatesTokenCount;
        usageTotals.cacheHitTokens += cacheHitTokens;
        usageTotals.billableInputTokens += Math.max(0, promptTokenCount - cacheHitTokens);
        if (!cost) {
            usageTotals.priced = false;
            return;
        }
        usageTotals.inputCost += cost.inputCost;
        usageTotals.outputCost += cost.outputCost;
        usageTotals.totalCost += cost.totalCost;
    };

    // One timeline entry per search; its lifecycle and action events update that entry.
    const nativeWebSearchStep = (key: string) => {
        let step = nativeWebSearchSteps.get(key);
        if (!step) {
            step = { stepIndex: allocateStep(), done: false, detail: '' };
            nativeWebSearchSteps.set(key, step);
        }
        return step;
    };
    const sendNativeWebSearchStep = (step: NativeWebSearchStep) => send({
        reasoning_step: {
            phase: 'execute',
            stepIndex: step.stepIndex,
            label: 'Búsqueda web',
            detail: step.detail,
            ...(step.searchAction ? { searchAction: step.searchAction } : {}),
            toolName: 'web_search',
            status: step.done ? 'completed' : 'running',
            outcome: 'ok',
        },
    });

    const onCodexWebSearchEvent = async (event: CodexNativeWebSearchEvent) => {
        await llmOptions.onCodexWebSearchEvent?.(event);
        if (event.kind === 'citation') {
            nativeWebSearchCitations.set(event.citation.url, event.citation);
            await send({ llm_event: { type: 'sources', provider: 'openai-codex', sources: [{ title: event.citation.title || event.citation.url, uri: event.citation.url }] } });
            return;
        }
        if (event.kind === 'action') {
            // The query is known only by item id; an anonymous action cannot be placed.
            const itemId = event.itemId?.trim();
            const detail = formatWebSearchAction(event.action);
            if (!itemId || !detail) return;
            const step = nativeWebSearchStep(itemId);
            if (step.detail === detail) return;
            researchLedger.recordNativeAction(event.action);
            step.detail = detail;
            step.searchAction = event.action.type;
            await sendNativeWebSearchStep(step);
            return;
        }
        const itemId = event.itemId?.trim();
        const key = itemId || `anonymous-${anonymousSearchCounter++}`;
        if (event.status === 'completed') activeNativeWebSearches.delete(itemId || 'anonymous');
        else activeNativeWebSearches.add(itemId || 'anonymous');
        const step = nativeWebSearchStep(key);
        step.done = event.status === 'completed';
        await sendNativeWebSearchStep(step);
        await send({
            status: activeNativeWebSearches.size > 0 ? 'searching' : 'thinking',
            webSearchSource: 'codex-native',
            webSearchItemId: itemId,
        });
    };

    const researchLedger = createResearchLedger();
    const runTool = createToolRunner({ send, executeTool, allocateStep });
    const draftSteps = createDraftSteps({ send, allocateStep });

    let turns = 0;
    let exitReason: AgentExitReason = 'completed';
    let finalText = '';
    let emptyAnswerRetries = 0;
    let truncatedCallRetries = 0;
    let turnLimitNoticeSent = false;

    while (true) {
        const toolsDisabled = turns >= maxTurns;
        if (toolsDisabled && !turnLimitNoticeSent) {
            turnLimitNoticeSent = true;
            exitReason = 'turn_limit';
            warn(`[agent] Límite de ${maxTurns} turnos alcanzado; se pide la respuesta final sin herramientas`);
            messages.push({
                role: 'user',
                content: '[Sistema] Se alcanzó el límite de pasos de esta tarea. Sin llamar herramientas, responde ahora al usuario: resume lo que hiciste y lo que quedó pendiente.',
            });
        }
        // Allow a couple of closing attempts past the cap, then stop for good.
        if (turns >= maxTurns + 2) break;
        turns++;
        const compactedChars = compactAgentMessages(messages, contextBudget);
        if (compactedChars) info(`[agent] turno ${turns}: ${compactedChars} caracteres de resultados antiguos recortados`);

        const streamOptions: LLMStreamOptions = {
            ...llmOptions,
            onCodexWebSearchEvent,
            // Hosted searches of other providers (OpenAI/Anthropic API, Gemini) feed the research memory.
            onEvent: async event => {
                if (event.type === 'web_search_action') researchLedger.recordNativeAction(event.action);
                await llmOptions.onEvent?.(event);
            },
            emitReasoningItems: !isTextMode,
            emitToolDrafts: !isTextMode && !toolsDisabled,
            ...(isTextMode || toolsDisabled ? {} : { tools: tools as unknown[], toolChoice: { mode: 'AUTO' } }),
        };

        const toolCalls: ToolCall[] = [];
        // Opaque reasoning items (Codex) replayed with this turn's tool calls.
        const reasoningItems: unknown[] = [];
        let text = '';
        let thought = '';
        let thinkingOpen = false;
        const streamer = createTurnTextStreamer(send, !isTextMode);
        const note = createTurnNote({ send, allocateStep, streamer });
        const startedAt = Date.now();

        for await (const chunk of llmProvider.stream(effectiveSystem, messages, streamOptions)) {
            if (!isTextMode && chunk.startsWith('\x00TOOL_CALL\x00')) {
                const call = parseNativeToolCallChunk(chunk);
                if (call) toolCalls.push(call);
                else warn(`[agent] tool call malformado: ${chunk.slice(0, 200)}`);
            } else if (chunk.startsWith(TOOL_DRAFT_CHUNK_PREFIX)) {
                const draft = parseToolDraftChunk(chunk);
                if (draft) {
                    if (!note.moved) await note.moveToTimeline(stripAllToolMarkers(text));
                    await draftSteps.update(draft);
                }
            } else if (chunk.startsWith('\x00THOUGHT\x00')) {
                const piece = chunk.slice('\x00THOUGHT\x00'.length);
                thought += piece;
                if (!thinkingOpen) {
                    thinkingOpen = true;
                    await send({ thinking_start: true });
                }
                await send({ thinking_delta: piece });
            } else if (chunk.startsWith('\x00USAGE\x00')) {
                try {
                    const payload = JSON.parse(chunk.slice('\x00USAGE\x00'.length));
                    accumulateUsage(String(payload.model ?? 'unknown'), payload.usage ?? payload);
                } catch { /* ignore malformed usage */ }
            } else if (chunk.startsWith(CODEX_REASONING_ITEM_CHUNK_PREFIX)) {
                try { reasoningItems.push(JSON.parse(chunk.slice(CODEX_REASONING_ITEM_CHUNK_PREFIX.length))); }
                catch { /* ignore malformed item */ }
            } else {
                text += chunk;
                await streamer.push(chunk);
            }
        }
        await streamer.finish();
        if (thinkingOpen && thought) await send({ thinking_end: thought });

        // Tool calls written as text (text mode, or a native model that fell back to markers).
        if (toolCalls.length === 0 && !toolsDisabled && text.trim()) {
            const promoted = promotePlainTextToolCalls(text, tools);
            if (promoted?.calls.length) {
                toolCalls.push(...promoted.calls);
                text = promoted.remaining;
            }
        }
        if (toolsDisabled && toolCalls.length > 0) {
            warn(`[agent] turno ${turns}: herramientas ignoradas tras el límite de turnos`);
            toolCalls.length = 0;
        }
        info(`[agent] turno ${turns}: ${toolCalls.length ? toolCalls.map(call => call.name).join(', ') : 'respuesta'} (${Date.now() - startedAt}ms, ${text.length} chars)`);
        const draftedSteps = toolCalls.map(call => draftSteps.claim(call));
        await draftSteps.closeUnclaimed();

        const visibleText = stripAllToolMarkers(text).trim();

        if (toolCalls.length === 0) {
            if (text.includes('[SYSTEM ERROR: The tool call') && truncatedCallRetries < MAX_TRUNCATED_CALL_RETRIES) {
                truncatedCallRetries++;
                messages.push({
                    role: 'user',
                    content: '[Sistema] Tu llamada a herramienta se cortó por el límite de salida. Repítela dividida en lotes más pequeños.',
                });
                continue;
            }
            if (toolsDisabled && /<[|｜][^>]*(tool_calls?|invoke)[^>]*>|DSML/i.test(text)) {
                messages.push({
                    role: 'user',
                    content: '[Sistema] Las herramientas ya no están disponibles. Responde al usuario en texto normal, sin etiquetas de herramientas.',
                });
                continue;
            }
            if (!visibleText) {
                if (emptyAnswerRetries < MAX_EMPTY_ANSWER_RETRIES && !toolsDisabled) {
                    emptyAnswerRetries++;
                    warn(`[agent] turno ${turns}: respuesta vacía (${emptyAnswerRetries}/${MAX_EMPTY_ANSWER_RETRIES})`);
                    messages.push({ role: 'user', content: '[Sistema] Tu respuesta llegó vacía o con una llamada a herramienta mal formada. Continúa la tarea (revisa que los argumentos sean JSON válido) o responde al usuario.' });
                    continue;
                }
                break;
            }
            finalText = visibleText;
            break;
        }

        // Prose written before the tool calls is an intermediate note: it is
        // kept in the timeline and removed from the answer area.
        await note.moveToTimeline(visibleText);

        allToolCalls.push(...toolCalls);
        emptyAnswerRetries = 0;
        const executed = await Promise.all(toolCalls.map((call, i) => runTool(call, draftedSteps[i])));

        for (const item of executed) unresolvedEditWarnings = nextEditWarnings(unresolvedEditWarnings, item);
        for (const { call, result, failed } of executed) researchLedger.recordToolCall(call.name, call.args ?? {}, result, failed);

        if (isTextMode) {
            messages.push({
                role: 'assistant',
                content: [visibleText, ...toolCalls.map(call => `${TOOL_CALL_MARKER}${JSON.stringify({ name: call.name, args: call.args })}${TOOL_CALL_END}`)]
                    .filter(Boolean)
                    .join('\n'),
            });
            messages.push({
                role: 'user',
                content: executed.map(({ call, result, failed }) => [
                    TOOL_RESULT_MARKER,
                    `name: ${call.name}`,
                    `status: ${failed ? 'error' : 'ok'}`,
                    '───',
                    result,
                    '───',
                    TOOL_RESULT_END,
                ].join('\n')).join('\n'),
            });
        } else {
            // Reasoning content goes back so thinking-mode providers (DeepSeek)
            // accept the next request. The note goes back too: a model that
            // does not see what it already announced announces it again.
            messages.push({
                role: 'assistant',
                content: visibleText,
                parts: [
                    ...(thought ? [{ reasoningContent: thought }] : []),
                    ...reasoningItems.map(item => ({ responsesItem: item })),
                    ...toolCalls.map(call => ({
                        functionCall: { name: call.name, args: call.args, ...(call.id ? { id: call.id } : {}) },
                        ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
                    })),
                ],
            });
            messages.push({
                role: 'user',
                content: executed.map(({ call, result }) => `${call.name}: ${result.slice(0, 120)}`).join('\n'),
                parts: executed.map(({ call, result }) => ({
                    functionResponse: { name: call.name, ...(call.id ? { id: call.id } : {}), response: { result } },
                })),
            });
        }
        // Function outputs carry only text, so requested images follow as a user turn.
        const toolImages = params.takeToolImages?.() ?? [];
        if (toolImages.length) {
            messages.push({
                role: 'user',
                content: '[Sistema] Imágenes del documento solicitadas con view_document_images, en el orden indicado por la herramienta.',
                attachments: toolImages.map((image, i) => ({ id: '', name: `imagen-documento-${i}`, kind: 'image' as const, mimeType: image.mimeType, data: image.data, size: 0 })),
            });
        }
        const researchMemo = researchLedger.takeMemo();
        if (researchMemo) messages.push({ role: 'user', content: researchMemo });
    }

    // Codex runs on the ChatGPT plan: tokens are reported with no per-token price.
    const subscription = params.provider === 'openai-codex';
    if (usageTotals.seen && (usageTotals.priced || subscription)) {
        const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
        await send({
            cost_info: {
                model: usageTotals.model,
                inputTokens: usageTotals.inputTokens,
                outputTokens: usageTotals.outputTokens,
                cacheHitTokens: usageTotals.cacheHitTokens,
                billableInputTokens: subscription ? 0 : usageTotals.billableInputTokens,
                ...(subscription
                    ? { totalCost: 0, billing: 'subscription' }
                    : { inputCost: round(usageTotals.inputCost), outputCost: round(usageTotals.outputCost), totalCost: round(usageTotals.totalCost) }),
                currency: 'USD',
            },
        });
    }

    return {
        text: finalText,
        toolCalls: allToolCalls,
        turns,
        exitReason,
        unresolvedEditWarnings,
        nativeWebSearchCitations: [...nativeWebSearchCitations.values()],
    };
}
