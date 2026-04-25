export type CodexAgentToolCall = {
    id: string;
    name: string;
    argumentsJson: string;
};

export const CODEX_TOOL_CALL_CHUNK_PREFIX = '\x00TOOL_CALL\x00';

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
