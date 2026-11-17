import { describe, expect, it } from 'vitest';
import { renderChartRequestBlocks } from '../src/lib/chartRendering';
import { createSingleLoopToolDispatcher } from '../src/lib/chat-edit/singleLoopToolHandlers';
import { runSkillTool } from '../src/lib/chat-edit/workflowTools';
import { loadSkills } from '../src/lib/skills';
import { buildCompressedDocumentContext } from '../src/lib/prompts';
import { sanitizeBlockSrcsForAI } from '../src/lib/chat-edit/blockImageTokens';
import { compactAgentMessages } from '../src/lib/chat-edit/contextCompaction';
import { createResearchLedger } from '../src/lib/chat-edit/researchLedger';
import { resultLooksLikeToolError } from '../src/lib/chat-edit/toolStepPresentation';
import { isStreamAbortError } from '../src/lib/chat-edit/routeHttpUtils';
import type { LLMMessage } from '../src/lib/llm';

const png = 'data:image/png;base64,iVBORw0KGgo=';
const flowSpec = { chart_type: 'flowchart', title: 'Flujo', nodes: [{ id: 'a', label: 'A' }], edges: [] };

describe('chart-request rendering during the turn', () => {
    it('turns a chart-request into a Figure that keeps its id and spec', async () => {
        const blocks = [{ type: 'Paragraph', content: 'x' }, { type: 'chart-request', id: 'c1', spec: flowSpec, metadata: { presentation: { caption: { title: 'Flujo' } } } }];
        const result = await renderChartRequestBlocks(blocks, 'apa', async spec => {
            expect(spec.style).toBe('apa');
            return png;
        });
        expect(result.failed).toBe(0);
        expect(result.blocks[1]).toMatchObject({ type: 'Figure', id: 'c1', metadata: { src: png, chartSpec: flowSpec, presentation: { caption: { title: 'Flujo' } } } });
        expect(result.report[0]).toContain('[1] #c1 "Flujo": generada (flowchart)');
    });

    it('drops the hidden text a chart-request carries, generated or failed', async () => {
        const blocks = [{ type: 'chart-request', id: 'c1', text: 'Descripción que nunca se muestra.', spec: flowSpec }];
        const generated = await renderChartRequestBlocks(blocks, 'apa', async () => png);
        expect(generated.blocks[0]).not.toHaveProperty('text');
        const failed = await renderChartRequestBlocks(blocks, 'apa', async () => { throw new Error('ValueError: x'); });
        expect(failed.blocks[0]).not.toHaveProperty('text');
    });

    it('reports the last line of a renderer error and keeps the spec for a retry', async () => {
        const blocks = [{ type: 'chart-request', id: 'c1', spec: flowSpec }];
        const result = await renderChartRequestBlocks(blocks, 'apa', async () => {
            throw new Error('Traceback (most recent call last):\n  File "x"\nValueError: máximo 80 nodos; divide el diagrama');
        });
        expect(result.failed).toBe(1);
        expect(result.report[0]).toContain('FALLÓ — ValueError: máximo 80 nodos; divide el diagrama');
        expect(result.blocks[0]).toMatchObject({ type: 'Figure', id: 'c1', metadata: { src: null, chartSpec: flowSpec } });
    });

    it('rejects a spec without chart_type before running Python', async () => {
        const result = await renderChartRequestBlocks([{ type: 'chart-request', spec: { title: 'x' } }], 'apa', async () => {
            throw new Error('no debería ejecutarse');
        });
        expect(result.report[0]).toContain('"chart_type" y "data" son requeridos');
    });

    it('edit_document returns the chart outcome to the agent', async () => {
        let blocks: any[] = [{ type: 'Paragraph', id: 'p1', content: 'Arquitectura' }];
        const dispatch = createSingleLoopToolDispatcher({
            getBlocks: () => blocks,
            setBlocks: next => { blocks = next; },
            markModified: () => {},
            setFurSummary: () => {},
            providerInput: {},
            intentMessage: 'agrega un diagrama',
            originalMessage: 'agrega un diagrama',
            send: async () => {},
            sessionId: undefined,
            effectiveApiKey: undefined,
            disableEnrichment: true,
            referenceContentContext: '',
            citationStyle: 'apa7' as any,
            webSearchPrimaryModel: undefined,
            delegate: async () => '',
            warn: () => {},
            info: () => {},
            renderChart: async () => { throw new Error('ValueError: máximo 80 nodos'); },
        });
        const result = await dispatch({ name: 'edit_document', args: { ops: [{ op: 'insert', afterId: 'p1', block: { type: 'chart-request', spec: flowSpec } }] } });
        expect(result).toContain('GRÁFICAS Y DIAGRAMAS:');
        expect(result).toContain('FALLÓ — ValueError: máximo 80 nodos');
        expect(blocks[1]).toMatchObject({ type: 'Figure', metadata: { src: null, chartSpec: flowSpec } });
    });
});

describe('skill dependencies', () => {
    it('Documentador_de_Proyectos brings the chart schema with it', async () => {
        const documenter = loadSkills().find(skill => skill.metadata.name === 'Documentador_de_Proyectos');
        expect(documenter?.metadata.requires).toEqual(['Generador_de_Graficas']);
        const result = await runSkillTool({ name: 'skill_Documentador_de_Proyectos', args: {} }, async () => {});
        expect(result).toContain('HABILIDAD "Documentador_de_Proyectos"');
        expect(result).toContain('HABILIDAD "Generador_de_Graficas"');
        expect(result).toContain('Corregir un documento existente contra el código');
    });
});

describe('existing image tokens', () => {
    it('numbers images by block index in the prompt, as tools and resolvers do', () => {
        const blocks = [
            { type: 'Paragraph', content: 'a' },
            { type: 'Figure', metadata: { src: png } },
            { type: 'Paragraph', content: 'b' },
            { type: 'Figure', metadata: { src: png } },
        ];
        const context = buildCompressedDocumentContext(blocks, new Set());
        expect(context).toContain('__EXISTING_IMG_1__');
        expect(context).toContain('__EXISTING_IMG_3__');
        expect(context).not.toContain('__EXISTING_IMG_0__');
        const tool = sanitizeBlockSrcsForAI(blocks.map((block, _index) => ({ ...block, _index })));
        expect(tool[3].metadata.src).toBe('__EXISTING_IMG_3__');
    });
});

describe('context compaction', () => {
    const toolTurn = (name: string, result: string): LLMMessage => ({
        role: 'user',
        content: `${name}: ${result.slice(0, 120)}`,
        parts: [{ functionResponse: { name, response: { result } } }],
    });

    it('cuts old tool results but keeps skills and the latest messages whole', () => {
        const big = 'x'.repeat(20_000);
        const messages: LLMMessage[] = [
            { role: 'user', content: 'prompt inicial' },
            toolTurn('skill_Documentador_de_Proyectos', big),
            toolTurn('project_read_file', big),
            toolTurn('project_read_file', big),
            ...Array.from({ length: 6 }, () => toolTurn('project_read_file', 'y'.repeat(2_000))),
        ];
        const removed = compactAgentMessages(messages, 40_000);
        expect(removed).toBeGreaterThan(0);
        const result = (index: number) => (messages[index].parts![0] as any).functionResponse.response.result as string;
        expect(result(1)).toHaveLength(20_000);
        expect(result(2)).toContain('recortado para ahorrar contexto');
        expect(result(9)).toHaveLength(2_000);
    });

    it('does nothing under the budget', () => {
        const messages: LLMMessage[] = [toolTurn('project_read_file', 'z'.repeat(5_000))];
        expect(compactAgentMessages(messages, 100_000)).toBe(0);
    });
});

describe('project reading memory', () => {
    it('remembers files and line ranges already read', () => {
        const ledger = createResearchLedger();
        ledger.recordToolCall('project_read_file', { id: 'p', path: 'src/app.py' }, 'src/app.py\n 1| x\n[Mostradas las líneas 1-400 de 900. Para seguir: start_line=401.]', false);
        ledger.recordToolCall('project_read_file', { id: 'p', path: 'README.md' }, 'README.md\n1| y\n[Fin del archivo: líneas 1-40 de 40.]', false);
        ledger.recordToolCall('project_search', { id: 'p', query: 'def predict' }, 'src/model.py:10', false);
        const memo = ledger.takeMemo();
        expect(memo).toContain('- src/app.py (líneas 1-400 de 900)');
        expect(memo).toContain('- README.md (líneas 1-40 de 40)');
        expect(memo).toContain('"def predict"');
        expect(memo).not.toContain('Búsquedas hechas (0)');
    });
});

describe('error detection', () => {
    it('flags JSON error results as failed tools', () => {
        expect(resultLooksLikeToolError('{"error":"sin acceso"}')).toBe(true);
        expect(resultLooksLikeToolError('{"ok":true}')).toBe(false);
    });

    it('does not mistake a timeout for a user cancellation', () => {
        const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
        expect(isStreamAbortError(timeout)).toBe(false);
        expect(isStreamAbortError(new Error('This operation was aborted'))).toBe(true);
    });
});
