import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT = path.join(process.cwd(), 'src', 'lib', 'chart_generator.py');
const SKILL = path.join(process.cwd(), 'src', 'skills', 'Generador_de_Graficas.md');
const hasMatplotlib = spawnSync('python', ['-c', 'import matplotlib, numpy'], { windowsHide: true }).status === 0;

function render(spec: object): { ok: boolean; png: Buffer; error: string } {
    const result = spawnSync('python', [SCRIPT], {
        input: JSON.stringify(spec), windowsHide: true, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 60_000,
    });
    return { ok: result.status === 0, png: Buffer.from(result.stdout.toString().trim(), 'base64'), error: result.stderr.toString() };
}

/** Every diagram example the model is taught in the chart skill. */
function skillExamples(): Array<{ chartType: string; spec: Record<string, unknown> }> {
    const markdown = fs.readFileSync(SKILL, 'utf8');
    const section = markdown.slice(markdown.indexOf('## Diagramas'), markdown.indexOf('## Gráficas de datos: guía'));
    return [...section.matchAll(/```json\r?\n([\s\S]*?)```/g)].map(([, json]) => {
        const parsed = JSON.parse(json);
        const spec = parsed.type === 'chart-request' ? parsed.spec : parsed;
        return { chartType: spec.chart_type, spec };
    });
}

describe.skipIf(!hasMatplotlib)('diagram renderer', () => {
    const examples = skillExamples();

    it('documents every diagram type in the chart skill', () => {
        const documented = new Set(examples.map(example => example.chartType));
        for (const type of ['diagram', 'sequence', 'class', 'er', 'state', 'usecase', 'tree', 'timeline', 'gantt']) expect(documented).toContain(type);
    });

    it.each(skillExamples().map(example => [example.chartType, example.spec] as const))('renders the %s example of the skill', (_type, spec) => {
        for (const style of ['srs', 'apa']) {
            const result = render({ ...spec, style, dpi: 120 });
            expect(result.error).toBe('');
            expect(result.ok).toBe(true);
            expect(result.png.subarray(1, 4).toString('ascii')).toBe('PNG');
        }
    }, 120_000);

    it('renders a mind map and every node shape', () => {
        const shapes = ['box', 'rounded', 'round', 'diamond', 'ellipse', 'circle', 'cylinder', 'queue', 'document', 'note', 'parallelogram',
            'hexagon', 'subroutine', 'component', 'node', 'package', 'cloud', 'actor', 'external', 'start', 'end'];
        const flow = render({ chart_type: 'flowchart', dpi: 120, nodes: shapes.map(shape => ({ id: shape, label: shape, shape })),
            edges: shapes.slice(1).map((shape, i) => ({ from: shapes[i], to: shape })) });
        expect(flow.error).toBe('');
        const mind = render({ chart_type: 'mindmap', dpi: 120, root: { label: 'Tema', children: [{ label: 'A', children: [{ label: 'A1' }] }, { label: 'B' }, { label: 'C' }] } });
        expect(mind.error).toBe('');
    }, 120_000);

    it('explains what to fix when a spec is wrong', () => {
        expect(render({ chart_type: 'flowchart', nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'z' }] }).error).toContain('usa "z", que no está definido');
        expect(render({ chart_type: 'flowchart', nodes: [{ id: 'a', shape: 'estrella' }] }).error).toContain('shape "estrella" no soportado');
        expect(render({ chart_type: 'class', classes: [{ id: 'a' }], relations: [{ from: 'a', to: 'a', type: 'hereda' }] }).error).toContain('type "hereda" no soportado');
        expect(render({ chart_type: 'er', entities: [{ id: 'a' }, { id: 'b' }], relationships: [{ from: 'a', to: 'b', cardinality: 'muchos' }] }).error).toContain('cardinality');
        expect(render({ chart_type: 'sequence', participants: ['a'], messages: [{ from: 'a', to: 'b' }] }).error).toContain('"b", que no está en "participants"');
        expect(render({ chart_type: 'gantt', tasks: [{ label: 'x', start: 'mañana' }] }).error).toContain('AAAA-MM-DD');
        expect(render({ chart_type: 'tree', nodes: [{ id: 'a' }, { id: 'b' }] }).error).toContain('exactamente una raíz');
    }, 120_000);
});
