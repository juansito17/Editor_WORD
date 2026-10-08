import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/referenceTools', () => ({ fetchUrlText: vi.fn() }));
vi.mock('@/lib/networkSecurity', () => ({ fetchPublicResource: vi.fn() }));

const noopSend = async () => {};
const json = (value: unknown) => ({ status: 200, bytes: new TextEncoder().encode(JSON.stringify(value)), headers: new Headers(), url: '' });
const longText = 'Texto completo del artículo. '.repeat(40);

describe('web_fetch: sitios que bloquean', () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
    });

    it('extracts the DOI from publisher and doi.org URLs', async () => {
        const { doiFromUrl } = await import('@/lib/chat-edit/webFetchTool');
        expect(doiFromUrl('https://onlinelibrary.wiley.com/doi/full/10.1049/ipr2.12392')).toBe('10.1049/ipr2.12392');
        expect(doiFromUrl('https://doi.org/10.1109/CVPR.2018.00812')).toBe('10.1109/CVPR.2018.00812');
        expect(doiFromUrl('https://example.com/article.pdf')).toBeNull();
    });

    it('reads the open-access copy when the publisher answers 403', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        const network = await import('@/lib/networkSecurity');
        vi.mocked(referenceTools.fetchUrlText).mockImplementation(async (url: string) => {
            if (url.includes('publisher.example')) throw new Error('HTTP 403');
            return { title: 'copia', text: longText, resolvedUrl: url, pdfPageCount: 3 };
        });
        vi.mocked(network.fetchPublicResource).mockImplementation(async (url: string) => url.includes('openalex')
            ? json({ best_oa_location: { is_oa: true, pdf_url: 'https://repo.example/paper.pdf' } })
            : json({}));
        const { runWebFetchTool } = await import('@/lib/chat-edit/webFetchTool');
        const result = await runWebFetchTool({ args: { url: 'https://publisher.example/doi/10.1234/abc.5678' } }, noopSend);
        expect(result).toContain('copia de acceso abierto https://repo.example/paper.pdf');
        expect(result).toContain('Texto completo del artículo');
    });

    it('tells the model not to retry when no open copy exists', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        const network = await import('@/lib/networkSecurity');
        vi.mocked(referenceTools.fetchUrlText).mockRejectedValue(new Error('HTTP 403'));
        vi.mocked(network.fetchPublicResource).mockResolvedValue(json({}));
        const { runWebFetchTool } = await import('@/lib/chat-edit/webFetchTool');
        const result = await runWebFetchTool({ args: { url: 'https://publisher.example/doi/10.1234/abc.5678' } }, noopSend);
        expect(result).toMatch(/^Error: no se pudo leer .*HTTP 403: bloquea lectores automáticos/);
        expect(result).toContain('No reintentes esta URL');
    });
});
