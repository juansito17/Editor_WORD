import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
    warn: vi.fn(),
    info: vi.fn(),
}));

// Tests import these after vi.resetModules(); loading them once here keeps the first cold
// transform (slow while the suite runs in parallel) out of the test timeout.
beforeAll(() => Promise.all([import('../src/lib/chat-edit/chatEditRequest'), import('../src/lib/chat-edit/providerGeneration'), import('../src/lib/chat-edit/routeHttpUtils'), import('../src/lib/chat-edit/singleLoopToolHandlers'), import('../src/lib/chat-edit/streamErrorHandling')]));

describe('chat-edit refactor modules', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
    });

    it('parses chat-edit request defaults and resolved tokens', async () => {
        vi.stubEnv('OPENAI_CODEX_TOKEN', 'codex-env-token');
        vi.stubEnv('GITHUB_TOKEN', 'github-env-token');
        const { parseChatEditRequest } = await import('../src/lib/chat-edit/chatEditRequest');

        const request = new Request('http://localhost/api/chat-edit', {
            method: 'POST',
            body: JSON.stringify({
                message: 'Edita el resumen',
                blocks: [{ type: 'Paragraph', content: [{ text: 'Hola' }] }],
                provider: 'gemini-api',
                apiKey: 'body-key',
                chatImage: [{ mimeType: 'image/png', data: 'abc' }],
            }),
        });

        const parsed = await parseChatEditRequest(request);

        expect(parsed.message).toBe('Edita el resumen');
        expect(parsed.blocks).toHaveLength(1);
        expect(parsed.bodyApiKey).toBe('body-key');
        expect(parsed.githubToken).toBe('github-env-token');
        // La variable de entorno se resuelve server-side por el proveedor; no se
        // copia al payload como override manual en cada solicitud.
        expect(parsed.codexToken).toBeUndefined();
        expect(parsed.cliFallbackToApiEnabled).toBe(false);
        expect(parsed.streaming).toBe(true);
        expect(parsed.disableEnrichment).toBe(false);
        expect(parsed.codexManagedWebSearchEnabled).toBe(true);
        expect(parsed.codexNativeWebSearchEnabled).toBe(false);
        expect(parsed.codexNativeWebSearchMode).toBe('cached');
        expect(parsed.chatImages).toEqual([{ mimeType: 'image/png', data: 'abc' }]);
    });

    it('preserva la configuracion Codex completa al crear providers del loop', async () => {
        const { toCreateProviderConfig } = await import('../src/lib/chat-edit/providerGeneration');

        expect(toCreateProviderConfig({
            provider: 'openai-codex',
            fallbackModels: [],
            cliFallbackToApiEnabled: false,
            codexToken: 'token',
            codexModel: 'gpt-5.5',
            codexReasoningEffort: 'xhigh',
            codexTextVerbosity: 'high',
            codexNativeWebSearchEnabled: true,
            codexNativeWebSearchMode: 'live',
            codexNativeWebSearchAllowedDomains: ['crossref.org'],
            codexNativeWebSearchContextSize: 'high',
            codexNativeWebSearchUserLocation: {
                country: 'CO',
                city: 'Bogota',
                timezone: 'America/Bogota',
            },
        })).toMatchObject({
            type: 'openai-codex',
            codexToken: 'token',
            codexModel: 'gpt-5.5',
            codexReasoningEffort: 'xhigh',
            codexTextVerbosity: 'high',
            codexNativeWebSearchEnabled: true,
            codexNativeWebSearchMode: 'live',
            codexNativeWebSearchAllowedDomains: ['crossref.org'],
            codexNativeWebSearchContextSize: 'high',
            codexNativeWebSearchUserLocation: {
                country: 'CO',
                city: 'Bogota',
                timezone: 'America/Bogota',
            },
        });
    });

    it('formats rate-limit stream errors and honors retryAfter', async () => {
        const { sendChatEditStreamError } = await import('../src/lib/chat-edit/streamErrorHandling');
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const send = vi.fn().mockResolvedValue(undefined);

        const result = await sendChatEditStreamError({
            error: Object.assign(new Error('quota exceeded'), { status: 429, retryAfter: 4.2 }),
            send,
        });

        expect(result).toEqual({ streamAborted: false });
        expect(send).toHaveBeenCalledWith({ error: 'rate_limit', waitSeconds: 5 });
    });

    it('reports aborted stream when sending an error fails due to abort', async () => {
        const { sendChatEditStreamError } = await import('../src/lib/chat-edit/streamErrorHandling');
        const abortError = Object.assign(new Error('aborted'), { name: 'AbortError' });
        const send = vi.fn().mockRejectedValue(abortError);

        const result = await sendChatEditStreamError({
            error: Object.assign(new Error('upstream timeout'), { code: 'ETIMEDOUT' }),
            send,
        });

        expect(result).toEqual({ streamAborted: true });
    });

    it('adds elapsed time to cost info events', async () => {
        const { attachElapsedTimeToCostInfo } = await import('../src/lib/chat-edit/routeHttpUtils');

        expect(attachElapsedTimeToCostInfo({
            cost_info: {
                model: 'deepseek-v4-pro',
                totalCost: 0.075366,
            },
        }, 1_000, 10_250)).toEqual({
            cost_info: {
                model: 'deepseek-v4-pro',
                totalCost: 0.075366,
                durationMs: 9_250,
            },
        });
    });

    it('passes ops_are_sequential through edit_document tool handling', async () => {
        const { handleSingleLoopEditDocument } = await import('../src/lib/chat-edit/singleLoopToolHandlers');
        const result = handleSingleLoopEditDocument({
            callArgs: {
                ops_are_sequential: true,
                ops: [
                    { op: 'insert', after: 1, block: { type: 'Paragraph', text: 'X' } },
                    { op: 'insert', after: 2, block: { type: 'Paragraph', text: 'Y' } },
                ],
            },
            blocks: [
                { type: 'Paragraph', text: 'A' },
                { type: 'Paragraph', text: 'B' },
                { type: 'Paragraph', text: 'C' },
            ],
            sessionId: undefined,
            snapshotMessage: '',
            warn: vi.fn(),
            info: vi.fn(),
        });

        expect(result.blocks.map(block => block.text)).toEqual(['A', 'B', 'X', 'Y', 'C']);
    });
});
