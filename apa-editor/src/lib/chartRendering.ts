import { spawn } from 'child_process';
import path from 'path';
import { formatBlockHandle } from '@/lib/blockIds';
import { pythonEnvironment, withChartSlot } from '@/lib/chartProcess';

const PYTHON_TIMEOUT_MS = 30_000;
const PYTHON_SCRIPT = path.join(process.cwd(), 'src', 'lib', 'chart_generator.py');
const MAX_CHART_OUTPUT_BYTES = 15 * 1024 * 1024;
/** chart_type de diagram_renderer.py: no llevan "data". */
export const DIAGRAM_CHART_TYPES = ['diagram', 'flowchart', 'state', 'class', 'er', 'sequence', 'usecase', 'tree', 'mindmap', 'timeline', 'gantt'];
// dual_axis usa {left, right}, forest_plot usa {data:{studies,...}}, subplots usa {panels};
// los diagramas traen su propia estructura (nodes, classes, entities, tasks…).
const DATALESS_CHART_TYPES = ['dual_axis', 'forest_plot', 'subplots', ...DIAGRAM_CHART_TYPES];

/** Returns why a spec cannot be rendered, or null when it has the required fields. */
export function chartSpecProblem(spec: Record<string, unknown> | null | undefined): string | null {
    if (!spec || typeof spec !== 'object') return 'Falta el objeto "spec".';
    if (!spec.chart_type || (!spec.data && !DATALESS_CHART_TYPES.includes(spec.chart_type as string))) {
        return 'Los campos "chart_type" y "data" son requeridos';
    }
    return null;
}

/**
 * Runs chart_generator.py and returns the PNG as base64. Waits for a free render slot and, in the
 * commercial edition, throws ChartBusyError when the account already has a chart rendering.
 */
export function runChartPython(specJson: string): Promise<string> {
    return withChartSlot(() => spawnChartPython(specJson));
}

function spawnChartPython(specJson: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const proc = spawn('python', [PYTHON_SCRIPT], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            // Only what Python needs (UTF-8 output included): the server's API keys and DATABASE_URL stay out of the child.
            env: pythonEnvironment(),
        });

        let stdout = '';
        let stderr = '';

        proc.stdout.on('data', (chunk: Buffer) => {
            if (Buffer.byteLength(stdout) + chunk.byteLength > MAX_CHART_OUTPUT_BYTES) {
                proc.kill();
                reject(new Error('La salida de la gráfica excede el límite permitido.'));
                return;
            }
            stdout += chunk.toString();
        });
        proc.stderr.on('data', (chunk: Buffer) => {
            if (Buffer.byteLength(stderr) < 64 * 1024) stderr += chunk.toString();
        });

        const timer = setTimeout(() => {
            proc.kill();
            reject(new Error(`La generación de la gráfica tardó demasiado (>${PYTHON_TIMEOUT_MS / 1000}s). Simplifica los datos o reduce el tamaño.`));
        }, PYTHON_TIMEOUT_MS);

        proc.on('close', (code: number) => {
            clearTimeout(timer);
            if (code === 0 && stdout.trim()) {
                resolve(stdout.trim());
            } else {
                const errMsg = stderr.trim() || `Python terminó con código ${code}`;
                reject(new Error(errMsg));
            }
        });

        proc.on('error', (err: NodeJS.ErrnoException) => {
            clearTimeout(timer);
            if (err.code === 'ENOENT') {
                reject(new Error(
                    'Python no está instalado o no está en el PATH del sistema. ' +
                    'Instala Python 3.x desde python.org y ejecuta: python -m pip install matplotlib numpy'
                ));
            } else {
                reject(err);
            }
        });

        proc.stdin.write(specJson);
        proc.stdin.end();
    });
}

/** Keeps the last line of a Python traceback, which carries the actual reason. */
function conciseChartError(message: string): string {
    const lines = message.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    return (lines[lines.length - 1] ?? message).slice(0, 400);
}

export type ChartRenderer = (spec: Record<string, unknown>) => Promise<string>;

const renderWithPython: ChartRenderer = async spec => `data:image/png;base64,${await runChartPython(JSON.stringify(spec))}`;

/**
 * Turns every chart-request block into a Figure while the agent is still working, so a
 * failed spec comes back in the tool result and the rendered PNG can be inspected.
 * The block keeps its id; a failure keeps the spec and errorText, as the client does.
 */
export async function renderChartRequestBlocks(
    blocks: any[],
    chartStyle: string,
    render: ChartRenderer = renderWithPython,
): Promise<{ blocks: any[]; report: string[]; failed: number }> {
    if (!blocks.some(block => block?.type === 'chart-request')) return { blocks, report: [], failed: 0 };

    const next = [...blocks];
    const report: string[] = [];
    let failed = 0;
    for (let index = 0; index < next.length; index++) {
        const block = next[index];
        if (block?.type !== 'chart-request') continue;
        // A Figure shows no `text` (caption and note live in metadata), so any text on the request
        // or left over from the Figure it replaces is dropped, as the client does.
        const { type: _type, spec: rawSpec, metadata: rawMetadata, text: _text, ...rest } = block;
        const spec = rawSpec && typeof rawSpec === 'object' && !Array.isArray(rawSpec) ? rawSpec as Record<string, unknown> : null;
        const metadata = rawMetadata && typeof rawMetadata === 'object' && !Array.isArray(rawMetadata) ? rawMetadata : {};
        const presentation = metadata.presentation && typeof metadata.presentation === 'object' && !Array.isArray(metadata.presentation)
            ? metadata.presentation
            : {};
        const title = spec?.title ?? metadata.title ?? '';
        const label = `[${index}]${formatBlockHandle(block) ? ` ${formatBlockHandle(block)}` : ''}${title ? ` "${String(title).slice(0, 80)}"` : ''}`;

        let errorText = chartSpecProblem(spec);
        let src: string | null = null;
        if (!errorText) {
            try {
                src = await render({ style: chartStyle, ...spec });
            } catch (error) {
                errorText = conciseChartError(error instanceof Error ? error.message : String(error));
            }
        }

        if (src) {
            next[index] = {
                ...rest,
                type: 'Figure',
                metadata: { ...metadata, title, src, note: spec?.note ?? metadata.note ?? null, chartSpec: spec },
            };
            report.push(`${label}: generada (${String(spec?.chart_type)}).`);
        } else {
            failed++;
            next[index] = {
                ...rest,
                type: 'Figure',
                metadata: { ...metadata, title, src: null, presentation: { ...presentation, errorText }, chartSpec: spec },
            };
            report.push(`${label}: FALLÓ — ${errorText}`);
        }
    }
    return { blocks: next, report, failed };
}
