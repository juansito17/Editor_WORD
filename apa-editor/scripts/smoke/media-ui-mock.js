/* Run in the isolated agent-browser session with `eval --base64`.
 * AI routes are intercepted in the browser; no paid provider calls are made.
 * Upload/download/Word export continue using the real local API.
 */
(async () => {
    const original = window.fetch.bind(window);
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
    const form = new FormData();
    form.append('file', new File([Uint8Array.from(atob(png), char => char.charCodeAt(0))], 'simulated-generation.png', { type: 'image/png' }));
    const response = await original('/api/media', { method: 'POST', body: form });
    if (!response.ok) throw new Error('Local upload failed');
    const { attachment } = await response.json();
    const jobs = new Map();
    window.__mediaSmoke = { calls: [], attachment };
    window.fetch = async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url, location.origin);
        const method = init?.method || 'GET';
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
        if (url.origin !== location.origin) throw new Error('External requests disabled during smoke test');
        if (url.pathname.startsWith('/api/sessions') && method !== 'GET') return Response.json({ success: true });
        if (url.pathname === '/api/media-jobs') {
            window.__mediaSmoke.calls.push({ route: 'job', method, body });
            if (method === 'POST') {
                const job = { id: body.id, provider: body.provider, model: body.model, operation: body.operation, status: 'completed', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), inputIds: body.inputIds || [], output: attachment };
                jobs.set(job.id, job); return Response.json({ job }, { status: 202 });
            }
            return Response.json({ job: jobs.get(url.searchParams.get('id')) });
        }
        if (url.pathname === '/api/chat-edit') {
            window.__mediaSmoke.calls.push({ route: 'chat', method, body });
            const events = [];
            if (/genera|dibuja/i.test(body.message || '') && ['openai-api', 'gemini-api', 'zai'].includes(body.provider)) {
                const job = { id: crypto.randomUUID(), provider: body.provider, accessProvider: body.provider, model: body.provider === 'openai-api' ? 'gpt-image-2.5-flare' : body.provider === 'gemini-api' ? 'gemini-3.1-flash-image' : 'glm-image', operation: 'generate-image', status: 'completed', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), inputIds: [], output: attachment };
                jobs.set(job.id, job);
                events.push({ llm_event: { type: 'media-job', job } });
            }
            events.push({ llm_event: { type: 'sources', provider: body.provider, sources: [{ title: 'Fuente simulada', uri: 'https://example.com/source', kind: 'web' }] } }, { explanation: 'Solicitud procesada (respuesta simulada). Puedes continuar la conversación.' });
            return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });
        }
        if (['/api/enhance-prompt', '/api/format-apa', '/api/provider-models'].includes(url.pathname)) throw new Error('AI operation disabled during smoke test');
        return original(input, init);
    };
    return { ready: true, attachment: attachment.id };
})();
