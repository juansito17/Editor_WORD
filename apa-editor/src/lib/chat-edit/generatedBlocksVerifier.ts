import type { EditScope } from '@/lib/prompts';

const VALID_APA_BLOCK_TYPES = new Set([
    'TitlePage', 'Title', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5',
    'Paragraph', 'Abstract', 'BlockQuote', 'Table', 'Figure', 'Equation', 'Reference', 'ListItem',
    'HeaderImage',   // imagen en encabezado de todas las páginas
    'chart-request', // bloque transitorio: el frontend lo convierte en Figure vía /api/generate-chart
]);

export function verifyGeneratedBlocks(
    originalBlocks: any[],
    finalBlocks: any[],
    editScope: EditScope,
    ops: any[] | null,
    options?: {
        attachedImageCount?: number;
        evidenceText?: string;
    },
): { passed: boolean; checks: { name: string; result: 'ok' | 'warning' | 'fail'; detail: string }[]; corrections: string[] } {
    const checks: { name: string; result: 'ok' | 'warning' | 'fail'; detail: string }[] = [];
    const corrections: string[] = [];

    // 1. Sanidad de conteo de bloques
    if (originalBlocks.length > 0 && editScope === 'full' && finalBlocks.length < originalBlocks.length * 0.5) {
        checks.push({ name: 'Conteo de bloques', result: 'warning', detail: `Se generaron ${finalBlocks.length} bloques vs ${originalBlocks.length} originales (posible pérdida)` });
    } else {
        checks.push({ name: 'Conteo de bloques', result: 'ok', detail: `${finalBlocks.length} bloques generados` });
    }

    // 2. Integridad de sección References
    if (editScope === 'references') {
        const refCount = finalBlocks.filter((b: any) => b.type === 'Reference').length;
        if (refCount === 0) {
            checks.push({ name: 'Sección References', result: 'fail', detail: 'No se encontraron bloques Reference en la sección de referencias' });
        } else {
            checks.push({ name: 'Sección References', result: 'ok', detail: `${refCount} referencias en la lista` });
        }
    }

    // 3. Tipos de bloque APA válidos
    const invalidBlocks = finalBlocks.filter((b: any) => b.type && !VALID_APA_BLOCK_TYPES.has(b.type));
    if (invalidBlocks.length > 0) {
        checks.push({ name: 'Tipos de bloque', result: 'warning', detail: `Tipos no reconocidos: ${invalidBlocks.map((b: any) => b.type).join(', ')}` });
    } else {
        checks.push({ name: 'Tipos de bloque', result: 'ok', detail: 'Todos los tipos son APA válidos' });
    }

    // 4. Bloques sin tipo
    const nullTypeBlocks = finalBlocks.filter((b: any) => !b.type);
    if (nullTypeBlocks.length > 0) {
        checks.push({ name: 'Bloques sin tipo', result: 'warning', detail: `${nullTypeBlocks.length} bloque(s) sin type` });
        corrections.push(`${nullTypeBlocks.length} bloque(s) sin tipo requieren revisión`);
    }

    // 5. Índices de ops dentro de rango
    if (ops && ops.length > 0 && originalBlocks.length > 0) {
        const outOfRange = ops.filter((op: any) => {
            if (typeof op.index === 'number' && (op.op === 'modify' || op.op === 'delete')) {
                return op.index >= originalBlocks.length || op.index < 0;
            }
            return false;
        });
        if (outOfRange.length > 0) {
            checks.push({ name: 'Índices de operaciones', result: 'warning', detail: `${outOfRange.length} op(s) con índice fuera de rango` });
        } else {
            checks.push({ name: 'Índices de operaciones', result: 'ok', detail: 'Todos los índices dentro de rango' });
        }
    }

    const attachedImageCount = Math.max(0, Number(options?.attachedImageCount ?? 0));
    if (attachedImageCount > 0) {
        const resolvedImageBlocks = finalBlocks.filter((block: any) =>
            (block?.type === 'Figure' || block?.type === 'HeaderImage')
            && typeof block?.metadata?.src === 'string'
            && block.metadata.src.startsWith('data:')
        );
        if (resolvedImageBlocks.length === 0) {
            checks.push({
                name: 'Imagen adjunta',
                result: 'warning',
                detail: 'No se encontró Figure/HeaderImage con imagen adjunta resuelta',
            });
        } else {
            checks.push({
                name: 'Imagen adjunta',
                result: 'ok',
                detail: `${resolvedImageBlocks.length} bloque(s) de imagen con src resuelto`,
            });
        }
    }

    const originalReferenceCount = originalBlocks.filter((block: any) => block?.type === 'Reference').length;
    const finalReferenceCount = finalBlocks.filter((block: any) => block?.type === 'Reference').length;
    if (finalReferenceCount > originalReferenceCount) {
        const evidenceText = String(options?.evidenceText ?? '').trim();
        if (evidenceText.length === 0) {
            checks.push({
                name: 'Referencias nuevas',
                result: 'warning',
                detail: `${finalReferenceCount - originalReferenceCount} referencia(s) nueva(s) sin evidencia externa registrada`,
            });
        } else {
            checks.push({
                name: 'Referencias nuevas',
                result: 'ok',
                detail: `${finalReferenceCount - originalReferenceCount} referencia(s) nueva(s) con contexto de evidencia`,
            });
        }
    }

    const passed = checks.every(c => c.result === 'ok');
    return { passed, checks, corrections };
}

export const verifyGeneratedBlocksForTest = verifyGeneratedBlocks;
