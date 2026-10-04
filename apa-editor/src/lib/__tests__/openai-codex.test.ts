import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_CODEX_MODEL, OpenAICodexProvider } from '../llm/providers/openai-codex';
import type { CodexNativeWebSearchEvent } from '../llm/providers/codex/agent-transport';
import { clearCodexAuthFileCredentials, resolveCodexCredential } from '../llm/providers/codex/credentials';
import { ensureCodexAuthFileCredentials } from '../llm/providers/codex/auth-file';
import { normalizeCodexModelId } from '../llm/providers/codex/models';
import { parseNativeToolCallChunk } from '../chat-edit/agentLoop';

function sseResponse(events: string[]) {
    const body = new ReadableStream({
        start(controller) {
            for (const event of events) {
                controller.enqueue(new TextEncoder().encode(`data: ${event}\n`));
            }
            controller.close();
        },
    });

    return {
        ok: true,
        body,
        text: async () => '',
    };
}

describe('OpenAICodexProvider', () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
        vi.stubGlobal('fetch', vi.fn());
        process.env = { ...originalEnv };
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        clearCodexAuthFileCredentials();
        process.env = { ...originalEnv };
    });

    it('omite reasoning y frames internos al completar', async () => {
        (global.fetch as any).mockImplementation(() =>
            Promise.resolve(
                sseResponse([
                    '{"type":"response.output_text.delta","delta":"Hola"}',
                    '{"type":"response.reasoning_summary_text.delta","delta":"Pensando..."}',
                    '{"type":"response.output_item.added","item":{"type":"function_call","name":"search","call_id":"call_123"}}',
                    '{"type":"response.function_call_arguments.delta","delta":"{\\"query\\":\\"APA\\"}"}',
                    '{"type":"response.output_text.delta","delta":" mundo"}',
                    '[DONE]',
                ]),
            ),
        );

        const provider = new OpenAICodexProvider('token-test');
        const result = await provider.complete('sys', [{ role: 'user', content: 'hola' }]);
        const chunks: string[] = [];

        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'hola' }])) {
            chunks.push(chunk);
        }

        expect(result).toBe('Hola mundo');
        expect(chunks).toEqual(['Hola', '\x00THOUGHT\x00Pensando...', ' mundo']);
    });

    it('puede suprimir reasoning_summary_text del stream cuando includeThoughts=false', async () => {
        (global.fetch as any).mockResolvedValue(
            sseResponse([
                '{"type":"response.reasoning_summary_text.delta","delta":"Pensando..."}',
                '{"type":"response.output_text.delta","delta":"Hola"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        const chunks: string[] = [];

        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'hola' }], { includeThoughts: false })) {
            chunks.push(chunk);
        }

        expect(chunks).toEqual(['Hola']);
    });

    it('reintenta errores transitorios de red antes de fallar', async () => {
        vi.useFakeTimers();
        const fetchMock = global.fetch as any;
        fetchMock
            .mockRejectedValueOnce(new TypeError('fetch failed: ECONNRESET'))
            .mockResolvedValueOnce(
                sseResponse([
                    '{"type":"response.output_text.delta","delta":"ok"}',
                    '[DONE]',
                ]),
            );

        const provider = new OpenAICodexProvider('token-test');
        const completionPromise = provider.complete('sys', [{ role: 'user', content: 'hola' }]);

        await vi.advanceTimersByTimeAsync(1500);

        await expect(completionPromise).resolves.toBe('ok');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('no reintenta aborts del usuario', async () => {
        const abortError = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
        const fetchMock = global.fetch as any;
        fetchMock.mockRejectedValue(abortError);

        const provider = new OpenAICodexProvider('token-test');
        const controller = new AbortController();
        controller.abort();

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }], { signal: controller.signal }),
        ).rejects.toThrow('The operation was aborted.');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('usa resumeSessionId como previous_response_id y reduce el input al ultimo turno', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }], { resumeSessionId: 'resp_prev_123' }),
        ).resolves.toBe('ok');

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(payload.previous_response_id).toBe('resp_prev_123');
        expect(payload.input).toHaveLength(1);
    });

    it('captura response.id y lo reporta por onSessionId', async () => {
        (global.fetch as any).mockResolvedValue(
            sseResponse([
                '{"type":"response.created","response":{"id":"resp_created_123"}}',
                '{"type":"response.output_text.delta","delta":"Hola"}',
                '{"type":"response.completed","response":{"id":"resp_created_123"}}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        const capturedIds: string[] = [];

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }], {
                onSessionId: (id) => { capturedIds.push(id); },
            }),
        ).resolves.toBe('Hola');

        expect(capturedIds).toEqual(['resp_created_123']);
    });

    it('aplica text.verbosity cuando se pasa en la llamada', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }], { codexTextVerbosity: 'high' }),
        ).resolves.toBe('ok');

        const request = fetchMock.mock.calls[0]?.[1];
        expect(request).toBeDefined();
        const payload = JSON.parse(request.body as string);
        expect(payload.text).toEqual({ verbosity: 'high' });
    });

    it('usa gpt-6.1-sol como default actualizado', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }])).resolves.toBe('ok');

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(DEFAULT_CODEX_MODEL).toBe('gpt-6.1-sol');
        expect(normalizeCodexModelId(undefined)).toBe('gpt-6.1-sol');
        expect(payload.model).toBe('gpt-6.1-sol');
    });

    it('envia la identidad de cliente compatible con el backend de Codex', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }])).resolves.toBe('ok');

        const headers = fetchMock.mock.calls[0][1].headers;
        expect(headers.originator).toBe('codex_cli_rs');
        expect(headers.version).toBe('0.160.0');
        expect(headers['User-Agent']).toBe('codex_cli_rs/0.160.0');
        expect(headers.session_id).toBeTruthy();
    });

    it('inyecta configuracion ampliada de busqueda web nativa', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider(
            'token-test',
            'gpt-5.4',
            'medium',
            'medium',
            true,
            'live',
            ['crossref.org', 'apa.org'],
            'high',
        );

        await expect(
            provider.complete('sys', [{ role: 'user', content: 'hola' }]),
        ).resolves.toBe('ok');

        const request = fetchMock.mock.calls[0]?.[1];
        expect(request).toBeDefined();
        const payload = JSON.parse(request.body as string);
        expect(payload.tools).toEqual([
            {
                type: 'web_search',
                external_web_access: true,
                filters: { allowed_domains: ['crossref.org', 'apa.org'] },
                search_context_size: 'high',
            },
        ]);
    });

    it('inyecta user_location aproximada en busqueda web nativa cuando existe', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider(
            'token-test',
            'gpt-5.5',
            'medium',
            'medium',
            true,
            'cached',
            undefined,
            'medium',
            { country: 'CO', city: 'Bogota', timezone: 'America/Bogota' },
        );

        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }])).resolves.toBe('ok');

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(payload.tools[0].user_location).toEqual({
            type: 'approximate',
            country: 'CO',
            city: 'Bogota',
            timezone: 'America/Bogota',
        });
    });

    it('reintenta con contexto completo si previous_response_id expiro', async () => {
        const fetchMock = global.fetch as any;
        fetchMock
            .mockResolvedValueOnce({
                ok: false,
                status: 404,
                text: async () => '{"error":{"message":"previous_response_id not found"}}',
            })
            .mockResolvedValueOnce(
                sseResponse([
                    '{"type":"response.output_text.delta","delta":"ok"}',
                    '[DONE]',
                ]),
            );

        const provider = new OpenAICodexProvider('token-test');
        await expect(
            provider.complete('sys', [
                { role: 'user', content: 'prev' },
                { role: 'assistant', content: 'prev ok' },
                { role: 'user', content: 'hola' },
            ], { resumeSessionId: 'resp_prev_123' }),
        ).resolves.toBe('ok');

        const firstPayload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        const secondPayload = JSON.parse(fetchMock.mock.calls[1][1].body as string);
        expect(firstPayload.previous_response_id).toBe('resp_prev_123');
        expect(firstPayload.input).toHaveLength(1);
        expect(secondPayload.previous_response_id).toBeUndefined();
        expect(secondPayload.input).toHaveLength(3);
    });

    it('emite tool calls nativos del transporte agente', async () => {
        (global.fetch as any).mockResolvedValue(
            sseResponse([
                '{"type":"response.output_item.added","item":{"type":"function_call","name":"search_document","call_id":"call_123"}}',
                '{"type":"response.function_call_arguments.delta","call_id":"call_123","delta":"{\\"query\\":"}',
                '{"type":"response.function_call_arguments.done","call_id":"call_123","arguments":"{\\"query\\":\\"APA\\"}"}',
                '{"type":"response.output_text.delta","delta":"listo"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        const toolCalls: unknown[] = [];
        const chunks: string[] = [];
        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'hola' }], {
            onToolCall: call => { toolCalls.push(call); },
        })) {
            chunks.push(chunk);
        }

        expect(toolCalls).toEqual([{ id: 'call_123', name: 'search_document', argumentsJson: '{"query":"APA"}' }]);
        expect(chunks.some(chunk => chunk.startsWith('\x00TOOL_CALL\x00'))).toBe(true);
        expect(chunks.at(-1)).toBe('listo');
    });

    it('adapta argumentsJson del transporte Codex a args ejecutables del loop nativo', () => {
        const call = parseNativeToolCallChunk(
            '\x00TOOL_CALL\x00{"id":"call_123","name":"read_blocks","argumentsJson":"{\\"from\\":0,\\"to\\":1}"}',
        );

        expect(call).toEqual({
            name: 'read_blocks',
            args: { from: 0, to: 1 },
            id: 'call_123',
        });
    });

    it('emite tool calls cuando Codex entrega function_call completo en output_item.done', async () => {
        (global.fetch as any).mockResolvedValue(
            sseResponse([
                '{"type":"response.output_item.done","item":{"type":"function_call","name":"fetch_batch_references","call_id":"call_done","arguments":"{\\"startIndex\\":10,\\"limit\\":10}"}}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        const toolCalls: unknown[] = [];
        const chunks: string[] = [];
        for await (const chunk of provider.stream('sys', [{ role: 'user', content: 'hola' }], {
            onToolCall: call => { toolCalls.push(call); },
        })) {
            chunks.push(chunk);
        }

        expect(toolCalls).toEqual([{ id: 'call_done', name: 'fetch_batch_references', argumentsJson: '{"startIndex":10,"limit":10}' }]);
        expect(chunks).toEqual(['\x00TOOL_CALL\x00{"id":"call_done","name":"fetch_batch_references","argumentsJson":"{\\"startIndex\\":10,\\"limit\\":10}"}']);
    });

    it('conserva estados y citas URL de la busqueda web nativa de Codex', async () => {
        (global.fetch as any).mockResolvedValue(
            sseResponse([
                '{"type":"response.web_search_call.in_progress","item_id":"ws_123"}',
                '{"type":"response.web_search_call.searching","item_id":"ws_123"}',
                '{"type":"response.output_text.annotation.added","annotation":{"type":"url_citation","url":"https://doi.org/10.1000/example","title":"Fuente de prueba","start_index":4,"end_index":12}}',
                '{"type":"response.web_search_call.completed","item_id":"ws_123"}',
                '{"type":"response.output_text.delta","delta":"listo"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test', DEFAULT_CODEX_MODEL, 'medium', 'medium', true, 'cached');
        const events: CodexNativeWebSearchEvent[] = [];
        await expect(
            provider.complete('sys', [{ role: 'user', content: 'busca una fuente' }], {
                onCodexWebSearchEvent: event => { events.push(event); },
            }),
        ).resolves.toBe('listo');

        expect(events).toEqual([
            { kind: 'status', status: 'in_progress', itemId: 'ws_123' },
            { kind: 'status', status: 'searching', itemId: 'ws_123' },
            {
                kind: 'citation',
                citation: {
                    url: 'https://doi.org/10.1000/example',
                    title: 'Fuente de prueba',
                    startIndex: 4,
                    endIndex: 12,
                },
            },
            { kind: 'status', status: 'completed', itemId: 'ws_123' },
        ]);
    });

    it('normaliza function tools al formato Responses nativo', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await provider.complete('sys', [{ role: 'user', content: 'hola' }], {
            tools: [{
                type: 'function',
                function: {
                    name: 'search_document',
                    description: 'Busca',
                    parameters: { type: 'object', properties: { query: { type: 'string' } } },
                },
            }],
        });

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(payload.tools).toEqual([{
            type: 'function',
            name: 'search_document',
            description: 'Busca',
            strict: false,
            parameters: {
                type: 'object',
                properties: { query: { type: 'string' } },
            },
        }]);
    });

    it('normaliza declaraciones internas de herramientas para evitar type ausente en Codex', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await provider.complete('sys', [{ role: 'user', content: 'hola' }], {
            tools: [
                {
                    name: 'grep_search',
                    description: 'Busca',
                    parameters: { type: 'object', properties: { regex: { type: 'string' } }, required: ['regex'] },
                },
                { type: 'unsupported_native_tool' },
            ],
        });

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        expect(payload.tools).toEqual([{
            type: 'function',
            name: 'grep_search',
            description: 'Busca',
            strict: false,
            parameters: {
                type: 'object',
                properties: { regex: { type: 'string' } },
                required: ['regex'],
            },
        }]);
    });

    it('conserva los objetos libres y los campos opcionales de las herramientas', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const provider = new OpenAICodexProvider('token-test');
        await provider.complete('sys', [{ role: 'user', content: 'hola' }], {
            tools: [{
                name: 'edit_document',
                description: 'Edita',
                parameters: {
                    type: 'object',
                    properties: {
                        ops: {
                            type: 'array',
                            items: {
                                type: 'object',
                                properties: {
                                    op: { type: 'string' },
                                    after: { type: 'integer' },
                                    blocks: {
                                        type: 'array',
                                        items: { type: 'object' },
                                    },
                                    block: { type: 'object', properties: { type: { type: 'string' }, metadata: { type: 'object' } } },
                                },
                                required: ['op'],
                            },
                        },
                    },
                },
            }],
        });

        const payload = JSON.parse(fetchMock.mock.calls[0][1].body as string);
        const opSchema = payload.tools[0].parameters.properties.ops.items;
        // Optional fields stay optional: the model must not invent values for them.
        expect(opSchema.required).toEqual(['op']);
        // Free-form objects stay open: a block's metadata and a list of blocks can carry any field.
        expect(opSchema.properties.blocks.items).toEqual({ type: 'object' });
        expect(opSchema.properties.block.properties.metadata).toEqual({ type: 'object' });
        expect(JSON.stringify(payload.tools[0].parameters)).not.toContain('additionalProperties');
        expect(payload.tools[0].strict).toBe(false);
    });

    it('refresca credenciales JSON pegadas antes de llamar Codex', async () => {
        const fetchMock = global.fetch as any;
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                text: async () => JSON.stringify({
                    access_token: 'fresh-access',
                    refresh_token: 'fresh-refresh',
                    expires_in: 3600,
                    account_id: 'acct-1',
                }),
            })
            .mockResolvedValueOnce(
                sseResponse([
                    '{"type":"response.output_text.delta","delta":"ok"}',
                    '[DONE]',
                ]),
            );

        const expiredJson = JSON.stringify({
            access: 'expired-access',
            refresh: 'refresh-token',
            expires: Date.now() - 1000,
            accountId: 'acct-1',
        });
        const provider = new OpenAICodexProvider(expiredJson);
        const refreshed: unknown[] = [];

        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }], {
            onCodexCredentialsRefreshed: credentials => { refreshed.push(credentials); },
        })).resolves.toBe('ok');

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer fresh-access');
        expect(fetchMock.mock.calls[1][1].headers['ChatGPT-Account-Id']).toBe('acct-1');
        expect(refreshed).toHaveLength(1);
    });

    it('acepta credenciales JSON del CLI con tokens anidados', async () => {
        const fetchMock = global.fetch as any;
        fetchMock.mockResolvedValue(
            sseResponse([
                '{"type":"response.output_text.delta","delta":"ok"}',
                '[DONE]',
            ]),
        );

        const cliJson = JSON.stringify({
            auth_mode: 'chatgpt',
            tokens: {
                access_token: 'nested-access',
                refresh_token: 'nested-refresh',
                account_id: 'acct-nested',
            },
        });
        const provider = new OpenAICodexProvider(cliJson);

        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }])).resolves.toBe('ok');

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer nested-access');
        expect(fetchMock.mock.calls[0][1].headers['ChatGPT-Account-Id']).toBe('acct-nested');
    });

    it('reutiliza automaticamente la sesion guardada por Codex CLI', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-auth-'));
        const authPath = path.join(tempDir, 'auth.json');
        await fs.writeFile(authPath, JSON.stringify({
            auth_mode: 'chatgpt',
            tokens: {
                access_token: 'cached-access',
                refresh_token: 'cached-refresh',
                account_id: 'acct-cached',
            },
        }), 'utf8');

        delete process.env.OPENAI_CODEX_CREDENTIALS_JSON;
        delete process.env.CODEX_CLI_CREDENTIALS_JSON;
        delete process.env.OPENAI_CODEX_TOKEN;
        delete process.env.CODEX_OAUTH_TOKEN;
        process.env.CODEX_AUTH_FILE = authPath;
        ensureCodexAuthFileCredentials();

        await expect(resolveCodexCredential()).resolves.toMatchObject({
            accessToken: 'cached-access',
            accountId: 'acct-cached',
            source: 'auth-file',
        });
    });

    it('refresca y persiste la sesion local de Codex CLI sin volver a pedir el token', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-auth-refresh-'));
        const authPath = path.join(tempDir, 'auth.json');
        await fs.writeFile(authPath, JSON.stringify({
            auth_mode: 'chatgpt',
            tokens: {
                access_token: 'expired-access',
                refresh_token: 'cached-refresh',
                account_id: 'acct-cached',
                expires_at: Date.now() - 1000,
            },
            last_refresh: '2026-01-01T00:00:00.000Z',
        }), 'utf8');

        delete process.env.OPENAI_CODEX_CREDENTIALS_JSON;
        delete process.env.CODEX_CLI_CREDENTIALS_JSON;
        delete process.env.OPENAI_CODEX_TOKEN;
        delete process.env.CODEX_OAUTH_TOKEN;
        process.env.CODEX_AUTH_FILE = authPath;
        ensureCodexAuthFileCredentials();

        const fetchImpl = vi.fn().mockResolvedValue({
            ok: true,
            text: async () => JSON.stringify({
                access_token: 'refreshed-access',
                refresh_token: 'refreshed-refresh',
                expires_in: 3600,
                account_id: 'acct-cached',
            }),
        });

        await expect(resolveCodexCredential(undefined, { fetchImpl })).resolves.toMatchObject({
            accessToken: 'refreshed-access',
            source: 'refreshed-auth-file',
        });

        expect(fetchImpl.mock.calls[0][1].headers['Content-Type']).toBe('application/json');
        expect(JSON.parse(fetchImpl.mock.calls[0][1].body as string)).toMatchObject({
            client_id: 'app_EMoamEEZ73f0CkXaXp7hrann',
            grant_type: 'refresh_token',
            refresh_token: 'cached-refresh',
        });

        const persisted = JSON.parse(await fs.readFile(authPath, 'utf8')) as { tokens: { access_token: string; refresh_token: string } };
        expect(persisted.tokens.access_token).toBe('refreshed-access');
        expect(persisted.tokens.refresh_token).toBe('refreshed-refresh');
    });

    it('prefiere la sesion local renovable frente a un token de entorno antiguo', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-auth-priority-'));
        const authPath = path.join(tempDir, 'auth.json');
        await fs.writeFile(authPath, JSON.stringify({
            auth_mode: 'chatgpt',
            tokens: {
                access_token: 'local-access',
                refresh_token: 'local-refresh',
                account_id: 'acct-local',
            },
        }), 'utf8');

        process.env.OPENAI_CODEX_TOKEN = 'old-env-token';
        process.env.CODEX_AUTH_FILE = authPath;
        ensureCodexAuthFileCredentials();

        await expect(resolveCodexCredential()).resolves.toMatchObject({
            accessToken: 'local-access',
            accountId: 'acct-local',
            source: 'auth-file',
        });
    });

    it('renueva la sesion local automaticamente cuando Codex responde 401', async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-auth-401-'));
        const authPath = path.join(tempDir, 'auth.json');
        await fs.writeFile(authPath, JSON.stringify({
            auth_mode: 'chatgpt',
            tokens: {
                access_token: 'stale-access',
                refresh_token: 'local-refresh',
                account_id: 'acct-local',
            },
        }), 'utf8');

        delete process.env.OPENAI_CODEX_CREDENTIALS_JSON;
        delete process.env.CODEX_CLI_CREDENTIALS_JSON;
        delete process.env.OPENAI_CODEX_TOKEN;
        delete process.env.CODEX_OAUTH_TOKEN;
        process.env.CODEX_AUTH_FILE = authPath;
        ensureCodexAuthFileCredentials();

        const fetchMock = global.fetch as any;
        fetchMock
            .mockResolvedValueOnce({
                ok: false,
                status: 401,
                text: async () => '{"error":{"code":"invalid_token"}}',
            })
            .mockResolvedValueOnce({
                ok: true,
                text: async () => JSON.stringify({
                    access_token: 'fresh-access',
                    refresh_token: 'fresh-refresh',
                    id_token: 'fresh-id-token',
                    account_id: 'acct-local',
                    expires_in: 3600,
                }),
            })
            .mockResolvedValueOnce(
                sseResponse([
                    '{"type":"response.output_text.delta","delta":"ok"}',
                    '[DONE]',
                ]),
            );

        const provider = new OpenAICodexProvider();
        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }])).resolves.toBe('ok');

        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer stale-access');
        expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe('Bearer fresh-access');
        const persisted = JSON.parse(await fs.readFile(authPath, 'utf8')) as { tokens: { access_token: string; refresh_token: string; id_token: string } };
        expect(persisted.tokens).toMatchObject({
            access_token: 'fresh-access',
            refresh_token: 'fresh-refresh',
            id_token: 'fresh-id-token',
        });
    });

    it('si el token pegado expiro, cae a credenciales de entorno disponibles', async () => {
        process.env.OPENAI_CODEX_TOKEN = 'env-fresh-token';
        const fetchMock = global.fetch as any;
        fetchMock
            .mockResolvedValueOnce({
                ok: false,
                status: 401,
                text: async () => '{"error":{"code":"token_expired","message":"Provided authentication token is expired."}}',
            })
            .mockResolvedValueOnce(
                sseResponse([
                    '{"type":"response.output_text.delta","delta":"ok"}',
                    '[DONE]',
                ]),
            );

        const provider = new OpenAICodexProvider('expired-ui-token');
        await expect(provider.complete('sys', [{ role: 'user', content: 'hola' }])).resolves.toBe('ok');

        expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer expired-ui-token');
        expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer env-fresh-token');
    });
});
