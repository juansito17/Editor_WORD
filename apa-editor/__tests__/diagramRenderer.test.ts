import { beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const LIB = path.join(process.cwd(), 'src', 'lib');
const SCRIPT = path.join(LIB, 'chart_generator.py');
const SKILL = path.join(process.cwd(), 'src', 'skills', 'Generador_de_Graficas.md');
const hasMatplotlib = spawnSync('python', ['-c', 'import matplotlib, numpy'], { windowsHide: true }).status === 0;

/**
 * Renders many specs in one Python process. Each process loads matplotlib (about a second
 * of CPU); one per spec would compete with the rest of the suite running in parallel.
 * The style setup mirrors chart_generator.main.
 */
const BATCH = `
import sys, json, io
sys.path.insert(0, sys.argv[1])
import chart_generator as cg
from diagram_renderer import DIAGRAM_RENDERERS
import matplotlib.pyplot as plt
results = []
for spec in json.load(sys.stdin):
    try:
        cg.STYLE.clear()
        cg.STYLE.update(cg.resolve_style(spec))
        plt.rcParams['font.family'] = cg.STYLE['font']
        plt.rcParams['font.serif'] = cg.SERIF_FONTS
        plt.rcParams['font.sans-serif'] = cg.SANS_FONTS
        plt.rcParams['font.size'] = cg.STYLE['font_size']
        fig = DIAGRAM_RENDERERS[spec['chart_type']](spec, cg.STYLE, 60)
        buffer = io.BytesIO()
        fig.savefig(buffer, format='png', dpi=60)
        plt.close(fig)
        results.append({'ok': True, 'signature': buffer.getvalue()[1:4].decode('ascii')})
    except Exception as error:
        plt.close('all')
        results.append({'ok': False, 'error': str(error)})
print(json.dumps(results))
`;

function renderBatch(specs: object[]): Array<{ ok: boolean; signature?: string; error?: string }> {
    const result = spawnSync('python', ['-c', BATCH, LIB], {
        input: JSON.stringify(specs), windowsHide: true, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 120_000,
    });
    if (result.status !== 0) throw new Error(result.stderr.toString());
    return JSON.parse(result.stdout.toString());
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

const SHAPES = ['box', 'rounded', 'round', 'diamond', 'ellipse', 'circle', 'cylinder', 'queue', 'document', 'note', 'parallelogram',
    'hexagon', 'subroutine', 'component', 'node', 'package', 'cloud', 'actor', 'external', 'start', 'end'];

const INVALID: Array<[object, string]> = [
    [{ chart_type: 'flowchart', nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'z' }] }, 'usa "z", que no está definido'],
    [{ chart_type: 'flowchart', nodes: [{ id: 'a', shape: 'estrella' }] }, 'shape "estrella" no soportado'],
    [{ chart_type: 'class', classes: [{ id: 'a' }], relations: [{ from: 'a', to: 'a', type: 'hereda' }] }, 'type "hereda" no soportado'],
    [{ chart_type: 'er', entities: [{ id: 'a' }, { id: 'b' }], relationships: [{ from: 'a', to: 'b', cardinality: 'muchos' }] }, 'cardinality'],
    [{ chart_type: 'sequence', participants: ['a'], messages: [{ from: 'a', to: 'b' }] }, '"b", que no está en "participants"'],
    [{ chart_type: 'gantt', tasks: [{ label: 'x', start: 'mañana' }] }, 'AAAA-MM-DD'],
    [{ chart_type: 'tree', nodes: [{ id: 'a' }, { id: 'b' }] }, 'exactamente una raíz'],
];

describe.skipIf(!hasMatplotlib)('diagram renderer', () => {
    const examples = skillExamples();
    const valid = [
        ...examples.flatMap(({ spec }) => ['srs', 'apa'].map(style => ({ ...spec, style }))),
        { chart_type: 'flowchart', nodes: SHAPES.map(shape => ({ id: shape, label: shape, shape })), edges: SHAPES.slice(1).map((shape, i) => ({ from: SHAPES[i], to: shape })) },
        { chart_type: 'mindmap', root: { label: 'Tema', children: [{ label: 'A', children: [{ label: 'A1' }] }, { label: 'B' }, { label: 'C' }] } },
    ];
    let results: ReturnType<typeof renderBatch> = [];
    beforeAll(() => { results = renderBatch([...valid, ...INVALID.map(([spec]) => spec)]); }, 120_000);

    it('documents every diagram type in the chart skill', () => {
        const documented = new Set(examples.map(example => example.chartType));
        for (const type of ['diagram', 'sequence', 'class', 'er', 'state', 'usecase', 'tree', 'timeline', 'gantt']) expect(documented).toContain(type);
    });

    it('renders every skill example in color and grayscale, every node shape and a mind map', () => {
        valid.forEach((spec, i) => expect({ spec: (spec as { chart_type: string }).chart_type, ...results[i] }).toEqual({ spec: (spec as { chart_type: string }).chart_type, ok: true, signature: 'PNG' }));
    });

    it('explains what to fix when a spec is wrong', () => {
        INVALID.forEach(([, message], i) => expect(results[valid.length + i].error).toContain(message));
    });

    it('works end to end through chart_generator.py', () => {
        const result = spawnSync('python', [SCRIPT], {
            input: JSON.stringify({ ...examples[0].spec, dpi: 72 }), windowsHide: true, maxBuffer: 64 * 1024 * 1024,
            env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 60_000,
        });
        expect(result.stderr.toString()).toBe('');
        expect(Buffer.from(result.stdout.toString().trim(), 'base64').subarray(1, 4).toString('ascii')).toBe('PNG');
        const invalid = spawnSync('python', [SCRIPT], { input: JSON.stringify(INVALID[0][0]), windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
        expect(invalid.status).toBe(1);
        expect(invalid.stderr.toString()).toContain(INVALID[0][1]);
    }, 60_000);
});
