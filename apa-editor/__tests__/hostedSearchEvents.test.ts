import { afterEach, describe, expect, it, vi } from 'vitest';
import { OfficialApiProvider } from '../src/lib/llm/providers/official-api';
import type { LLMEvent } from '../src/lib/media/types';

function sse(events: unknown[]) {
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
}

async function collectSearchEvents(provider: OfficialApiProvider) {
    const events: LLMEvent[] = [];
    await provider.complete('sys', [{ role: 'user', content: 'busca' }], { onEvent: event => { events.push(event); } });
    return events.filter(event => event.type === 'web_search_action');
}

describe('hosted web search actions', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('OpenAI API reports the queries and pages of its web_search calls', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse([
            { type: 'response.output_item.done', item: { type: 'web_search_call', action: { type: 'search', query: 'LSC-54 dataset' } } },
            { type: 'response.output_item.done', item: { type: 'web_search_call', action: { type: 'open_page', url: 'https://arxiv.org/abs/1' } } },
            { type: 'response.completed', response: { output: [] } },
        ])));
        const events = await collectSearchEvents(new OfficialApiProvider('openai-api', 'key', undefined, true));
        expect(events.map(event => event.type === 'web_search_action' && event.action)).toEqual([
            { type: 'search', query: 'LSC-54 dataset' },
            { type: 'open_page', url: 'https://arxiv.org/abs/1' },
        ]);
    });

    it('Anthropic API reports the query of its server web_search', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sse([
            { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srv', name: 'web_search', input: {} } },
            { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"LSC-54' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: ' dataset"}' } },
            { type: 'content_block_stop', index: 0 },
            { type: 'message_stop' },
        ])));
        const events = await collectSearchEvents(new OfficialApiProvider('anthropic-api', 'key', 'claude-sonnet-5-5', true));
        expect(events.map(event => event.type === 'web_search_action' && event.action)).toEqual([{ type: 'search', query: 'LSC-54 dataset' }]);
    });
});
