export type CodexAgentToolCall = {
    id: string;
    name: string;
    argumentsJson: string;
};

export type CodexNativeWebSearchCitation = {
    url: string;
    title?: string;
    startIndex?: number;
    endIndex?: number;
};

export type CodexNativeWebSearchEvent =
    | {
        kind: 'status';
        status: 'in_progress' | 'searching' | 'completed';
        itemId?: string;
    }
    | {
        kind: 'citation';
        citation: CodexNativeWebSearchCitation;
    };

export const CODEX_TOOL_CALL_CHUNK_PREFIX = '\x00TOOL_CALL\x00';
/** Control chunk carrying a finished reasoning item (encrypted) to replay on the next turn. */
export const CODEX_REASONING_ITEM_CHUNK_PREFIX = '\x00REASONING_ITEM\x00';

/**
 * With `store: false` the backend keeps no state between requests, so the
 * model's reasoning survives a tool call only if its encrypted reasoning item
 * is sent back with the next input, as the Codex CLI does.
 */
export function extractCodexReasoningItem(event: Record<string, any>): Record<string, unknown> | null {
    if (event?.type !== 'response.output_item.done') return null;
    const item = event.item;
    if (!item || item.type !== 'reasoning' || typeof item.encrypted_content !== 'string' || !item.encrypted_content) return null;
    return {
        type: 'reasoning',
        ...(typeof item.id === 'string' ? { id: item.id } : {}),
        summary: Array.isArray(item.summary) ? item.summary : [],
        encrypted_content: item.encrypted_content,
    };
}

type PendingToolCall = {
    id: string;
    name: string;
    argumentsJson: string;
};

export class CodexAgentToolAccumulator {
    private readonly pending = new Map<string, PendingToolCall>();

    ingest(event: Record<string, any>): CodexAgentToolCall | null {
        const type = typeof event.type === 'string' ? event.type : '';
        if (type === 'response.output_item.added' || type === 'response.output_item.done') {
            const item = event.item && typeof event.item === 'object' ? event.item : {};
            const itemType = typeof item.type === 'string' ? item.type : '';
            if (itemType !== 'function_call') return null;
            const id = typeof item.call_id === 'string'
                ? item.call_id
                : typeof item.id === 'string'
                    ? item.id
                    : `call_${this.pending.size + 1}`;
            const name = typeof item.name === 'string' ? item.name : 'unknown_tool';
            if (type === 'response.output_item.done') {
                const argumentsJson = typeof item.arguments === 'string' ? item.arguments : '';
                this.pending.delete(id);
                return { id, name, argumentsJson };
            }
            this.pending.set(id, { id, name, argumentsJson: '' });
            return null;
        }

        if (type === 'response.function_call_arguments.delta') {
            const id = typeof event.call_id === 'string'
                ? event.call_id
                : typeof event.item_id === 'string'
                    ? event.item_id
                    : undefined;
            if (!id) return null;
            const pending = this.pending.get(id);
            if (!pending) return null;
            if (typeof event.delta === 'string') {
                pending.argumentsJson += event.delta;
            }
            return null;
        }

        if (type === 'response.function_call_arguments.done') {
            const id = typeof event.call_id === 'string'
                ? event.call_id
                : typeof event.item_id === 'string'
                    ? event.item_id
                    : undefined;
            if (!id) return null;
            const pending = this.pending.get(id);
            if (!pending) return null;
            if (typeof event.arguments === 'string') {
                pending.argumentsJson = event.arguments;
            }
            this.pending.delete(id);
            return pending;
        }

        return null;
    }
}

export function encodeCodexToolCallChunk(call: CodexAgentToolCall): string {
    return `${CODEX_TOOL_CALL_CHUNK_PREFIX}${JSON.stringify(call)}`;
}

function normalizeCitation(value: unknown): CodexNativeWebSearchCitation | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const url = typeof record.url === 'string'
        ? record.url.trim()
        : typeof record.uri === 'string'
            ? record.uri.trim()
            : '';
    if (!/^https?:\/\//i.test(url)) return null;

    const title = typeof record.title === 'string' && record.title.trim()
        ? record.title.trim()
        : undefined;
    const startIndex = typeof record.start_index === 'number'
        ? record.start_index
        : typeof record.start === 'number'
            ? record.start
            : undefined;
    const endIndex = typeof record.end_index === 'number'
        ? record.end_index
        : typeof record.end === 'number'
            ? record.end
            : undefined;

    return { url, title, startIndex, endIndex };
}

function citationEventsFromContent(content: unknown): CodexNativeWebSearchEvent[] {
    if (!Array.isArray(content)) return [];
    const events: CodexNativeWebSearchEvent[] = [];
    for (const part of content) {
        if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
        const annotations = (part as Record<string, unknown>).annotations;
        if (!Array.isArray(annotations)) continue;
        for (const annotation of annotations) {
            const citation = normalizeCitation(annotation);
            if (citation) events.push({ kind: 'citation', citation });
        }
    }
    return events;
}

/**
 * Convierte eventos SSE de la herramienta hospedada web_search de Codex a un
 * formato estable para el resto del editor. Los resultados de la búsqueda
 * siguen siendo propiedad del modelo; aquí conservamos únicamente el estado
 * y las citas URL que el backend devuelve.
 */
export function parseCodexNativeWebSearchEvents(event: Record<string, any>): CodexNativeWebSearchEvent[] {
    const type = typeof event.type === 'string' ? event.type : '';
    const statusMatch = type.match(/^response\.web_search_call\.(in_progress|searching|completed)$/);
    const events: CodexNativeWebSearchEvent[] = [];
    if (statusMatch) {
        const itemId = typeof event.item_id === 'string'
            ? event.item_id
            : typeof event.item?.id === 'string'
                ? event.item.id
                : undefined;
        events.push({ kind: 'status', status: statusMatch[1] as 'in_progress' | 'searching' | 'completed', itemId });
    }

    if (type === 'response.output_text.annotation.added') {
        const citation = normalizeCitation(event.annotation);
        if (citation) events.push({ kind: 'citation', citation });
    }

    if (type === 'response.output_item.done') {
        events.push(...citationEventsFromContent(event.item?.content));
    }

    return events;
}
