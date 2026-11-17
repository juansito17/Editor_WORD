/**
 * newTools.test.ts
 * Tests para las 3 herramientas nuevas implementadas en executeTool:
 *   - web_fetch (con protección SSRF)
 *   - ask_clarification
 *   - get_document_stats
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// ── Mocks necesarios para importar route.ts ───────────────────────────────────

vi.mock('@/lib/gemini-cli', () => ({
    GeminiCliClient: class {
        createMessage = vi.fn();
    },
}));

vi.mock('@/lib/referenceTools', () => ({
    webSearch: vi.fn(),
    publicReferenceSearch: vi.fn(),
    fetchUrlText: vi.fn(),
    verifyUrls: vi.fn(),
    resolveDoi: vi.fn(),
    buildApaFromCrossRef: vi.fn(),
    searchCrossRefByBibliographicQuery: vi.fn(),
    isGeminiQuotaExceededError: vi.fn().mockReturnValue(false),
    isGeminiSearchCooldownActive: vi.fn().mockReturnValue(false),
}));

vi.mock('@/lib/citationAiTools', () => ({
    runCitationAuditWithAi: vi.fn(),
    runCitationCorrectionWithAi: vi.fn(),
}));

vi.mock('@/lib/referenceAiTools', () => ({
    runReferenceCorrectionWithAi: vi.fn(),
}));

vi.mock('@/lib/githubCopilot', () => ({
    createCopilotChatCompletion: vi.fn(),
    extractCopilotToolCalls: vi.fn(),
    streamCopilotTextCompletion: vi.fn(),
}));

vi.mock('@/lib/claude-code', () => ({
    streamClaudeCode: vi.fn(),
    invokeClaudeCode: vi.fn(),
}));

vi.mock('@/lib/documentVersionStore', () => ({
    snapshotVersion: vi.fn().mockReturnValue(null),
    listVersions: vi.fn(),
    restoreVersion: vi.fn(),
}));

// ── Helper ────────────────────────────────────────────────────────────────────

const noopSend = async () => {};

// Tests import these after vi.resetModules(); loading them once here keeps the first cold
// transform (slow while the suite runs in parallel) out of the test timeout.
beforeAll(() => Promise.all([import('@/lib/chat-edit/toolExecutor'), import('@/lib/referenceTools'), import('@/lib/document-ops/applyOps'), import('@/lib/documentVersionStore'), import('../src/lib/searchService')]));

describe('applyOps - text patches', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it('aplica patch_text_all solo sobre bloques del tipo indicado', async () => {
        const { applyOps } = await import('@/lib/document-ops/applyOps');

        const result = applyOps([
            { type: 'Paragraph', text: 'No tocar Recuperado de aqui.' },
            { type: 'Reference', text: 'Autor. (2024). Titulo. Recuperado de https://example.com/a' },
            { type: 'Reference', text: 'Otro. (2023). Titulo. Recuperado de https://example.com/b' },
        ], [{
            op: 'patch_text_all',
            search: 'Recuperado de ',
            replace: '',
            type: 'Reference',
        }]);

        expect(result.warnings).toEqual([]);
        expect(result.blocks).toEqual([
            { type: 'Paragraph', text: 'No tocar Recuperado de aqui.' },
            { type: 'Reference', text: 'Autor. (2024). Titulo. https://example.com/a' },
            { type: 'Reference', text: 'Otro. (2023). Titulo. https://example.com/b' },
        ]);
    });
});

// ── Tests: web_fetch ──────────────────────────────────────────────────────────

describe('executeTool — web_fetch', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('rechaza protocolo no http/https', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'web_fetch', args: { url: 'ftp://example.com/file.txt' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('protocolo no permitido');
    });

    it('bloquea IPs de loopback (127.0.0.1)', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'web_fetch', args: { url: 'http://127.0.0.1/admin' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('bloqueado');
    });

    it('bloquea acceso a localhost', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'web_fetch', args: { url: 'http://localhost:3000/secret' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('bloqueado');
    });

    it('bloquea IPs de red privada (192.168.x.x)', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'web_fetch', args: { url: 'http://192.168.1.100/internal' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('bloqueado');
    });

    it('retorna error para URL malformada', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'web_fetch', args: { url: 'not-a-url-at-all' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('inválida');
    });

    it('retorna error cuando url está vacío', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'web_fetch', args: { url: '' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('requerido');
    });

    it('devuelve el contenido de una URL válida usando fetchUrlText', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValueOnce({
            title: 'Página de prueba',
            text: 'Este es el contenido recuperado de la página web.',
            resolvedUrl: 'https://example.com/articulo-final',
            metadata: {
                author: 'Autor de prueba',
                date: '2024-05-01',
                siteName: 'Sitio de prueba',
            },
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'web_fetch', args: { url: 'https://example.com/articulo' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('https://example.com/articulo');
        expect(result).toContain('URL resuelta: https://example.com/articulo-final');
        expect(result).toContain('Autor sugerido por metadatos: Autor de prueba');
        expect(result).toContain('Fecha sugerida por metadatos: 2024-05-01');
        expect(result).toContain('Nota APA 7');
        expect(result).toContain('Este es el contenido recuperado');
        expect(result).toContain('Página de prueba');
    });
});

describe('executeTool - link auditing', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('check_link_connectivity verifica solo las URLs explicitas', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.verifyUrls).mockResolvedValueOnce([
            { url: 'https://example.com/explicit', alive: true, status: 200 },
        ]);

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Autor. (2024). Titulo. https://example.com/document-url' },
        ];

        const result = await executeToolForTest(
            { name: 'check_link_connectivity', args: { urls: ['https://example.com/explicit'] } },
            blocks, undefined, undefined, noopSend,
        );

        expect(referenceTools.verifyUrls).toHaveBeenCalledWith(['https://example.com/explicit']);
        expect(result).toContain('https://example.com/explicit');
        expect(result).toContain('solo confirma conectividad');
        expect(result).toContain('No valida formato APA 7');
        expect(result).not.toContain('https://example.com/document-url');
    });

    it('audit_all_links extrae URLs de todas las referencias del documento', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.verifyUrls).mockResolvedValueOnce([
            { url: 'https://example.com/a', alive: true, status: 200 },
            { url: 'https://example.org/b', alive: false, status: 404 },
        ]);

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Paragraph', text: 'Texto con https://example.net/no-reference que no debe auditarse.' },
            { type: 'Reference', text: 'Autor, A. (2024). A. https://example.com/a' },
            { type: 'Reference', text: 'Autor, B. (2024). B. https://example.org/b.' },
        ];

        const result = await executeToolForTest(
            { name: 'audit_all_links', args: {} },
            blocks, undefined, undefined, noopSend,
        );

        expect(referenceTools.verifyUrls).toHaveBeenCalledWith(['https://example.com/a', 'https://example.org/b']);
        expect(result).toContain('https://example.com/a');
        expect(result).toContain('https://example.org/b');
        expect(result).not.toContain('https://example.net/no-reference');
    });

    it('audit_all_links normaliza DOIs sin URL a doi.org para verificar conectividad', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.verifyUrls).mockResolvedValueOnce([
            { url: 'https://doi.org/10.1234/example-doi', alive: true, status: 200 },
        ]);

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Autor, A. (2024). Articulo. Revista. DOI: 10.1234/example-doi.' },
        ];

        const result = await executeToolForTest(
            { name: 'audit_all_links', args: {} },
            blocks, undefined, undefined, noopSend,
        );

        expect(referenceTools.verifyUrls).toHaveBeenCalledWith(['https://doi.org/10.1234/example-doi']);
        expect(result).toContain('https://doi.org/10.1234/example-doi');
        expect(result).toContain('URL/DOI');
    });
});

describe('executeTool - reference content tools', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('fetch_batch_references respeta el alias start para paginar referencias', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Fuente consultada',
            text: 'Contenido sobre comercio electronico y datos verificables de la fuente.',
            resolvedUrl: 'https://example.com/ref-10',
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = Array.from({ length: 12 }, (_, index) => ({
            type: 'Reference',
            text: `Autor ${index}. (2024). Titulo ${index}. https://example.com/ref-${index}`,
        }));

        const result = await executeToolForTest(
            { name: 'fetch_batch_references', args: { query: 'comercio electronico', start: 10, limit: 2 } },
            blocks, undefined, undefined, noopSend,
        );

        expect(referenceTools.fetchUrlText).toHaveBeenCalledTimes(2);
        expect(referenceTools.fetchUrlText).toHaveBeenNthCalledWith(1, 'https://example.com/ref-10');
        expect(referenceTools.fetchUrlText).toHaveBeenNthCalledWith(2, 'https://example.com/ref-11');
        expect(result).toContain('procesadas referencias desde la 10 a la 11');
    });

    it('verify_reference_content_APA7 acepta paginacion cuando el planner envia start y limit', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Fuente puntual',
            text: 'La fuente contiene autor, ano, titulo y evidencia relevante para validar APA 7.',
            resolvedUrl: 'https://example.com/ref-0',
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Autor 0. (2024). Cero. https://example.com/ref-0' },
            { type: 'Reference', text: 'Autor 1. (2024). Uno. https://example.com/ref-1' },
            { type: 'Reference', text: 'Autor 2. (2024). Dos. https://example.com/ref-2' },
        ];

        const result = await executeToolForTest(
            { name: 'verify_reference_content_APA7', args: { query: 'autor ano titulo', start: 1, limit: 1 } },
            blocks, undefined, undefined, noopSend,
        );

        expect(referenceTools.fetchUrlText).toHaveBeenCalledTimes(1);
        expect(referenceTools.fetchUrlText).toHaveBeenCalledWith('https://example.com/ref-1');
        expect(result).not.toContain("Debes proporcionar 'blockIndices'");
        expect(result).toContain('https://example.com/ref-1');
    });

    it('verify_reference_content_APA7 procesa URLs explicitas aunque el documento no tenga referencias', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Fuente pegada por el usuario',
            text: 'Contenido real de la fuente con autor, fecha y tema verificable.',
            resolvedUrl: 'https://example.com/fuente',
            metadata: { siteName: 'Example' },
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            {
                name: 'verify_reference_content_APA7',
                args: { query: 'autor fecha titulo', urls: ['https://example.com/fuente'] },
            },
            [{ type: 'Paragraph', text: 'Documento sin bibliografia final.' }],
            undefined,
            undefined,
            noopSend,
        );

        expect(referenceTools.fetchUrlText).toHaveBeenCalledTimes(1);
        expect(referenceTools.fetchUrlText).toHaveBeenCalledWith('https://example.com/fuente');
        expect(result).toContain('Fuente pegada por el usuario');
        expect(result).toContain('verificación puntual');
        expect(result).toContain('No es una revisión completa de la bibliografía');
        expect(result).not.toContain('No se encontraron bloques de Referencia');
        expect(result).not.toContain('procesadas referencias desde la 0 a la 0');
    });

    it('verify_reference_content_APA7 no reporta bibliografia completa cuando solo valida URLs explicitas', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Fuente externa',
            text: 'Contenido externo suficiente para una verificacion puntual.',
            resolvedUrl: 'https://example.com/externa',
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Autor, A. (2024). A. https://example.com/a' },
            { type: 'Reference', text: 'Autor, B. (2024). B. https://example.com/b' },
        ];

        const result = await executeToolForTest(
            {
                name: 'verify_reference_content_APA7',
                args: { query: 'validar fuente externa', urls: ['https://example.com/externa'] },
            },
            blocks,
            undefined,
            undefined,
            noopSend,
        );

        expect(referenceTools.fetchUrlText).toHaveBeenCalledTimes(1);
        expect(result).toContain('verificación puntual');
        expect(result).toContain('No es una revisión completa de la bibliografía');
        expect(result).not.toContain('¡Has terminado de revisar todas las referencias!');
    });

    it('verify_reference_content_APA7 reporta explicitamente cuando el rango no tiene URLs ni DOIs', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Autor 0. (2024). Cero sin enlace.' },
        ];

        const result = await executeToolForTest(
            { name: 'verify_reference_content_APA7', args: { query: 'autor ano titulo', start: 0, limit: 1 } },
            blocks, undefined, undefined, noopSend,
        );

        expect(referenceTools.fetchUrlText).not.toHaveBeenCalled();
        expect(result).toContain('No se encontraron URLs o DOIs verificables');
        expect(result).toContain('No se validó contenido externo ni metadatos APA 7');
    });

    it('verify_reference_content_APA7 muestra redirect warning cuando el dominio cambia', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'GoDaddy Marketplace',
            text: 'Aprende que es un marketplace y como funciona. Sin contenido sobre El Colombiano.',
            resolvedUrl: 'https://www.godaddy.com/resources/latam/stories/marketplace-que-es-y-como-funciona',
            metadata: { siteName: 'GoDaddy' },
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'El Colombiano. (2024). Noticia sobre Puerto Antioquia. https://www.elcolombiano.com/negocios/puerto-antioquia' },
        ];

        const result = await executeToolForTest(
            { name: 'verify_reference_content_APA7', args: { query: 'Puerto Antioquia', start: 0, limit: 1 } },
            blocks, undefined, undefined, noopSend,
        );

        expect(referenceTools.fetchUrlText).toHaveBeenCalledTimes(1);
        expect(result).toContain('✅');
        expect(result).toContain('🔀 URL resuelta');
        expect(result).toContain('REDIRECT DETECTADO');
        expect(result).toContain('elcolombiano.com');
        expect(result).toContain('godaddy.com');
    });

    it('verify_reference_content_APA7 detecta mismatch cuando pagina y referencia no coinciden', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'GoDaddy Marketplace: Que es y como funciona',
            text: 'Contenido sobre ecommerce y plataformas de venta online. No hay informacion sobre Puerto Antioquia.',
            resolvedUrl: 'https://www.godaddy.com/resources/latam/stories/marketplace-que-es-y-como-funciona',
            metadata: { siteName: 'GoDaddy', title: 'GoDaddy Marketplace: Que es y como funciona' },
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            // Reference text describes a newspaper article but the URL goes to GoDaddy
            { type: 'Reference', text: 'El Colombiano. (2024). Puerto Antioquia abrira en 2025. https://www.godaddy.com/resources/latam/stories/marketplace-que-es-y-como-funciona' },
        ];

        const result = await executeToolForTest(
            { name: 'verify_reference_content_APA7', args: { query: 'Puerto Antioquia', blockIndices: [0] } },
            blocks, undefined, undefined, noopSend,
        );

        // The page is from GoDaddy but the reference claims "El Colombiano"
        // The mismatch should be detected since the GoDaddy site name/title doesn't
        // match the claimed newspaper source
        expect(result).toContain('REFERENCE-CONTENT MISMATCH');
        expect(result).toContain('GoDaddy');
    });

    it('fetch_batch_references incluye resolvedUrl y metadata en la salida', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Fuente verificada',
            text: 'Contenido relevante sobre el tema consultado con datos verificables.',
            resolvedUrl: 'https://example.com/ref-final',
            metadata: { siteName: 'Ejemplo.com' },
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = Array.from({ length: 5 }, (_, index) => ({
            type: 'Reference',
            text: `Autor ${index}. (2024). Titulo ${index}. https://example.com/ref-${index}`,
        }));

        const result = await executeToolForTest(
            { name: 'fetch_batch_references', args: { query: 'tema', start: 0, limit: 2 } },
            blocks, undefined, undefined, noopSend,
        );

        expect(result).toContain('✅');
        expect(result).toContain('🔀 URL resuelta');
        expect(result).toContain('https://example.com/ref-final');
        expect(result).toContain('Ejemplo.com');
    });

    it('fetch_batch_references no declara exito total cuando una URL falla', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText)
            .mockResolvedValueOnce({
                title: 'Fuente valida',
                text: 'Contenido relevante y verificable sobre el tema consultado.',
                resolvedUrl: 'https://example.com/ref-0',
            })
            .mockRejectedValueOnce(new Error('HTTP 404'));

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Autor 0. (2024). Titulo 0. https://example.com/ref-0' },
            { type: 'Reference', text: 'Autor 1. (2024). Titulo 1. https://example.com/ref-1' },
        ];

        const result = await executeToolForTest(
            { name: 'fetch_batch_references', args: { query: 'tema', start: 0, limit: 2 } },
            blocks, undefined, undefined, noopSend,
        );

        expect(result).toContain('Resultado de lectura: 1 leída, 1 fallida');
        expect(result).toContain('BARRIDO COMPLETADO CON LIMITACIONES');
        expect(result).toContain('No afirmes que todas las referencias son correctas en APA 7');
        expect(result).not.toContain('¡Has terminado de revisar todas las referencias!');
    });

    it('verify_reference_content_APA7 incluye autor y fecha sugeridos sin tratarlos como correccion automatica', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Fuente con metadatos',
            text: 'Contenido relevante con datos suficientes para contrastar la referencia.',
            resolvedUrl: 'https://example.com/ref-0',
            metadata: {
                author: 'Organización Ejemplo',
                date: '2025-03-04',
                siteName: 'Ejemplo',
            },
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Autor 0. (2024). Titulo 0. https://example.com/ref-0' },
        ];

        const result = await executeToolForTest(
            { name: 'verify_reference_content_APA7', args: { query: 'datos suficientes', start: 0, limit: 1 } },
            blocks, undefined, undefined, noopSend,
        );

        expect(result).toContain('Autor sugerido: Organización Ejemplo');
        expect(result).toContain('Fecha sugerida: 2025-03-04');
        expect(result).toContain('ALCANCE APA 7');
        expect(result).toContain('deben coincidir con la referencia');
    });
});

// ── Tests: ask_clarification ──────────────────────────────────────────────────

describe('executeTool — ask_clarification', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('incluye la pregunta en el resultado', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'ask_clarification', args: { question: '¿Quieres reemplazar todo el documento o solo esa sección?' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('¿Quieres reemplazar todo el documento o solo esa sección?');
        expect(result).toContain('ACLARACIÓN NECESARIA');
    });

    it('incluye las opciones cuando se proveen', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            {
                name: 'ask_clarification',
                args: {
                    question: '¿Cómo quieres las citas?',
                    options: ['Parentéticas (Autor, Año)', 'Narrativas (Autor (Año))'],
                },
            },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('Parentéticas');
        expect(result).toContain('Narrativas');
    });

    it('instruye al editor a no editar el documento antes de la respuesta', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'ask_clarification', args: { question: '¿Confirmas?' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('ops: []');
    });

    it('devuelve cadena vacía si la pregunta está vacía', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'ask_clarification', args: { question: '' } },
            [], undefined, undefined, noopSend,
        );

        expect(result).toBe('');
    });
});

// ── Tests: get_document_stats ─────────────────────────────────────────────────

describe('executeTool — get_document_stats', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('informa que el documento está vacío cuando no hay bloques', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const result = await executeToolForTest(
            { name: 'get_document_stats', args: {} },
            [], undefined, undefined, noopSend,
        );

        expect(result).toContain('vacío');
    });

    it('calcula el conteo de bloques correctamente', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const blocks = [
            { type: 'TitlePage', text: 'Mi documento' },
            { type: 'Paragraph', text: 'Primer párrafo con algo de contenido académico.' },
            { type: 'Paragraph', text: 'Segundo párrafo con más información relevante.' },
            { type: 'Reference', text: 'Autor, A. (2020). Título. Revista.' },
        ];

        const result = await executeToolForTest(
            { name: 'get_document_stats', args: {} },
            blocks, undefined, undefined, noopSend,
        );

        expect(result).toContain('Total de bloques: 4');
        expect(result).toContain('Referencias: 1');
        expect(result).toContain('Párrafos: 2');
    });

    it('incluye la distribución por tipo de bloque', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const blocks = [
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Heading2', text: 'Marco teórico' },
            { type: 'Paragraph', text: 'Contenido de ejemplo.' },
        ];

        const result = await executeToolForTest(
            { name: 'get_document_stats', args: {} },
            blocks, undefined, undefined, noopSend,
        );

        expect(result).toContain('Heading1');
        expect(result).toContain('Heading2');
        expect(result).toContain('Paragraph');
    });

    it('lista los headings detectados en el documento', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const blocks = [
            { type: 'Heading1', text: 'Introducción' },
            { type: 'Paragraph', text: 'Texto.' },
            { type: 'Heading2', text: 'Marco Teórico' },
        ];

        const result = await executeToolForTest(
            { name: 'get_document_stats', args: {} },
            blocks, undefined, undefined, noopSend,
        );

        expect(result).toContain('Introducción');
        expect(result).toContain('Marco Teórico');
    });

    it('estima páginas de canvas, cuerpo y Word para metas de extensión', async () => {
        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');

        const text500palabras = Array(50).fill('palabra texto académico relevante importante').join(' ');
        const blocks = [{ type: 'Paragraph', text: text500palabras }];

        const result = await executeToolForTest(
            { name: 'get_document_stats', args: {} },
            blocks, undefined, undefined, noopSend,
        );

        expect(result).toContain('Páginas estimadas en canvas');
        expect(result).toContain('Páginas estimadas de cuerpo');
        expect(result).toContain('Páginas estimadas en Word por palabras');
        expect(result).toContain('Calibración APA');
    });
});

describe('executeTool — version history tools', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('lista las versiones recientes del documento', async () => {
        const versionStore = await import('@/lib/documentVersionStore');
        vi.mocked(versionStore.listVersions).mockResolvedValue([
            {
                id: 'v2',
                timestamp: Date.parse('2026-04-17T14:00:00.000Z'),
                messageSnippet: 'corrige referencias',
                blockCount: 120,
                checksum: 'abc123',
            },
        ] as any);

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const result = await executeToolForTest(
            { name: 'list_document_versions', args: {} },
            [],
            undefined,
            undefined,
            noopSend,
            '',
            '',
            undefined,
            false,
            { sessionId: 'session-1' },
        );

        expect(result).toContain('VERSIONES RECIENTES');
        expect(result).toContain('v2');
        expect(result).toContain('corrige referencias');
    });

    it('lee bloques de una versión anterior filtrando referencias', async () => {
        const versionStore = await import('@/lib/documentVersionStore');
        vi.mocked(versionStore.listVersions).mockResolvedValue([
            {
                id: 'v-prev',
                timestamp: Date.parse('2026-04-17T13:50:00.000Z'),
                messageSnippet: 'estado antes del cambio',
                blockCount: 3,
                checksum: 'def456',
            },
        ] as any);
        vi.mocked(versionStore.restoreVersion).mockResolvedValue([
            { type: 'Paragraph', text: 'Texto normal.' },
            {
                type: 'Reference',
                text: 'Laudon, K. C., & Traver, C. G. (2021). *E-commerce*. Pearson. https://books.google.com/example',
                metadata: { author: 'Laudon, K. C., Traver, C. G.', year: '2021' },
            },
            {
                type: 'Reference',
                text: 'Linares Giraldo, M. et al. (2023). Impacto... https://doi.org/10.58763/rc202320',
                metadata: { author: 'Linares Giraldo, M.', year: '2023' },
            },
        ]);

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const result = await executeToolForTest(
            { name: 'read_version_blocks', args: { type: 'Reference', query: 'laudon', limit: 5 } },
            [],
            undefined,
            undefined,
            noopSend,
            '',
            '',
            undefined,
            false,
            { sessionId: 'session-1' },
        );

        expect(result).toContain('BLOQUES RECUPERADOS');
        expect(result).toContain('Laudon, K. C., & Traver, C. G.');
        expect(result).toContain('https://books.google.com/example');
        expect(result).not.toContain('Linares Giraldo');
    });
});

// ── Tests: extractRelevantPassages ──────────────────────────────────────────────

describe('extractRelevantPassages', () => {
    it('retorna header prominente cuando no hay coincidencias semanticas', async () => {
        const { extractRelevantPassages } = await import('../src/lib/searchService');

        const text = 'Lorem ipsum dolor sit amet consectetur adipiscing elit. '.repeat(30) +
            'Nulla facilisi donec auctor magna vitae nisi hendrerit fermentum. '.repeat(30);

        const result = extractRelevantPassages(text, 'Puerto Antioquia comercio exterior Uraba', 2000);

        expect(result).toContain('NO SE ENCONTRARON COINCIDENCIAS LITERALES');
        expect(result).toContain('Previsualizacion del contenido');
        expect(result.length).toBeLessThan(1500); // preview limit 800 + header
    });

    it('muestra coverage warning cuando muy pocos pasajes coinciden', async () => {
        const { extractRelevantPassages } = await import('../src/lib/searchService');

        // Many passages about topic A, one line about topic B
        const baseText = 'El sector agroindustrial de Uraba ha crecido significativamente. '.repeat(25);
        const matchingLine = 'Puerto Antioquia iniciara operaciones en 2025 con gran impacto economico.';
        const text = baseText + matchingLine;

        const result = extractRelevantPassages(text, 'Puerto Antioquia', 2000);

        // Should find the one matching passage but also warn about low coverage
        expect(result).toContain('Puerto Antioquia');
        expect(result).toContain('coincidieron con la busqueda');
    });

    it('retorna pasajes normales cuando hay buenas coincidencias', async () => {
        const { extractRelevantPassages } = await import('../src/lib/searchService');

        const text = 'Puerto Antioquia es un proyecto estrategico. '.repeat(5) +
            'El puerto de Uraba transformara la region. '.repeat(5);

        const result = extractRelevantPassages(text, 'Puerto Antioquia Uraba', 2000);

        expect(result).toContain('Puerto Antioquia');
        expect(result).not.toContain('NO SE ENCONTRARON COINCIDENCIAS LITERALES');
    });
});

// ── Tests: extractRefUrls (extraccion de URLs de referencias) ───────────────────

describe('extractRefUrls via verify_reference_content_APA7', () => {
    it('extrae URLs con parentesis correctamente', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'Pagina con parentesis',
            text: 'Contenido relevante sobre el tema consultado para validacion.',
            resolvedUrl: 'https://en.wikipedia.org/wiki/E-commerce_(book)',
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Wikipedia. (2024). E-commerce (book). https://en.wikipedia.org/wiki/E-commerce_(book)' },
        ];

        const result = await executeToolForTest(
            { name: 'verify_reference_content_APA7', args: { query: 'e-commerce book', start: 0, limit: 1 } },
            blocks, undefined, undefined, noopSend,
        );

        // Should have fetched the URL with parentheses intact
        expect(referenceTools.fetchUrlText).toHaveBeenCalledWith('https://en.wikipedia.org/wiki/E-commerce_(book)');
        expect(result).toContain('✅');
    });

    it('extrae correctamente URLs con punto final de oracion', async () => {
        const referenceTools = await import('@/lib/referenceTools');
        vi.mocked(referenceTools.fetchUrlText).mockResolvedValue({
            title: 'DOI Page',
            text: 'Contenido del articulo para verificacion.',
            resolvedUrl: 'https://doi.org/10.1234/example',
        });

        const { executeTool: executeToolForTest } = await import('@/lib/chat-edit/toolExecutor');
        const blocks = [
            { type: 'Reference', text: 'Autor. (2024). Titulo. https://doi.org/10.1234/example.' },
        ];

        const result = await executeToolForTest(
            { name: 'verify_reference_content_APA7', args: { query: 'autor titulo', start: 0, limit: 1 } },
            blocks, undefined, undefined, noopSend,
        );

        // The trailing dot should have been stripped
        expect(referenceTools.fetchUrlText).toHaveBeenCalledWith('https://doi.org/10.1234/example');
        expect(result).toContain('✅');
    });
});
