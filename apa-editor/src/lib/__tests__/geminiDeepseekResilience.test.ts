import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GeminiRestProvider } from '../llm/providers/gemini-rest';
import { DeepSeekProvider } from '../llm/providers/deepseek';
import { runAgentLoop } from '../chat-edit/agentLoop';

function sse(events: unknown[]) {
    const body = new ReadableStream({
        start(controller) {
            for (const event of events) controller.enqueue(new TextEncoder().encode(`data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`));
            controller.close();
        },
    });
    return { ok: true, status: 200, body, text: async () => '' };
}

function failure(status: number, message: string) {
    return { ok: false, status, body: null, text: async () => JSON.stringify({ error: { message } }) };
}

const geminiText = (text: string, extra: Record<string, unknown> = {}) => ({ candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], ...extra });

async function collect(gen: AsyncGenerator<string>) {
    const out: string[] = [];
    for await (const chunk of gen) out.push(chunk);
    return out;
}

/**
 * Backoff waits run on a fake clock that a real interval pushes 250 ms every 2 ms, so the
 * retries keep their order without the test waiting seconds in real time.
 */
let clockPump: ReturnType<typeof setInterval> | undefined;
function fastClock() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    clockPump = setInterval(() => vi.advanceTimersByTime(250), 2);
}
function realClock() {
    clearInterval(clockPump);
    vi.useRealTimers();
}

describe('Gemini API: reintentos y respaldo', () => {
    beforeEach(() => {
        fastClock();
        vi.stubGlobal('fetch', vi.fn());
    });
    afterEach(() => {
        realClock();
        vi.unstubAllGlobals();
    });

    it('reintenta un modelo saturado y pasa al siguiente modelo de respaldo', async () => {
        const models: string[] = [];
        (global.fetch as any).mockImplementation((url: string) => {
            const model = url.match(/models\/([^:]+):/)![1];
            models.push(model);
            return Promise.resolve(model === 'gemini-a'
                ? failure(503, 'This model is currently experiencing high demand.')
                : sse([geminiText('Hola')]));
        });

        const chunks = await collect(new GeminiRestProvider('AIza-test', ['gemini-a' as any, 'gemini-b' as any]).stream('sys', [{ role: 'user', content: 'x' }]));

        expect(models).toEqual(['gemini-a', 'gemini-a', 'gemini-a', 'gemini-b']);
        expect(chunks).toContain('Hola');
    });

    it('reintenta cuando la saturación llega como error dentro del stream', async () => {
        let call = 0;
        (global.fetch as any).mockImplementation(() => {
            call++;
            return Promise.resolve(call === 1
                ? sse([{ error: { code: 503, message: 'This model is currently experiencing high demand.' } }])
                : sse([geminiText('Hola')]));
        });

        const chunks = await collect(new GeminiRestProvider('AIza-test', ['gemini-a' as any]).stream('sys', [{ role: 'user', content: 'x' }]));

        expect(call).toBe(2);
        expect(chunks).toContain('Hola');
    });

    it('si la API Interactions está limitada al empezar, sigue con la API estándar y la lista de respaldo', async () => {
        const urls: string[] = [];
        (global.fetch as any).mockImplementation((url: string) => {
            urls.push(url);
            if (url.includes('/interactions')) return Promise.resolve(failure(429, 'quota'));
            return Promise.resolve(url.includes('gemini-3-a') ? failure(503, 'busy') : sse([geminiText('Hecho')]));
        });
        const { GeminiInteractionsProvider } = await import('../llm/providers/gemini-interactions');
        const provider = new GeminiInteractionsProvider('AIza-test', 'gemini-3-a', ['gemini-3-a', 'gemini-3-b']);

        const chunks = await collect(provider.stream('sys', [{ role: 'user', content: 'x' }]));

        expect(chunks).toContain('Hecho');
        expect(urls.filter(url => url.includes('/interactions'))).toHaveLength(3);
        expect(urls.at(-1)).toContain('gemini-3-b');
    });

    it('no reintenta un error que no es transitorio', async () => {
        (global.fetch as any).mockResolvedValue(failure(400, 'API key not valid.'));

        await expect(collect(new GeminiRestProvider('AIza-test', ['gemini-a' as any, 'gemini-b' as any]).stream('sys', [{ role: 'user', content: 'x' }])))
            .rejects.toThrow('API key not valid.');
        expect((global.fetch as any).mock.calls).toHaveLength(1);
    });

    it('si todos los modelos siguen saturados, lo explica sin el error en bruto', async () => {
        (global.fetch as any).mockResolvedValue(failure(503, 'high demand'));

        await expect(collect(new GeminiRestProvider('AIza-test', ['gemini-a' as any]).stream('sys', [{ role: 'user', content: 'x' }])))
            .rejects.toThrow(/Gemini está saturado o limitado/);
    });

    it('una llamada mal formada termina el paso sin abortar la tarea, y el agente lo reintenta', async () => {
        let call = 0;
        (global.fetch as any).mockImplementation(() => {
            call++;
            return Promise.resolve(call === 1
                ? sse([{ candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] }])
                : sse([geminiText('Listo.')]));
        });

        const result = await runAgentLoop({
            systemPrompt: 'sys',
            messages: [{ role: 'user', content: 'edita' }],
            tools: [{ name: 'edit_document', description: 'edit', parameters: { type: 'object', properties: {} } }],
            llmProvider: new GeminiRestProvider('AIza-test', ['gemini-a' as any]),
            llmOptions: {},
            send: vi.fn(),
            executeTool: vi.fn(async () => 'ok'),
        });

        expect(call).toBe(2);
        expect(result.text).toBe('Listo.');
    });
});

describe('DeepSeek: reintentos y errores claros', () => {
    beforeEach(() => {
        fastClock();
        vi.stubGlobal('fetch', vi.fn());
    });
    afterEach(() => {
        realClock();
        vi.unstubAllGlobals();
    });

    const deepseekText = (text: string) => [
        { choices: [{ delta: { content: text }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } },
        '[DONE]',
    ];

    it('reintenta cuando la API está ocupada', async () => {
        (global.fetch as any)
            .mockResolvedValueOnce(failure(503, 'Server overloaded'))
            .mockResolvedValueOnce(sse(deepseekText('Hola')));

        const chunks = await collect(new DeepSeekProvider('sk-test').stream('sys', [{ role: 'user', content: 'x' }], { thinkingBudget: 8192 }));

        expect((global.fetch as any).mock.calls).toHaveLength(2);
        expect(chunks).toContain('Hola');
    });

    it('explica la falta de saldo sin reintentar ni mostrar el JSON de la API', async () => {
        (global.fetch as any).mockResolvedValue(failure(402, 'Insufficient Balance'));

        const error: any = await collect(new DeepSeekProvider('sk-test').stream('sys', [{ role: 'user', content: 'x' }], { thinkingBudget: 8192 })).catch(e => e);

        expect((global.fetch as any).mock.calls).toHaveLength(1);
        expect(error.message).toBe('Tu cuenta de DeepSeek no tiene saldo suficiente. Recárgala en platform.deepseek.com.');
        expect(error.status).toBe(402);
    });
});

describe('Coste por paso', () => {
    it('suma el coste de cada paso con su caché, aunque cambie el modelo', async () => {
        const turns = [
            ['\x00TOOL_CALL\x00' + JSON.stringify({ name: 'read_blocks', args: {} }), '\x00USAGE\x00' + JSON.stringify({ model: 'gemini-3.8-flash', usage: { promptTokenCount: 1000, candidatesTokenCount: 10, cachedContentTokenCount: 800 } })],
            ['Listo.', '\x00USAGE\x00' + JSON.stringify({ model: 'gemini-3.7-flash', usage: { promptTokenCount: 2000, candidatesTokenCount: 20, cachedContentTokenCount: 1500 } })],
        ];
        let turn = 0;
        const send = vi.fn();
        await runAgentLoop({
            systemPrompt: 'sys',
            messages: [{ role: 'user', content: 'x' }],
            tools: [{ name: 'read_blocks', description: 'read', parameters: { type: 'object', properties: {} } }],
            llmProvider: { async *stream() { for (const chunk of turns[turn++]) yield chunk; }, complete: vi.fn() } as any,
            llmOptions: {},
            send,
            executeTool: vi.fn(async () => 'ok'),
        });

        const cost = send.mock.calls.map(([payload]) => payload).find(payload => payload.cost_info)?.cost_info;
        expect(cost).toMatchObject({ model: 'gemini-3.7-flash', inputTokens: 3000, outputTokens: 30, cacheHitTokens: 2300, billableInputTokens: 700 });
        expect(cost.totalCost).toBeGreaterThan(0);
    });
});
