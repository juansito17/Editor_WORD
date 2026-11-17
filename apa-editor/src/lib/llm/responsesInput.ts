import type { LLMMessage } from './types';

/** Responses input retains native calls, IDs and each original turn's files. */
export function buildResponsesInput(system: string, messages: LLMMessage[]): unknown[] {
    const items: unknown[] = system ? [{ role: 'developer', content: system }] : [];
    const pending: Array<{ id: string; name: string }> = [];
    messages.forEach((message, index) => {
        const parts = (message.parts ?? []) as Array<{ responsesItem?: unknown; functionCall?: { id?: string; name: string; args?: unknown }; functionResponse?: { id?: string; name: string; response?: { result?: unknown } } }>;
        // The note an assistant wrote before its calls goes between its reasoning and the calls.
        let noteText = message.role === 'assistant' && parts.some(part => part.functionCall) ? message.content : '';
        for (const part of parts) {
            // An opaque Responses item (encrypted reasoning) goes back exactly as received.
            if (part.responsesItem) items.push(part.responsesItem);
            if (part.functionCall && noteText) {
                items.push({ role: 'assistant', content: [{ type: 'output_text', text: noteText }] });
                noteText = '';
            }
            if (part.functionCall) {
                const call = part.functionCall;
                const id = call.id || `call_${index}_${pending.length}`;
                items.push({ type: 'function_call', call_id: id, name: call.name, arguments: JSON.stringify(call.args ?? {}) });
                pending.push({ id, name: call.name });
            }
            if (part.functionResponse) {
                const response = part.functionResponse;
                const match = pending.findIndex(call => response.id ? call.id === response.id : call.name === response.name);
                const call = match >= 0 ? pending.splice(match, 1)[0] : undefined;
                const value = response.response?.result ?? '';
                items.push({ type: 'function_call_output', call_id: response.id || call?.id, output: typeof value === 'string' ? value : JSON.stringify(value) });
            }
        }
        if (message.role === 'tool') { items.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content }); return; }
        if (parts.some(part => part.functionCall || part.functionResponse)) return;
        // Images/documents supplied as archived context must be user input blocks.
        const role = message.attachments?.length ? 'user' : message.role;
        const content: unknown[] = [];
        if (message.content) content.push({ type: role === 'assistant' ? 'output_text' : 'input_text', text: message.content });
        for (const file of message.attachments ?? []) {
            if (file.kind === 'image') content.push({ type: 'input_image', image_url: `data:${file.mimeType};base64,${file.data}` });
            if (file.kind === 'pdf') content.push({ type: 'input_file', filename: file.name, file_data: `data:${file.mimeType};base64,${file.data}` });
        }
        if (content.length) items.push({ role, content });
    });
    return items;
}
