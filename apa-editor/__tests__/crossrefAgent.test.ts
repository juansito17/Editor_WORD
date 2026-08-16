import { afterEach, describe, expect, it, vi } from 'vitest';
import { enrichReference } from '../src/lib/crossrefAgent';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('enrichReference', () => {
    it('should enrich journal article metadata from CrossRef', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
            message: {
                items: [
                    {
                        type: 'journal-article',
                        DOI: '10.1000/example',
                        title: ['Article title'],
                        author: [{ family: 'Smith', given: 'John' }],
                        publisher: 'Ignored Publisher',
                        'container-title': ['Journal of Testing'],
                        volume: '8',
                        issue: '2',
                        page: '11-19',
                        'published-online': { 'date-parts': [[2022]] },
                    }
                ]
            }
        }), { status: 200 }));

        const enriched = await enrichReference({
            type: 'JournalArticle',
            author: 'Smith, J.',
            title: 'Article title',
        });

        expect(enriched.url).toBe('https://doi.org/10.1000/example');
        expect(enriched.doi).toBe('10.1000/example');
        expect(enriched.year).toBe('2022');
        expect(enriched.journal).toBe('Journal of Testing');
        expect(enriched.volume).toBe('8');
        expect(enriched.issue).toBe('2');
        expect(enriched.pages).toBe('11-19');
    });

    it('preserves an undecided model type and exposes the raw CrossRef type as evidence', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
            message: {
                items: [
                    {
                        type: 'report',
                        title: ['Emissions Gap Report 2023'],
                        author: [{ name: 'United Nations Environment Programme' }],
                        publisher: 'UNEP',
                        'published-print': { 'date-parts': [[2023]] },
                    }
                ]
            }
        }), { status: 200 }));

        const enriched = await enrichReference({
            author: 'United Nations Environment Programme.',
            title: 'Emissions Gap Report 2023',
        });

        expect(enriched.type).toBeUndefined();
        expect(enriched.crossrefType).toBe('report');
        expect(enriched.publisher).toBe('UNEP');
        expect(enriched.year).toBe('2023');
    });

    it('should return original reference when fetch fails', async () => {
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network failure'));

        const original = {
            type: 'Book',
            author: 'Smith, J.',
            title: 'Book title',
            year: '2020',
        };

        const enriched = await enrichReference(original);

        expect(enriched).toEqual(original);
    });

    it('should return original reference when title is missing', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');

        const enriched = await enrichReference({ author: 'Smith, J.' });

        expect(enriched).toEqual({ author: 'Smith, J.' });
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('keeps a model-selected report type while allowing a CrossRef lookup', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
            message: { items: [] },
        }), { status: 200 }));

        const original = {
            type: 'Report',
            author: 'Cámara Colombiana de Comercio Electrónico.',
            title: 'Informe de la industria de comercio electrónico en Colombia',
            year: '2025',
            publisher: 'CCCE',
        };

        const enriched = await enrichReference(original);

        expect(enriched).toEqual(original);
        expect(fetchSpy).toHaveBeenCalledOnce();
    });

    it('should reject weak CrossRef matches that conflict with the original reference', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
            message: {
                items: [
                    {
                        type: 'journal-article',
                        DOI: '10.2307/9999999',
                        publisher: 'JSTOR',
                        title: ['Informe anual del comportamiento del eCommerce en Colombia'],
                        author: [{ family: 'Pérez', given: 'Juan' }],
                        'published-print': { 'date-parts': [[1979]] },
                        'container-title': ['Revista Histórica'],
                    }
                ]
            }
        }), { status: 200 }));

        const original = {
            type: 'Book',
            author: 'Cámara Colombiana de Comercio Electrónico.',
            title: 'Informe de la industria de comercio electrónico en Colombia',
            year: '2025',
            publisher: 'CCCE',
        };

        const enriched = await enrichReference(original);

        expect(enriched).toEqual(original);
    });

    it('should build CrossRef author query when reference author metadata is an array of strings', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
            message: { items: [] }
        }), { status: 200 }));

        await enrichReference({
            type: 'Book',
            author: ['Cámara Colombiana de Comercio Electrónico.', 'Otro Autor, A.'],
            title: 'Informe anual del comportamiento del eCommerce en Colombia',
        });

        expect(fetchSpy).toHaveBeenCalledOnce();
        expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('query.author=C%C3%A1mara%20Colombiana%20de%20Comercio%20Electr%C3%B3nico.');
    });

    it('should build CrossRef author query when reference author metadata is an object', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
            message: { items: [] }
        }), { status: 200 }));

        await enrichReference({
            type: 'Book',
            author: { name: 'Ministerio de Tecnologías de la Información y las Comunicaciones' },
            title: 'Boletín trimestral de las TIC',
        });

        expect(fetchSpy).toHaveBeenCalledOnce();
        expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('query.author=Ministerio%20de%20Tecnolog%C3%ADas%20de%20la%20Informaci%C3%B3n%20y%20las%20Comunicaciones');
    });
});
