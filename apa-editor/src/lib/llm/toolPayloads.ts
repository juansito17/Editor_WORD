import type { LLMMessage, LLMStreamOptions } from './types';
import { messageImages } from '@/lib/media/messageImages';
import { ToolDraftTracker } from './toolDrafts';

type NativePart = {
    functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
    functionResponse?: { id?: string; name: string; response?: { result?: unknown } };
    reasoningContent?: string;
};

export type FunctionDefinition = { name: string; description?: string; parameters: Record<string, unknown> };

/** Accepts both the editor's Gemini declarations and OpenAI function wrappers. */
export function normalizeFunctionTools(tools?: unknown[]): FunctionDefinition[] {
    return (tools ?? []).flatMap(raw => {
        if (!raw || typeof raw !== 'object') return [];
        const wrapper = raw as Record<string, unknown>;
        const fn = (wrapper.function ?? wrapper) as Record<string, unknown>;
        if (typeof fn.name !== 'string' || !fn.name.trim()) return [];
        return [{
            name: fn.name,
            ...(typeof fn.description === 'string' ? { description: fn.description } : {}),
            parameters: (fn.parameters ?? fn.parametersJsonSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
        }];
    });
}

export type CompatibleMessage = {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string | null | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
    tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
    tool_call_id?: string;
    name?: string;
    reasoning_content?: string;
};

export function buildCompatibleMessages(system: string, messages: LLMMessage[], images?: LLMStreamOptions['images']): CompatibleMessage[] {
    const result: CompatibleMessage[] = system.trim() ? [{ role: 'system', content: system.trim() }] : [];
    const pending: Array<{ id: string; name: string }> = [];
    const lastUser = messages.findLastIndex(message => message.role === 'user'
        && !(message.parts as NativePart[] | undefined)?.some(part => part.functionResponse));
    messages.forEach((message, index) => {
        const parts = (message.parts ?? []) as NativePart[];
        const calls = parts.flatMap((part, partIndex) => part.functionCall ? [{
            id: part.functionCall.id ?? `call_${index}_${partIndex}`,
            type: 'function' as const,
            function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}) },
        }] : []);
        const reasoning = parts.find(part => typeof part.reasoningContent === 'string')?.reasoningContent;
        if (calls.length) {
            result.push({ role: 'assistant', content: message.content || null, tool_calls: calls, ...(reasoning !== undefined ? { reasoning_content: reasoning } : {}) });
            pending.push(...calls.map(call => ({ id: call.id, name: call.function.name })));
        }
        const responses = parts.filter(part => part.functionResponse);
        for (const part of responses) {
            const response = part.functionResponse!;
            const position = pending.findIndex(call => response.id ? call.id === response.id : call.name === response.name);
            const call = position >= 0 ? pending.splice(position, 1)[0] : undefined;
            const value = response.response?.result ?? '';
            result.push({ role: 'tool', tool_call_id: response.id ?? call?.id ?? `call_${index}`, name: response.name, content: typeof value === 'string' ? value : JSON.stringify(value) });
        }
        if (calls.length || responses.length) return;
        const turnImages = [...messageImages(message), ...(index === lastUser ? images ?? [] : [])];
        if (!message.content.trim() && !turnImages.length && !message.attachments?.length) return;
        const content = turnImages.length
            ? [{ type: 'text' as const, text: message.content }, ...turnImages.map(image => ({ type: 'image_url' as const, image_url: { url: `data:${image.mimeType};base64,${image.data}` } }))]
            : message.content;
        result.push({ role: message.role, content, ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}), ...(reasoning !== undefined && message.role === 'assistant' ? { reasoning_content: reasoning } : {}) });
    });
    return result;
}

export class FunctionCallAccumulator {
    private readonly calls = new Map<number, { id?: string; name: string; args: string }>();
    /** Present when the caller wants calls reported while they are written. */
    private readonly drafts?: ToolDraftTracker;

    constructor(emitDrafts = false) {
        if (emitDrafts) this.drafts = new ToolDraftTracker();
    }

    add(deltas: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>): void {
        for (const delta of deltas) {
            const index = delta.index ?? 0;
            const call = this.calls.get(index) ?? { name: '', args: '' };
            if (delta.id) call.id = delta.id;
            if (delta.function?.name && !call.name) call.name = delta.function.name;
            if (delta.function?.arguments) call.args += delta.function.arguments;
            this.calls.set(index, call);
            this.drafts?.update(String(index), { id: call.id, name: call.name, args: delta.function?.arguments });
        }
    }

    /** Draft chunks for the calls still being written (none unless enabled). */
    *takeDrafts(): Generator<string> {
        if (this.drafts) yield* this.drafts.take();
    }

    *drain(): Generator<string> {
        for (const call of this.calls.values()) {
            if (!call.name) continue;
            // Keep arguments intact; the editor's parser repairs incomplete JSON.
            yield `\x00TOOL_CALL\x00${JSON.stringify({ name: call.name, args: call.args || '{}', ...(call.id ? { id: call.id } : {}) })}`;
        }
        this.calls.clear();
        this.drafts?.clear();
    }
}
