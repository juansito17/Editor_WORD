import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
    warn: vi.fn(),
    info: vi.fn(),
}));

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

describe('single-loop final response', () => {
    afterEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
    });

    it('returns the latest tool-mutated blocks when the loop finalizes with empty ops', async () => {
        vi.doMock('../src/lib/chat-edit/editLoopRunner', () => ({
            runEditLoop: vi.fn(async (params: any) => {
                await params.executeTool({ name: 'edit_document', args: { ops: [] } });
                return {
                    text: '---JSON---\n{"ops":[]}\n---EXPLICACION---\nListo.',
                    blocks: [{ type: 'Paragraph', text: 'original' }],
                    toolCalls: [{ name: 'edit_document', args: { ops: [] } }],
                    loopCount: 1,
                    exitReason: 'llm_finished',
                    blocksModifiedByTools: true,
                    toolWarnings: [],
                };
            }),
        }));

        let currentBlocks = [{ type: 'Paragraph', text: 'original' }];
        const send = vi.fn().mockResolvedValue(undefined);
        const { runAndFinalizeSingleLoop } = await import('../src/lib/chat-edit/singleLoopFinalResponse');

        await runAndFinalizeSingleLoop({
            runParams: {
                systemPrompt: 'system',
                messages: [{ role: 'user', content: 'edita' }],
                tools: [],
                llmProvider: {} as any,
                llmOptions: {},
                blocks: currentBlocks,
                maxLoops: 1,
                send,
                executeTool: vi.fn(async () => {
                    currentBlocks = [{ type: 'Paragraph', text: 'editado' }];
                    return 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.';
                }),
                mode: 'native',
            },
            getBlocks: () => currentBlocks,
            getBlocksModifiedByTools: () => true,
            markBlocksModifiedByTools: vi.fn(),
            reviewOnly: false,
            hasDocument: true,
            taskType: 'simple_edit' as any,
            sectionInfo: null,
            snapshotMessage: 'edita',
            furSummary: null,
            chain: { steps: [] } as any,
            loopCount: 0,
            send,
        });

        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            blocks: [{ type: 'Paragraph', text: 'editado' }],
        }));
    });

    it('marks excessive inspection as partial while still returning edited blocks', async () => {
        vi.doMock('../src/lib/chat-edit/editLoopRunner', () => ({
            runEditLoop: vi.fn(async () => ({
                text: '---JSON---\n{"ops":[]}\n---EXPLICACION---\nSe aplicaron cambios.',
                blocks: [{ type: 'Paragraph', text: 'original' }],
                toolCalls: [],
                loopCount: 3,
                exitReason: 'excessive_inspection',
                blocksModifiedByTools: true,
                toolWarnings: [],
            })),
        }));

        const send = vi.fn().mockResolvedValue(undefined);
        const { runAndFinalizeSingleLoop } = await import('../src/lib/chat-edit/singleLoopFinalResponse');

        await runAndFinalizeSingleLoop({
            runParams: {
                systemPrompt: 'system',
                messages: [{ role: 'user', content: 'edita' }],
                tools: [],
                llmProvider: {} as any,
                llmOptions: {},
                blocks: [{ type: 'Paragraph', text: 'original' }],
                maxLoops: 1,
                send,
                executeTool: vi.fn(),
                mode: 'native',
            },
            getBlocks: () => [{ type: 'Paragraph', text: 'editado' }],
            getBlocksModifiedByTools: () => true,
            markBlocksModifiedByTools: vi.fn(),
            reviewOnly: false,
            hasDocument: true,
            taskType: 'simple_edit' as any,
            sectionInfo: null,
            snapshotMessage: 'edita',
            furSummary: null,
            chain: { steps: [] } as any,
            loopCount: 0,
            send,
        });

        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            blocks: [{ type: 'Paragraph', text: 'editado' }],
            explanation: expect.stringContaining('Ejecucion parcial con advertencias.'),
        }));
    });

    it('marks llm-finished responses as partial when the explanation reports pending changes', async () => {
        vi.doMock('../src/lib/chat-edit/editLoopRunner', () => ({
            runEditLoop: vi.fn(async () => ({
                text: '---JSON---\n{"ops":[],"pending_work":true}\n---EXPLICACION---\nCambios pendientes del plan aprobado: reordenar bloques.',
                blocks: [{ type: 'Paragraph', text: 'original' }],
                toolCalls: [],
                loopCount: 1,
                exitReason: 'llm_finished',
                blocksModifiedByTools: true,
                toolWarnings: [],
            })),
        }));

        const send = vi.fn().mockResolvedValue(undefined);
        const { runAndFinalizeSingleLoop } = await import('../src/lib/chat-edit/singleLoopFinalResponse');

        await runAndFinalizeSingleLoop({
            runParams: {
                systemPrompt: 'system',
                messages: [{ role: 'user', content: 'edita' }],
                tools: [],
                llmProvider: {} as any,
                llmOptions: {},
                blocks: [{ type: 'Paragraph', text: 'original' }],
                maxLoops: 1,
                send,
                executeTool: vi.fn(),
                mode: 'native',
            },
            getBlocks: () => [{ type: 'Paragraph', text: 'editado' }],
            getBlocksModifiedByTools: () => true,
            markBlocksModifiedByTools: vi.fn(),
            reviewOnly: false,
            hasDocument: true,
            taskType: 'simple_edit' as any,
            sectionInfo: null,
            snapshotMessage: 'edita',
            furSummary: null,
            chain: { steps: [] } as any,
            loopCount: 0,
            send,
        });

        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            explanation: expect.stringContaining('Ejecucion parcial con advertencias.'),
        }));
    });

    it('does NOT mark response as partial when the explanation only mentions future/other section placeholders or negates pending work', async () => {
        vi.doMock('../src/lib/chat-edit/editLoopRunner', () => ({
            runEditLoop: vi.fn(async () => ({
                text: '---JSON---\n{"ops":[],"pending_work":false}\n---EXPLICACION---\nLa sección Organización del equipo se completó. La estructura del resto del documento se conserva sin alteraciones para seguir recibiendo el contenido de las demás secciones.',
                blocks: [{ type: 'Paragraph', text: 'original' }],
                toolCalls: [],
                loopCount: 1,
                exitReason: 'llm_finished',
                blocksModifiedByTools: true,
                toolWarnings: [],
            })),
        }));

        const send = vi.fn().mockResolvedValue(undefined);
        const { runAndFinalizeSingleLoop } = await import('../src/lib/chat-edit/singleLoopFinalResponse');

        await runAndFinalizeSingleLoop({
            runParams: {
                systemPrompt: 'system',
                messages: [{ role: 'user', content: 'edita' }],
                tools: [],
                llmProvider: {} as any,
                llmOptions: {},
                blocks: [{ type: 'Paragraph', text: 'original' }],
                maxLoops: 1,
                send,
                executeTool: vi.fn(),
                mode: 'native',
            },
            getBlocks: () => [{ type: 'Paragraph', text: 'editado' }],
            getBlocksModifiedByTools: () => true,
            markBlocksModifiedByTools: vi.fn(),
            reviewOnly: false,
            hasDocument: true,
            taskType: 'simple_edit' as any,
            sectionInfo: null,
            snapshotMessage: 'edita',
            furSummary: null,
            chain: { steps: [] } as any,
            loopCount: 0,
            send,
        });

        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            explanation: expect.not.stringContaining('Ejecucion parcial con advertencias.'),
        }));
    });

    it('returns the latest tool-mutated blocks when hasDocument is false but blocksModifiedByTools is true', async () => {
        vi.doMock('../src/lib/chat-edit/editLoopRunner', () => ({
            runEditLoop: vi.fn(async (params: any) => {
                await params.executeTool({ name: 'edit_document', args: { ops: [] } });
                return {
                    text: '---JSON---\n{"ops":[]}\n---EXPLICACION---\nListo.',
                    blocks: [{ type: 'Paragraph', text: 'original' }],
                    toolCalls: [{ name: 'edit_document', args: { ops: [] } }],
                    loopCount: 1,
                    exitReason: 'llm_finished',
                    blocksModifiedByTools: true,
                    toolWarnings: [],
                };
            }),
        }));

        let currentBlocks: any[] = [];
        const send = vi.fn().mockResolvedValue(undefined);
        const { runAndFinalizeSingleLoop } = await import('../src/lib/chat-edit/singleLoopFinalResponse');

        await runAndFinalizeSingleLoop({
            runParams: {
                systemPrompt: 'system',
                messages: [{ role: 'user', content: 'crea un documento' }],
                tools: [],
                llmProvider: {} as any,
                llmOptions: {},
                blocks: currentBlocks,
                maxLoops: 1,
                send,
                executeTool: vi.fn(async () => {
                    currentBlocks = [{ type: 'Paragraph', text: 'creado' }];
                    return 'Operaciones aplicadas con exito. 1/1 operaciones ejecutadas.';
                }),
                mode: 'native',
            },
            getBlocks: () => currentBlocks,
            getBlocksModifiedByTools: () => true,
            markBlocksModifiedByTools: vi.fn(),
            reviewOnly: false,
            hasDocument: false,
            taskType: 'simple_edit' as any,
            sectionInfo: null,
            snapshotMessage: 'crea un documento',
            furSummary: null,
            chain: { steps: [] } as any,
            loopCount: 0,
            send,
        });

        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            blocks: [{ type: 'Paragraph', text: 'creado' }],
        }));
    });
});

describe('legacy after-loop response', () => {
    afterEach(() => {
        vi.resetModules();
        vi.restoreAllMocks();
    });

    it('returns early when the review shortcut sends a response', async () => {
        vi.doMock('../src/lib/chat-edit/legacyPostLoopPreparation', () => ({
            prepareLegacyPostLoopState: vi.fn().mockResolvedValue({
                shouldReturn: true,
                webContext: '',
                toolContextStr: '',
                longFormDraftContext: '',
                editScope: 'full',
                sectionInfo: null,
                getCurrentPendingItems: vi.fn(),
            }),
        }));
        const finalGeneration = vi.fn();
        vi.doMock('../src/lib/chat-edit/legacyFinalGeneration', () => ({
            runLegacyFinalGeneration: finalGeneration,
        }));

        const { runLegacyAfterLoopResponse } = await import('../src/lib/chat-edit/legacyAfterLoopResponse');
        const result = await runLegacyAfterLoopResponse(makeAfterLoopParams());

        expect(result).toBe('returned');
        expect(finalGeneration).not.toHaveBeenCalled();
    });

    it('sends cumulative planner ops without invoking final generation', async () => {
        vi.doMock('../src/lib/chat-edit/legacyPostLoopPreparation', () => ({
            prepareLegacyPostLoopState: vi.fn().mockResolvedValue({
                shouldReturn: false,
                webContext: 'web',
                toolContextStr: 'tools',
                longFormDraftContext: '',
                editScope: 'full',
                sectionInfo: null,
                getCurrentPendingItems: vi.fn(),
            }),
        }));
        const finalGeneration = vi.fn();
        vi.doMock('../src/lib/chat-edit/legacyFinalGeneration', () => ({
            runLegacyFinalGeneration: finalGeneration,
        }));

        const send = vi.fn().mockResolvedValue(undefined);
        const params = makeAfterLoopParams({
            send,
            cumulativePlannerOps: [{ op: 'modify', index: 0, block: { type: 'Paragraph', content: [] } }],
        });
        const { runLegacyAfterLoopResponse } = await import('../src/lib/chat-edit/legacyAfterLoopResponse');
        const result = await runLegacyAfterLoopResponse(params);

        expect(result).toBe('returned');
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            ops: params.cumulativePlannerOps,
            selected_skill: 'Planificador_Incremental',
        }));
        expect(finalGeneration).not.toHaveBeenCalled();
    });
});

function makeAfterLoopParams(overrides: Record<string, unknown> = {}) {
    return {
        disableEnrichment: false,
        webContext: '',
        hasDocument: true,
        toolContextStr: '',
        intentMessage: 'Edita',
        blocks: [{ type: 'Paragraph', content: [{ text: 'Texto' }] }],
        aiLongFormPlan: null,
        docTitle: 'Doc',
        send: vi.fn().mockResolvedValue(undefined),
        providerGenerationConfig: {},
        longFormDraftContext: '',
        toolExecutionRecords: [],
        referenceCount: 0,
        fetchedReferenceEndIndex: 0,
        referenceCorrectionRequested: false,
        referenceCorrectionResult: null,
        correctInTextCitationRequested: false,
        citationCorrectionResult: null,
        auditInTextCitationRequested: false,
        citationAuditResult: null,
        chain: { steps: [] },
        sectionInfo: null,
        editScope: 'full',
        parentheticalCitationResult: null,
        furSummary: null,
        info: vi.fn(),
        warn: vi.fn(),
        cumulativePlannerOps: [],
        skillContext: '',
        message: 'Edita',
        solvingComment: null,
        relatedComments: [],
        provider: 'gemini-api',
        complexity: 'simple',
        verifyContext: '',
        doiContext: '',
        longFormContext: '',
        effectiveMessage: 'Edita',
        selectionContext: undefined,
        focalIndices: new Set<number>(),
        documentToolContext: '',
        referenceContentContext: '',
        reviewOnly: false,
        planOnly: false,
        loopExitReason: null,
        executedToolNames: [],
        recentHistory: [],
        chatImages: [],
        claudeCodeSessionId: undefined,
        codexSessionId: undefined,
        codexTextVerbosity: undefined,
        taskType: 'edit',
        sessionId: undefined,
        callModelForSummary: vi.fn(),
        streaming: true,
        jsonrepair: vi.fn((input: string) => input),
        ...overrides,
    } as any;
}
