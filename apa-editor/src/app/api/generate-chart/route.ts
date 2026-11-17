import { NextResponse } from 'next/server';
import { readJsonBodyWithLimit, RequestBodyTooLargeError } from '@/lib/requestLimits';
import { ChartBusyError } from '@/lib/chartProcess';
import { apiRoute } from '@/lib/auth/apiRoute';
import { chartSpecProblem, runChartPython } from '@/lib/chartRendering';

const MAX_CHART_REQUEST_BYTES = 2 * 1024 * 1024;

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

    const problem = chartSpecProblem(spec);
    if (problem) {
        return NextResponse.json({ error: problem }, { status: 400 });
    }

    try {
        const base64Png = await runChartPython(JSON.stringify(spec));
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
