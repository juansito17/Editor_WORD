import { afterEach, describe, expect, it, vi } from 'vitest';
import { embedWithCache } from '../src/lib/embeddingCache';

afterEach(() => vi.unstubAllGlobals());

describe('Gemini Embedding 2 migration', () => {
    it('uses task instructions and isolates query and document caches', async () => {
        const fetchMock = vi.fn().mockResolvedValue(Response.json({ embeddings: [{ values: [1, 0] }] }));
        // A fresh Response is required per request.
        fetchMock.mockImplementation(async () => Response.json({ embeddings: [{ values: [1, 0] }] }));
        vi.stubGlobal('fetch', fetchMock);
        const text = 'unique embedding migration fixture';
        await embedWithCache([text], 'test-key', 'RETRIEVAL_DOCUMENT');
        await embedWithCache([text], 'test-key', 'RETRIEVAL_QUERY');
        await embedWithCache([text], 'test-key', 'RETRIEVAL_QUERY');
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][0]).toContain('gemini-embedding-2:batchEmbedContents');
        const doc = JSON.parse(fetchMock.mock.calls[0][1].body).requests[0];
        const query = JSON.parse(fetchMock.mock.calls[1][1].body).requests[0];
        expect(doc).not.toHaveProperty('taskType');
        expect(doc.content.parts[0].text).toBe(`title: none | text: ${text}`);
        expect(query.content.parts[0].text).toBe(`task: search result | query: ${text}`);
    });
});
