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
    [{ chart_type: 'flowchart', direction: 'LR', wrap: 0, nodes: [{ id: 'a' }] }, '"wrap" debe ser un entero positivo'],
];

/**
 * Counts, per spec, the proper crossings between orthogonal connector segments and the
 * collinear overlaps between connectors that share no node.
 */
const CROSSINGS = `
import sys, json, itertools
sys.path.insert(0, sys.argv[1])
import chart_generator as cg
import diagram_renderer as dr
graphs = []
dr.finish = lambda graph, *rest: graphs.append(graph)

def crosses(s, t):
    if abs(s[0][1] - s[1][1]) > 1e-6:
        s, t = t, s
    if abs(s[0][1] - s[1][1]) > 1e-6 or abs(t[0][0] - t[1][0]) > 1e-6:
        return False
    (x0, x1), (y0, y1) = sorted((s[0][0], s[1][0])), sorted((t[0][1], t[1][1]))
    return x0 + 0.02 < t[0][0] < x1 - 0.02 and y0 + 0.02 < s[0][1] < y1 - 0.02

def overlaps(s, t):
    for k in (0, 1):
        if all(abs(p[1 - k] - s[0][1 - k]) < 0.03 for p in (*s, *t)):
            (a0, a1), (b0, b1) = sorted((s[0][k], s[1][k])), sorted((t[0][k], t[1][k]))
            if min(a1, b1) - max(a0, b0) > 0.05:
                return True
    return False

out = []
for spec in json.load(sys.stdin):
    cg.STYLE.clear()
    cg.STYLE.update(cg.resolve_style(spec))
    dr.DIAGRAM_RENDERERS[spec['chart_type']](spec, cg.STYLE, 60)
    crossings = overlap = 0
    for e, f in itertools.combinations(graphs[-1].edges, 2):
        shared = {e['from'], e['to']} & {f['from'], f['to']}
        for s, t in itertools.product(zip(e['points'], e['points'][1:]), zip(f['points'], f['points'][1:])):
            crossings += crosses(s, t)
            overlap += not shared and overlaps(s, t)
    graph = graphs[-1]
    # Connector labels must not touch any box.
    touching = 0
    for edge in graph.edges:
        if not edge.get('label_lines'):
            continue
        x, y, ha = graph.label_position(edge)
        w = graph.metrics.block_width(edge['label_lines'], small=True) + 0.1
        h = len(edge['label_lines']) * graph.metrics.small_line
        left = x if ha == 'left' else x - w if ha == 'right' else x - w / 2
        touching += sum(1 for n in graph.nodes.values() if left < n['x'] + n['w'] / 2 and n['x'] - n['w'] / 2 < left + w
                        and y - h / 2 < n['y'] + n['h'] / 2 and n['y'] - n['h'] / 2 < y + h / 2)
    out.append({'crossings': crossings, 'overlaps': overlap, 'touching': touching})
print(json.dumps(out))
`;

/** Class, flow and state diagrams with long, fan-in and back connectors that have a crossing-free layout. */
const UNTANGLED = [
    {
        chart_type: 'class',
        classes: ['usr', 'cli', 'adm', 'car', 'ped', 'det', 'pro', 'cat', 'pag', 'tar', 'pse', 'fac', 'est'].map(id => ({ id, attributes: ['- campo: string'] })),
        relations: [
            { from: 'cli', to: 'usr', type: 'inheritance' }, { from: 'adm', to: 'usr', type: 'inheritance' },
            { from: 'cli', to: 'car', type: 'composition' }, { from: 'cli', to: 'ped', type: 'association', label: 'realiza' },
            { from: 'ped', to: 'det', type: 'composition' }, { from: 'det', to: 'pro', type: 'association' },
            { from: 'car', to: 'pro', type: 'aggregation' }, { from: 'pro', to: 'cat', type: 'association' },
            { from: 'ped', to: 'pag', type: 'dependency' }, { from: 'tar', to: 'pag', type: 'implementation' },
            { from: 'pse', to: 'pag', type: 'implementation' }, { from: 'ped', to: 'fac', type: 'association' },
            { from: 'ped', to: 'est', type: 'dependency' }, { from: 'adm', to: 'pro', type: 'dependency', label: 'gestiona' },
        ],
    },
    {
        chart_type: 'diagram',
        nodes: ['web', 'mob', 'gw', 'auth', 'ord', 'inv', 'pay', 'db1', 'db2', 'q'].map(id => ({ id })),
        edges: [['web', 'gw'], ['mob', 'gw'], ['gw', 'auth'], ['gw', 'ord'], ['gw', 'inv'], ['ord', 'pay'], ['auth', 'db1'],
            ['ord', 'db2'], ['inv', 'db2'], ['pay', 'q'], ['ord', 'q'], ['inv', 'auth']].map(([from, to]) => ({ from, to })),
    },
    // A long connector with a label beside a box it passes.
    {
        chart_type: 'flowchart',
        nodes: [{ id: 'm', label: 'Consolidar manifiestos' }, { id: 'p', label: 'Preparar y empaquetar' }, { id: 'c', label: 'Clasificar señas aisladas' },
            { id: 't', label: 'Entrenar el traductor' }, { id: 'g', label: 'Generar y evaluar' }],
        edges: [{ from: 'm', to: 'p' }, { from: 'p', to: 'c', label: 'Glosas' }, { from: 'p', to: 't', label: 'Pares continuos' },
            { from: 'c', to: 't', label: 'Encoder opcional', style: 'dashed' }, { from: 't', to: 'g' }],
    },
    // A long linear process: "auto" lays it out in rows read left to right.
    {
        chart_type: 'flowchart',
        nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map(id => ({ id, label: `Paso ${id}`, detail: 'Detalle de la etapa del proceso' })),
        edges: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id, i) => ({ from: id, to: 'bcdefghi'[i] })),
    },
    { chart_type: 'flowchart', direction: 'LR', wrap: 3, nodes: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(id => ({ id })),
        edges: ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ from: id, to: 'bcdefg'[i], label: 'sigue' })) },
    {
        chart_type: 'state', direction: 'LR',
        states: [{ id: 'i', type: 'initial' }, { id: 'b' }, { id: 'r' }, { id: 'c', type: 'choice' }, { id: 'p' }, { id: 'f', type: 'final' }],
        transitions: [['i', 'b'], ['b', 'r'], ['r', 'c'], ['c', 'p'], ['c', 'b'], ['p', 'f']].map(([from, to]) => ({ from, to })),
    },
];

/** Proper crossings between the straight segments a use case diagram draws. */
const USECASE_CROSSINGS = `
import sys, json, itertools
sys.path.insert(0, sys.argv[1])
import chart_generator as cg
import diagram_special as ds
drawn = []
ds.draw_connector = lambda ax, points, *rest, **options: drawn.append(points)

def side(p, q, r):
    return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

def crosses(s, t):
    if any(abs(a[0] - b[0]) < 0.02 and abs(a[1] - b[1]) < 0.02 for a in s for b in t):
        return False
    return side(*s, t[0]) * side(*s, t[1]) < 0 and side(*t, s[0]) * side(*t, s[1]) < 0

out = []
for spec in json.load(sys.stdin):
    drawn.clear()
    cg.STYLE.clear()
    cg.STYLE.update(cg.resolve_style(spec))
    ds.render_usecase(spec, cg.STYLE, 60)
    segments = [list(zip(points, points[1:])) for points in drawn]
    out.append(sum(crosses(s, t) for e, f in itertools.combinations(segments, 2) for s in e for t in f))
print(json.dumps(out))
`;

const USECASES = [
    {
        chart_type: 'usecase', system: 'Tienda',
        actors: ['cli', 'adm', 'inv'],
        usecases: ['reg', 'log', 'bus', 'car', 'pag', 'ver', 'his', 'gp', 'rep', 'cup'],
        links: [['inv', 'bus'], ['inv', 'reg'], ['cli', 'log'], ['cli', 'bus'], ['cli', 'car'], ['cli', 'pag'], ['cli', 'his'],
            ['adm', 'log'], ['adm', 'gp'], ['adm', 'rep']].map(([from, to]) => ({ from, to })).concat([
            { from: 'pag', to: 'ver', type: 'include' }, { from: 'cup', to: 'pag', type: 'extend' }, { from: 'cli', to: 'inv', type: 'generalization' }]),
    },
    {
        chart_type: 'usecase', system: 'Banco',
        actors: [{ id: 'c' }, { id: 'b', side: 'right' }, { id: 'e' }],
        usecases: ['t', 's', 'a', 'v', 'r', 'ab'],
        links: [['c', 't'], ['c', 's'], ['e', 'ab'], ['e', 's'], ['t', 'b'], ['r', 'b'], ['e', 'r']].map(([from, to]) => ({ from, to })).concat(
            [['t', 'a'], ['s', 'a'], ['t', 'v']].map(([from, to]) => ({ from, to, type: 'include' }))),
    },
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

    it('routes layered and use case diagrams without crossing connectors or labels on boxes', () => {
        const result = spawnSync('python', ['-c', CROSSINGS, LIB], {
            input: JSON.stringify(UNTANGLED), windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 60_000,
        });
        expect(result.stderr.toString()).toBe('');
        expect(JSON.parse(result.stdout.toString())).toEqual(UNTANGLED.map(() => ({ crossings: 0, overlaps: 0, touching: 0 })));
        const usecases = spawnSync('python', ['-c', USECASE_CROSSINGS, LIB], {
            input: JSON.stringify(USECASES), windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeout: 60_000,
        });
        expect(usecases.stderr.toString()).toBe('');
        expect(JSON.parse(usecases.stdout.toString())).toEqual(USECASES.map(() => 0));
    }, 60_000);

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
