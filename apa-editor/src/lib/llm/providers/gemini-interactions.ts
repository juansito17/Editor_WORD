import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';
import { normalizeFunctionTools, FunctionCallAccumulator } from '../toolPayloads';
import { readSseData } from '../streaming';

function inputSteps(messages: LLMMessage[], continuation: boolean): unknown[] {
    return messages.flatMap(message => {
        const steps: unknown[] = [];
        const content: unknown[] = [];
        if (message.content) content.push({ type: 'text', text: message.content });
        for (const file of message.attachments ?? []) content.push({ type: file.kind === 'pdf' ? 'document' : file.kind, data: file.data, mime_type: file.mimeType });
        if (content.length) steps.push({ type: message.role === 'assistant' ? 'model_output' : 'user_input', content });
        for (const raw of message.parts ?? []) {
            const part = raw as any;
            if (part.functionCall && !continuation) steps.push({ type: 'function_call', id: part.functionCall.id, name: part.functionCall.name, arguments: part.functionCall.args ?? {} });
            if (part.functionResponse) steps.push({ type: 'function_result', call_id: part.functionResponse.id, name: part.functionResponse.name, result: [{ type: 'text', text: JSON.stringify(part.functionResponse.response?.result ?? '') }] });
        }
        return steps;
    });
}
/** Explicit native search access; keeps server state only during this tool loop. */
export class GeminiInteractionsProvider implements LLMProvider {
    private previousId?: string;
    private consumedMessages = 0;
    constructor(private readonly apiKey: string | undefined, private readonly model: string) {}
    async *stream(system: string, messages: LLMMessage[], options?: LLMStreamOptions): AsyncGenerator<string> {
        const key = this.apiKey?.trim() || process.env.GEMINI_API_KEY;
        if (!key) throw new Error('GEMINI_API_KEY no configurada para chat.');
        if (!/^gemini-3\./.test(this.model) && !/^gemini-3-/.test(this.model)) throw new Error('La combinación de búsqueda nativa y herramientas del editor requiere Gemini 3. Cambia el modelo manualmente.');
        const continuation = !!this.previousId && messages.length >= this.consumedMessages;
        const request = {
            model: this.model, system_instruction: system, stream: true, store: true,
            input: inputSteps(continuation ? messages.slice(this.consumedMessages) : messages, continuation),
            ...(continuation ? { previous_interaction_id: this.previousId } : {}),
            tools: [{ type: 'google_search' }, ...normalizeFunctionTools(options?.tools).filter(tool => tool.name !== 'web_search').map(tool => ({ type: 'function', ...tool }))],
            generation_config: { max_output_tokens: Math.min(options?.maxOutputTokens ?? 16384, 65536) },
        };
        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions?alt=sse', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(request), signal: options?.signal ?? AbortSignal.timeout(300000) });
        if (!response.ok || !response.body) throw new Error(`Gemini Interactions: HTTP ${response.status}.`);
        let completed = false;
        let id: string | undefined;
        const calls = new FunctionCallAccumulator();
        for await (const data of readSseData(response.body)) {
            const event = JSON.parse(data);
            const type = event.event_type;
            if (type === 'error' || type === 'interaction.failed' || event.error) throw new Error(`Gemini Interactions: ${event.error?.message || 'Respuesta rechazada'}`);
            if (event.interaction?.id) id = event.interaction.id;
            if (type === 'step.start' && event.step?.type === 'function_call') calls.add([{ index: event.index, id: event.step.id, function: { name: event.step.name, arguments: event.step.arguments && Object.keys(event.step.arguments).length ? JSON.stringify(event.step.arguments) : '' } }]);
            if (type === 'step.delta') {
                if (event.delta.type === 'text') yield event.delta.text;
                if (event.delta.type === 'thought_summary' && options?.includeThoughts !== false) yield `\x00THOUGHT\x00${event.delta.text || ''}`;
                if (event.delta.type === 'arguments') calls.add([{ index: event.index, function: { arguments: event.delta.partial_arguments } }]);
                const sources = (event.delta.annotations ?? []).filter((item: any) => item.type === 'url_citation' && /^https?:\/\//.test(item.url)).map((item: any) => ({ title: item.title || item.url, uri: item.url }));
                if (sources.length) await options?.onEvent?.({ type: 'sources', provider: 'gemini-api', sources });
            }
            if (type === 'interaction.completed' || type === 'interaction.complete') {
                if (event.interaction?.status !== 'completed' && event.interaction?.status !== 'requires_action') throw new Error(`Gemini Interactions: ${event.interaction?.status || 'Respuesta incompleta'}.`);
                completed = true;
                if (event.interaction?.usage) yield `\x00USAGE\x00${JSON.stringify({ model: this.model, usage: event.interaction.usage })}`;
            }
        }
        if (!completed || !id) throw new Error('Gemini Interactions: stream incompleto.');
        this.previousId = id; this.consumedMessages = messages.length;
        yield* calls.drain();
    }
    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions) { return collectStream(this.stream(system, messages, options)); }
}
