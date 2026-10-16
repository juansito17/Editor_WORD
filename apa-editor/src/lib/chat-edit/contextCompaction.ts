import type { LLMMessage } from '@/lib/llm';
import { TOOL_RESULT_MARKER } from '@/lib/chat-edit/textModeToolCalls';
import { RESEARCH_MEMO_HEADER } from '@/lib/chat-edit/researchLedger';

/** Context windows are not known for most models; this keeps a conservative 128k-token window. */
const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
/** Code and Spanish average about 3 characters per token; the estimate errs on the large side. */
const CHARS_PER_TOKEN = 3;
/** Compaction starts at this share of the window and goes down to the lower share, so it runs rarely. */
const COMPACT_AT = 0.6;
const COMPACT_TO = 0.4;
/** The latest messages stay whole: the model is working with them. */
const KEEP_RECENT_MESSAGES = 6;
/** Results shorter than this are left alone: cutting them saves little. */
const MIN_COMPACTABLE_RESULT = 1_500;
const KEPT_HEAD = 500;

export function contextCharBudget(contextWindowTokens?: number): number {
    return Math.floor((contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS) * CHARS_PER_TOKEN * COMPACT_AT);
}

function messageChars(message: LLMMessage): number {
    let total = typeof message.content === 'string' ? message.content.length : 0;
    for (const part of message.parts ?? []) {
        const result = (part as any)?.functionResponse?.response?.result;
        if (typeof result === 'string') total += result.length;
        else if ((part as any)?.reasoningContent) total += String((part as any).reasoningContent).length;
    }
    return total;
}

function compactedResult(toolName: string, result: string): string {
    return `${result.slice(0, KEPT_HEAD)}\n[Resultado antiguo de ${toolName} recortado para ahorrar contexto (${result.length} caracteres). Si vuelves a necesitar su contenido, repite la llamada.]`;
}

/** Skill instructions keep guiding the whole task; they are never cut. */
function isProtectedTool(name: unknown): boolean {
    return typeof name === 'string' && name.startsWith('skill_');
}

/** Shrinks one tool-result message, or an outdated memo; returns null when nothing in it can be cut. */
function compactToolResultMessage(message: LLMMessage, newerMemo: boolean): LLMMessage | null {
    if (message.role !== 'user') return null;
    if (typeof message.content === 'string' && message.content.startsWith(RESEARCH_MEMO_HEADER)) {
        return newerMemo && !message.parts ? { ...message, content: '[Sistema] (Memoria de investigación anterior; la vigente es la más reciente.)' } : null;
    }
    const parts = message.parts;
    if (parts?.some(part => (part as any)?.functionResponse)) {
        let changed = false;
        const nextParts = parts.map(part => {
            const response = (part as any)?.functionResponse;
            const result = response?.response?.result;
            if (!response || isProtectedTool(response.name) || typeof result !== 'string' || result.length < MIN_COMPACTABLE_RESULT) return part;
            changed = true;
            return { ...(part as object), functionResponse: { ...response, response: { ...response.response, result: compactedResult(response.name, result) } } };
        });
        return changed ? { ...message, parts: nextParts } : null;
    }
    // Text mode: the results travel inside the content between markers.
    const content = typeof message.content === 'string' ? message.content : '';
    if (!content.includes(TOOL_RESULT_MARKER) || /name: skill_/.test(content) || content.length < MIN_COMPACTABLE_RESULT) return null;
    return { ...message, content: compactedResult('herramientas', content) };
}

/**
 * Keeps a long task inside the model's window: when the conversation grows past the
 * budget, the oldest tool results are cut to their head until it fits again.
 * Returns how many characters were removed.
 */
export function compactAgentMessages(messages: LLMMessage[], budgetChars: number): number {
    const total = messages.reduce((sum, message) => sum + messageChars(message), 0);
    if (total <= budgetChars) return 0;
    const target = Math.floor(budgetChars * (COMPACT_TO / COMPACT_AT));
    let current = total;
    const lastCompactable = messages.length - KEEP_RECENT_MESSAGES;
    const isMemo = (message: LLMMessage) => typeof message.content === 'string' && message.content.startsWith(RESEARCH_MEMO_HEADER);
    let lastMemo = -1;
    messages.forEach((message, index) => { if (isMemo(message)) lastMemo = index; });
    for (let index = 0; index < lastCompactable && current > target; index++) {
        const compacted = compactToolResultMessage(messages[index], index < lastMemo);
        if (!compacted) continue;
        current -= messageChars(messages[index]) - messageChars(compacted);
        messages[index] = compacted;
    }
    return total - current;
}
