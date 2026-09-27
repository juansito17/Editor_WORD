import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../src/app/api/gemini-models/route';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('Gemini model discovery', () => {
    it('uses the current static catalog without a key', async () => {
        vi.stubEnv('GEMINI_API_KEY', '');
        const res = await POST(new Request('http://localhost/api/gemini-models', { method: 'POST', body: '{}' }));
        const payload = await res.json();
        expect(payload.models).toContain('gemini-3.8-flash');
        expect(payload.models).not.toContain('gemini-2.0-flash');
    });

    it('follows pagination, filters specialized models, and respects account availability', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(Response.json({ models: [
                { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
                { name: 'models/gemini-3.8-flash-tts', supportedGenerationMethods: ['generateContent'] },
                { name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent'] },
                { name: 'models/gemini-embedding-2', supportedGenerationMethods: ['embedContent'] },
            ], nextPageToken: 'second' }))
            .mockResolvedValueOnce(Response.json({ models: [
                { name: 'models/gemma-4-31b-it', supportedGenerationMethods: ['generateContent'] },
                { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
            ] }));
        vi.stubGlobal('fetch', fetchMock);
        const res = await POST(new Request('http://localhost/api/gemini-models', { method: 'POST', body: JSON.stringify({ apiKey: 'test-key' }) }));
        expect((await res.json()).models).toEqual(['gemini-3.8-flash', 'gemma-4-31b-it']);
        expect(fetchMock.mock.calls[1][0]).toContain('pageToken=second');
        expect(fetchMock.mock.calls[0][0]).not.toContain('test-key');
    });
});
