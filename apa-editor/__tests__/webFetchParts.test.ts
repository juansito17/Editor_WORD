import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/referenceTools', () => ({ fetchUrlText: vi.fn() }));

const noopSend = async () => {};

function pdfText(pages: number, wordsPerPage: number) {
    return Array.from({ length: pages }, (_, i) => `[Página ${i + 1}]\n${Array.from({ length: wordsPerPage }, (_, w) => `p${i + 1}w${w}`).join(' ')}`).join('\n\n');
}

describe('web_fetch por partes', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
    });

    it('splitIntoParts covers the whole text without exceeding the part size', async () => {
        const { splitIntoParts } = await import('@/lib/chat-edit/webFetchTool');
        const text = pdfText(12, 400);
        const parts = splitIntoParts(text, 8000);
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.every(part => part.length <= 8000)).toBe(true);
        expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' '));
    });

    it('reads a PDF part by part, with page spans, downloading it once', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: '1810.00001', text: pdfText(12, 400), resolvedUrl: 'https://arxiv.org/pdf/1810.00001', pdfPageCount: 12,
        });
        const { runWebFetchTool } = await import('@/lib/chat-edit/webFetchTool');
        const url = 'https://arxiv.org/pdf/1810.00001';

        const first = await runWebFetchTool({ args: { url } }, noopSend);
        expect(vi.mocked(referenceTools.fetchUrlText)).toHaveBeenCalledWith(url, { full: true });
        expect(first).toMatch(/parte 1 de \d+, páginas 1–\d+/);
        expect(first).toContain('Documento PDF de 12 páginas');
        expect(first).toContain('part=2');

        const second = await runWebFetchTool({ args: { url, part: 2 } }, noopSend);
        expect(second).toMatch(/parte 2 de \d+, página/);
        expect(second).not.toContain('Documento PDF de 12 páginas');
        expect(vi.mocked(referenceTools.fetchUrlText)).toHaveBeenCalledTimes(1);

        const beyond = await runWebFetchTool({ args: { url, part: 99 } }, noopSend);
        expect(beyond).toContain('pediste la parte 99');
    });

    it('returns a short page whole, without a continuation hint', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({ title: 'Corto', text: 'Texto breve.', resolvedUrl: 'https://example.com/a' });
        const { runWebFetchTool } = await import('@/lib/chat-edit/webFetchTool');
        const result = await runWebFetchTool({ args: { url: 'https://example.com/a' } }, noopSend);
        expect(result).toContain('parte 1 de 1');
        expect(result).toContain('Texto breve.');
        expect(result).not.toContain('Quedan');
    });
});
