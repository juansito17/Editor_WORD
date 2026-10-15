import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import path from 'path';
import { readJsonBodyWithLimit, RequestBodyTooLargeError } from '@/lib/requestLimits';
import { ChartBusyError, pythonEnvironment, withChartSlot } from '@/lib/chartProcess';
import { apiRoute } from '@/lib/auth/apiRoute';

const PYTHON_TIMEOUT_MS = 30_000;
const PYTHON_SCRIPT = path.join(process.cwd(), 'src', 'lib', 'chart_generator.py');
const MAX_CHART_REQUEST_BYTES = 2 * 1024 * 1024;
const MAX_CHART_OUTPUT_BYTES = 15 * 1024 * 1024;
/** chart_type de diagram_renderer.py: no llevan "data". */
const DIAGRAM_CHART_TYPES = ['diagram', 'flowchart', 'state', 'class', 'er', 'sequence', 'usecase', 'tree', 'mindmap', 'timeline', 'gantt'];

function runPython(specJson: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const proc = spawn('python', [PYTHON_SCRIPT], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            // Only what Python needs: the server's API keys and DATABASE_URL stay out of the child.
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

async function handlePOST(req: Request) {
    let spec: Record<string, unknown>;
    try {
        spec = await readJsonBodyWithLimit<Record<string, unknown>>(req, MAX_CHART_REQUEST_BYTES);
    } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
            return NextResponse.json({ error: 'La solicitud de gráfica excede el límite permitido' }, { status: 413 });
        }
        return NextResponse.json({ error: 'JSON inválido en el cuerpo de la solicitud' }, { status: 400 });
    }

    // dual_axis usa {left, right}, forest_plot usa {data:{studies,...}}, subplots usa {panels};
    // los diagramas traen su propia estructura (nodes, classes, entities, tasks…).
    const datalessTypes = ['dual_axis', 'forest_plot', 'subplots', ...DIAGRAM_CHART_TYPES];
    if (!spec.chart_type || (!spec.data && !datalessTypes.includes(spec.chart_type as string))) {
        return NextResponse.json(
            { error: 'Los campos "chart_type" y "data" son requeridos' },
            { status: 400 }
        );
    }

    try {
        const base64Png = await withChartSlot(() => runPython(JSON.stringify(spec)));
        return NextResponse.json({
            src: `data:image/png;base64,${base64Png}`,
            title: spec.title ?? '',
            note: spec.note ?? null,
        });
    } catch (err: unknown) {
        if (err instanceof ChartBusyError) return NextResponse.json({ error: err.message }, { status: 429 });
        const message = err instanceof Error ? err.message : 'Error desconocido al generar la gráfica';
        const isPythonMissing = message.includes('Python no está instalado') || message.includes('matplotlib');
        const isTimeout = message.includes('tardó demasiado');
        const status = isPythonMissing ? 503 : isTimeout ? 504 : 500;
        return NextResponse.json({ error: message }, { status });
    }
}

export const POST = apiRoute(handlePOST);
