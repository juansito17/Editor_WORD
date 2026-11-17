import { serverApiKey } from '@/lib/billing/meter';
import type { LLMMessage, LLMProvider, LLMStreamOptions } from '../types';
import { collectStream } from '../types';
import { FunctionCallAccumulator, normalizeFunctionTools } from '../toolPayloads';
import { readSseData } from '../streaming';
import { createHash } from 'node:crypto';
import { getModelCapabilities } from '../capabilities';

export const OPENAI_API_MODELS = ['gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna'] as const;
export const ANTHROPIC_API_MODELS = ['claude-sonnet-5-5', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-haiku-4-5'] as const;

export { buildResponsesInput as buildOpenAIInput } from '../responsesInput';
import { buildResponsesInput as buildOpenAIInput } from '../responsesInput';

export function buildAnthropicMessages(messages: LLMMessage[]): Array<{ role: string; content: unknown[] }> {
    const result: Array<{ role: string; content: unknown[] }> = [];
    const pending: Array<{ id: string; name: string }> = [];
    for (const [index, message] of messages.entries()) {
        const content: unknown[] = [];
        if (message.content) content.push({ type: 'text', text: message.content });
        for (const attachment of message.attachments ?? []) {
            if (attachment.kind === 'image' || attachment.kind === 'pdf') content.push({
                type: attachment.kind === 'pdf' ? 'document' : 'image',
                source: { type: 'base64', media_type: attachment.mimeType, data: attachment.data },
            });
        }
        for (const raw of message.parts ?? []) {
            const part = raw as { functionCall?: { id?: string; name: string; args: unknown }; functionResponse?: { id?: string; name: string; response: { result: unknown } } };
            if (part.functionCall) {
                const id = part.functionCall.id || `call_${index}_${pending.length}`;
                pending.push({ id, name: part.functionCall.name });
                content.push({ type: 'tool_use', id, name: part.functionCall.name, input: part.functionCall.args ?? {} });
            }
            if (part.functionResponse) {
                const response = part.functionResponse;
                const match = pending.findIndex(call => response.id ? call.id === response.id : call.name === response.name);
                const call = match >= 0 ? pending.splice(match, 1)[0] : undefined;
                const id = response.id || call?.id;
                if (!id) throw new Error('Anthropic: resultado de herramienta sin una llamada correspondiente.');
                content.push({ type: 'tool_result', tool_use_id: id, content: typeof response.response.result === 'string' ? response.response.result : JSON.stringify(response.response.result) });
            }
        }
        if (message.role === 'tool') content.splice(0, content.length, { type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content });
        if (!content.length) continue;
        const role = message.role === 'assistant' ? 'assistant' : 'user';
        if (result.at(-1)?.role === role) result.at(-1)!.content.push(...content);
        else result.push({ role, content });
    }
    return result;
}

export class OfficialApiProvider implements LLMProvider {
    private readonly reasoningByCall = new Map<string, unknown[]>();
    private readonly anthropicTurns = new Map<string, { prefix: string; content: any[] }>();
    constructor(private readonly provider: 'openai-api' | 'anthropic-api', private readonly apiKey?: string, private readonly model?: string, private readonly nativeSearch = false) {}
    async *stream(system: string, messages: LLMMessage[], options?: LLMStreamOptions): AsyncGenerator<string> {
        const anthropic = this.provider === 'anthropic-api';
        const key = this.apiKey?.trim() || serverApiKey(anthropic ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY');
        if (!key) throw new Error(`${anthropic ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'} no configurada.`);
        const model = this.model || (anthropic ? ANTHROPIC_API_MODELS[0] : OPENAI_API_MODELS[0]);
        const tools = normalizeFunctionTools(options?.tools).filter(tool => !this.nativeSearch || tool.name !== 'web_search');
        const max = Math.max(1, Math.min(options?.maxOutputTokens ?? 16384, getModelCapabilities(this.provider, model).maxOutputTokens ?? 64000));
        const anthropicTools = [...tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })), ...(this.nativeSearch ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }] : [])];
        const anthropicMessages = anthropic ? buildAnthropicMessages(messages) : [];
        const prefixHash = (history: unknown[]) => createHash('sha256').update(JSON.stringify([model, system, anthropicTools, history])).digest('hex');
        // Sonnet 5.5 binds signed thinking to the exact preceding conversation.
        // Replay the complete turn only when its prefix and tool schema still match.
        for (let index = 0; anthropic && index < anthropicMessages.length; index++) {
            const turn = anthropicMessages[index];
            const id = (turn.content as any[]).find(block => block.type === 'tool_use')?.id;
            const saved = id && this.anthropicTurns.get(id);
            if (saved && saved.prefix === prefixHash(anthropicMessages.slice(0, index))) turn.content = saved.content;
        }
        const adaptive = anthropic && /^claude-(?:sonnet-5|opus-5|fable-|mythos-)/.test(model);
        const effort = options?.thinkingBudget === undefined ? undefined : options.thinkingBudget <= 4096 ? 'low' : options.thinkingBudget <= 8192 ? 'medium' : 'high';
        const input: any[] = buildOpenAIInput(system, messages);
        const replayed = new Set<unknown>();
        for (let index = 0; index < input.length; index++) {
            if (input[index].type !== 'function_call') continue;
            const reasoning = (this.reasoningByCall.get(input[index].call_id) ?? []).filter(item => !replayed.has(item));
            reasoning.forEach(item => replayed.add(item));
            input.splice(index, 0, ...reasoning); index += reasoning.length;
        }
        const request = anthropic ? {
            model, system, messages: anthropicMessages, max_tokens: max, stream: true,
            ...(adaptive ? { thinking: { type: 'adaptive', display: options?.includeThoughts === false ? 'omitted' : 'summarized' }, ...(effort ? { output_config: { effort } } : {}) } : {}),
            ...(anthropicTools.length ? { tools: anthropicTools } : {}),
        } : {
            model, input, max_output_tokens: max, stream: true, store: false, include: ['reasoning.encrypted_content'],
            ...(/^gpt-6/.test(model) && effort ? { reasoning: { effort, summary: options?.includeThoughts === false ? undefined : 'auto' } } : {}),
            ...(tools.length || this.nativeSearch ? { tools: [...tools.map(tool => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters, strict: false })), ...(this.nativeSearch ? [{ type: 'web_search' }] : [])] } : {}),
        };
        const response = await fetch(anthropic ? 'https://api.anthropic.com/v1/messages' : 'https://api.openai.com/v1/responses', {
            method: 'POST', headers: anthropic ? { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify(request), signal: options?.signal ?? AbortSignal.timeout(300000),
        });
        if (!response.ok || !response.body) throw new Error(`${this.provider}: HTTP ${response.status}${response.status === 429 ? ' (cuota o límite)' : ''}.`);
        const calls = new FunctionCallAccumulator(options?.emitToolDrafts);
        const callIndexes = new Map<string, number>();
        const callNames = new Map<number, string>();
        const anthropicBlocks = new Map<number, any>();
        let completed = false;
        for await (const data of readSseData(response.body)) {
            if (data === '[DONE]') break;
            const event = JSON.parse(data);
            if (event.type === 'error' || event.type === 'response.failed' || event.type === 'response.incomplete') throw new Error(`${this.provider}: ${event.error?.message || event.response?.error?.message || event.response?.incomplete_details?.reason || 'Respuesta incompleta'}`);
            if (event.type === 'response.output_text.delta') yield event.delta;
            if (event.type === 'response.refusal.delta') throw new Error('OpenAI: solicitud rechazada por el proveedor.');
            if (event.type === 'response.reasoning_summary_text.delta' && options?.includeThoughts !== false) yield `\x00THOUGHT\x00${event.delta}`;
            if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
                const index = event.output_index;
                callIndexes.set(event.item.id, index);
                calls.add([{ index, id: event.item.call_id, function: { name: event.item.name, arguments: event.item.arguments || '' } }]);
            }
            if (event.type === 'response.function_call_arguments.delta') calls.add([{ index: event.output_index ?? callIndexes.get(event.item_id), function: { arguments: event.delta } }]);
            if (event.type === 'response.output_item.done' && event.item?.type === 'web_search_call') {
                const action = event.item.action ?? {};
                const query = action.query || (Array.isArray(action.queries) ? action.queries.join(' | ') : '');
                if (action.type === 'open_page' && action.url) await options?.onEvent?.({ type: 'web_search_action', provider: this.provider, action: { type: 'open_page', url: action.url } });
                else if (query) await options?.onEvent?.({ type: 'web_search_action', provider: this.provider, action: { type: 'search', query } });
            }
            if (event.type === 'response.output_text.annotation.added' && event.annotation?.type === 'url_citation') await options?.onEvent?.({ type: 'sources', provider: this.provider, sources: [{ title: event.annotation.title || event.annotation.url, uri: event.annotation.url }] });
            if (event.type === 'response.completed') {
                completed = true;
                const output = event.response?.output ?? [];
                const reasoning = output.filter((item: any) => item.type === 'reasoning' && item.encrypted_content);
                if (this.reasoningByCall.size > 100) this.reasoningByCall.clear();
                for (const item of output) if (item.type === 'function_call') this.reasoningByCall.set(item.call_id, reasoning);
                if (event.response?.usage) yield `\x00USAGE\x00${JSON.stringify({ model, usage: event.response.usage })}`;
            }
            if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
                callNames.set(event.index, event.content_block.name);
                calls.add([{ index: event.index, id: event.content_block.id, function: { name: event.content_block.name } }]);
            }
            if (event.type === 'content_block_start') {
                const block = structuredClone(event.content_block);
                if (block.type === 'web_search_tool_result' && block.content?.type === 'web_search_tool_result_error') throw new Error(`Anthropic búsqueda: ${block.content.error_code}`);
                anthropicBlocks.set(event.index, block);
            }
            if (event.type === 'content_block_delta') {
                const block = anthropicBlocks.get(event.index);
                if (block && event.delta.type === 'text_delta') block.text = (block.text || '') + event.delta.text;
                if (block && event.delta.type === 'thinking_delta') block.thinking = (block.thinking || '') + event.delta.thinking;
                if (block && event.delta.type === 'signature_delta') block.signature = (block.signature || '') + event.delta.signature;
                if (block && event.delta.type === 'input_json_delta') block.partialJson = (block.partialJson || '') + event.delta.partial_json;
                if (event.delta.type === 'text_delta') yield event.delta.text;
                if (event.delta.type === 'thinking_delta' && options?.includeThoughts !== false) yield `\x00THOUGHT\x00${event.delta.thinking}`;
                if (event.delta.type === 'input_json_delta' && callNames.has(event.index)) calls.add([{ index: event.index, function: { arguments: event.delta.partial_json } }]);
                if (event.delta.type === 'citations_delta' && event.delta.citation?.url) await options?.onEvent?.({ type: 'sources', provider: this.provider, sources: [{ title: event.delta.citation.title || event.delta.citation.url, uri: event.delta.citation.url }] });
            }
            if (event.type === 'content_block_stop') {
                const block = anthropicBlocks.get(event.index);
                if (block?.type === 'server_tool_use' && block.name === 'web_search') {
                    try {
                        const query = block.partialJson ? JSON.parse(block.partialJson).query : block.input?.query;
                        if (typeof query === 'string' && query.trim()) await options?.onEvent?.({ type: 'web_search_action', provider: this.provider, action: { type: 'search', query } });
                    } catch { /* incomplete input: nothing to record */ }
                }
            }
            if (event.type === 'message_delta') {
                if (['max_tokens', 'refusal', 'pause_turn'].includes(event.delta?.stop_reason)) throw new Error(`Anthropic: ${event.delta.stop_reason}. Conserva la solicitud y continúa manualmente.`);
                if (event.usage) yield `\x00USAGE\x00${JSON.stringify({ model, usage: event.usage })}`;
            }
            if (event.type === 'message_stop') completed = true;
            yield* calls.takeDrafts();
        }
        if (!completed) throw new Error(`${this.provider}: El stream terminó sin confirmar la finalización.`);
        if (anthropic && anthropicBlocks.size) {
            const content = [...anthropicBlocks.entries()].sort(([a], [b]) => a - b).map(([, block]) => {
                if (block.partialJson !== undefined) { block.input = JSON.parse(block.partialJson); delete block.partialJson; }
                return block;
            });
            if (this.anthropicTurns.size > 100) this.anthropicTurns.clear();
            for (const block of content) if (block.type === 'tool_use') this.anthropicTurns.set(block.id, { prefix: prefixHash(anthropicMessages), content });
        }
        yield* calls.drain();
        await options?.onEvent?.({ type: 'finish', reason: 'completed' });
    }
    async complete(system: string, messages: LLMMessage[], options?: LLMStreamOptions) { return collectStream(this.stream(system, messages, options)); }
}

export const openaiApiDefinition = {
    id: 'openai-api', label: 'OpenAI API',
    extractConfig: (body: Record<string, unknown>) => ({ openaiApiKey: body.openaiApiKey, apiModel: body.apiModel, nativeWebSearchEnabled: body.nativeWebSearchEnabled }),
    instantiate: (config: Record<string, unknown>) => new OfficialApiProvider('openai-api', config.openaiApiKey as string, config.apiModel as string, config.nativeWebSearchEnabled === true),
};
export const anthropicApiDefinition = {
    id: 'anthropic-api', label: 'Anthropic API',
    extractConfig: (body: Record<string, unknown>) => ({ anthropicApiKey: body.anthropicApiKey, apiModel: body.apiModel, nativeWebSearchEnabled: body.nativeWebSearchEnabled }),
    instantiate: (config: Record<string, unknown>) => new OfficialApiProvider('anthropic-api', config.anthropicApiKey as string, config.apiModel as string, config.nativeWebSearchEnabled === true),
};
