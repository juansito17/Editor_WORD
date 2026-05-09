import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  isGeminiQuotaExceededError,
  resetGeminiSearchCooldownForTests,
  webSearch,
  publicReferenceSearch,
  searchCrossRefByBibliographicQuery,
} from '../src/lib/referenceTools';

// ── helpers ──────────────────────────────────────────────────────────────────

function makeGeminiResponse(text: string, chunks: { title: string; uri: string }[] = []) {
  return {
    candidates: [
      {
        content: { parts: [{ text }] },
        groundingMetadata: {
          groundingChunks: chunks.map(c => ({ web: c })),
        },
      },
    ],
  };
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe('webSearch()', () => {
  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', 'test-api-key');
    resetGeminiSearchCooldownForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('usa gemini-3-flash-preview como modelo por defecto cuando no se especifica preferredModel', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(makeGeminiResponse('Resultado de prueba')), { status: 200 })
    );

    await webSearch('normas APA 7 citas');

    const [url] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('models/gemini-3-flash-preview:generateContent');
  });

  it('usa el modelo preferido como primer intento en búsquedas web', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(makeGeminiResponse('Resultado con modelo preferido')), { status: 200 })
    );

    await webSearch('resultados electorales hoy', 'test-api-key', 'gemini-2.5-flash-lite');

    const [url] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('models/gemini-2.5-flash-lite:generateContent');
  });

  it('llama al endpoint correcto con googleSearch en tools', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(makeGeminiResponse('Resultado de prueba')), { status: 200 })
    );

    await webSearch('normas APA 7 citas');

    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];

    expect(url).toContain('generativelanguage.googleapis.com');
    // La API key va ahora como header x-goog-api-key, no en la URL
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-api-key');

    const body = JSON.parse(init.body as string);
    expect(body.tools).toEqual([{ google_search: {} }]);
    expect(body.contents[0].parts[0].text).toBe('normas APA 7 citas');
  });

  it('devuelve texto y fuentes correctamente', async () => {
    const chunks = [
      { title: 'APA Style', uri: 'https://apastyle.apa.org' },
      { title: 'Purdue OWL', uri: 'https://owl.purdue.edu/apa' },
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(makeGeminiResponse('Texto con resultados.', chunks)), { status: 200 })
    );

    const result = await webSearch('cómo citar en APA 7');

    expect(result.text).toBe('Texto con resultados.');
    expect(result.sources).toHaveLength(2);
    expect(result.sources[0]).toEqual({ title: 'APA Style', uri: 'https://apastyle.apa.org' });
    expect(result.sources[1].title).toBe('Purdue OWL');
  });

  it('lanza error si GEMINI_API_KEY no está configurada', async () => {
    vi.unstubAllEnvs();
    // Eliminar la variable del proceso también
    const original = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    await expect(webSearch('test')).rejects.toThrow('GEMINI_API_KEY no configurada');

    if (original) process.env.GEMINI_API_KEY = original;
  });

  it('lanza error si la consulta está vacía', async () => {
    await expect(webSearch('   ')).rejects.toThrow('consulta de búsqueda no puede estar vacía');
  });

  it('lanza error si la API devuelve un status de error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('{"error":{"message":"API key not valid."}}', { status: 400 })
    );

    await expect(webSearch('test')).rejects.toThrow('400');
  });

  it('maneja respuesta sin groundingChunks (sin fuentes)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Sin fuentes.' }] } }],
        }),
        { status: 200 }
      )
    );

    const result = await webSearch('pregunta sin grounding');

    expect(result.text).toBe('Sin fuentes.');
    expect(result.sources).toHaveLength(0);
  });

  it('detecta correctamente errores de cuota agotada', () => {
    const quotaError = Object.assign(new Error('You exceeded your current quota, please check your plan and billing details'), { status: 429 });
    const generic429 = Object.assign(new Error('too many requests'), { status: 429 });

    expect(isGeminiQuotaExceededError(quotaError)).toBe(true);
    expect(isGeminiQuotaExceededError(generic429)).toBe(false);
  });

  it('activa cooldown configurable por env cuando la cuota está agotada', async () => {
    vi.stubEnv('GEMINI_QUOTA_COOLDOWN_MS', '60000');
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          '{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details"}}',
          { status: 429 },
        ),
      );

    await expect(webSearch('consulta uno')).rejects.toThrow('sin cuota disponible');
    await expect(webSearch('consulta dos')).rejects.toThrow('cooldown activo');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('busca coincidencias bibliográficas en Crossref sin requerir GEMINI_API_KEY', async () => {
    vi.unstubAllEnvs();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: {
            items: [
              {
                title: ['E-commerce 2021: business, technology, society'],
                author: [
                  { family: 'Laudon', given: 'Kenneth C.' },
                  { family: 'Traver', given: 'Carol G.' },
                ],
                issued: { 'date-parts': [[2021]] },
                publisher: 'Pearson',
                DOI: '10.9999/example-doi',
                URL: 'https://doi.org/10.9999/example-doi',
                type: 'book',
              },
            ],
          },
        }),
        { status: 200 }
      )
    );

    const result = await searchCrossRefByBibliographicQuery('Laudon Traver 2021 E-commerce negocios tecnologia sociedad');

    expect(result).toEqual(expect.objectContaining({
      title: 'E-commerce 2021: business, technology, society',
      year: '2021',
      doi: '10.9999/example-doi',
      url: 'https://doi.org/10.9999/example-doi',
    }));
  });

  it('usa búsqueda bibliográfica pública para obtener fuentes verificadas sin Gemini', async () => {
    vi.unstubAllEnvs();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: {
            items: [
              {
                title: ['E-commerce 2021: business, technology, society'],
                author: [
                  { family: 'Laudon', given: 'Kenneth C.' },
                  { family: 'Traver', given: 'Carol G.' },
                ],
                issued: { 'date-parts': [[2021]] },
                publisher: 'Pearson',
                DOI: '10.9999/example-doi',
                URL: 'https://doi.org/10.9999/example-doi',
                type: 'book',
              },
            ],
          },
        }),
        { status: 200 }
      )
    );

    const result = await publicReferenceSearch('referencias reales sobre ecommerce');

    expect(result.text).toContain('E-commerce 2021: business, technology, society');
    expect(result.sources).toEqual([
      {
        title: 'E-commerce 2021: business, technology, society',
        uri: 'https://doi.org/10.9999/example-doi',
      },
    ]);
  });

  it('configura AbortSignal.timeout con 20 segundos en cada intento de fetch', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(makeGeminiResponse('ok')), { status: 200 })
    );

    await webSearch('test timeout config');

    expect(timeoutSpy).toHaveBeenCalledWith(40_000);
  });

  it('hace fallback al siguiente modelo cuando gemini-3-flash-preview lanza TimeoutError', async () => {
    const timeoutError = new DOMException('The operation timed out.', 'TimeoutError');

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(
        new Response(JSON.stringify(makeGeminiResponse('Resultado desde fallback')), { status: 200 })
      );

    const result = await webSearch('test timeout fallback');

    expect(result.text).toBe('Resultado desde fallback');
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const [firstUrl] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const [secondUrl] = fetchSpy.mock.calls[1] as [string, RequestInit];
    expect(firstUrl).toContain('models/gemini-3-flash-preview:generateContent');
    expect(secondUrl).toContain('models/gemini-2.5-flash:generateContent');
  });

  it('lanza el último error si todos los modelos fallan por timeout', async () => {
    const timeoutError = new DOMException('The operation timed out.', 'TimeoutError');

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(timeoutError);

    await expect(webSearch('todo falla')).rejects.toThrow();
  });

    it('buildWebSearchContext should force using real search findings directly', async () => {
      vi.resetModules();
      vi.doMock('@/lib/referenceTools', async () => await import('../src/lib/referenceTools'));

      const { buildWebSearchContext } = await import('../src/lib/searchService');
      const context = buildWebSearchContext({
        text: 'Resultado encontrado: la registraduría publicará boletines preliminares desde las 4:00 p. m.',
        sources: [{ title: 'Registraduría', uri: 'https://example.com/registraduria' }],
      }, 'google');

      expect(context).toContain('INSTRUCCIONES DE USO DE ESTE CONTEXTO');
      expect(context).toContain('NO digas que no tienes información actualizada');
      expect(context).toContain('No incluyas una lista de referencias o URLs salvo que el usuario la pida explícitamente');
      expect(context).toContain('REGLA APA 7');
      expect(context).toContain('URL_ENCONTRADA');
      expect(context).not.toContain('FUENTES REALES (URLs verificadas');
    });
});
