import type { CitationStyle } from '@/lib/citationStyle';

export function resolveCodexToken(bodyCodexToken: unknown): string | undefined {
    // El token enviado por la UI es un override manual. Si está vacío, el
    // proveedor debe resolver la sesión local de ~/.codex/auth.json; no
    // convertir OPENAI_CODEX_TOKEN en override porque podría ser antiguo.
    return typeof bodyCodexToken === 'string' ? bodyCodexToken.trim() || undefined : undefined;
}

export function resolveGithubToken(requestGithubToken: unknown): string | undefined {
    return (typeof requestGithubToken === 'string' ? requestGithubToken.trim() : '')
        || process.env.COPILOT_GITHUB_TOKEN?.trim()
        || process.env.GH_TOKEN?.trim()
        || process.env.GITHUB_TOKEN?.trim()
        || process.env.GITHUB_PAT?.trim()
        || undefined;
}

export function buildApprovedPlanInstruction(params: {
    requestedChatMode: 'plan' | 'edit';
    approvedPlan: unknown;
}): string {
    const approvedPlanPayload = params.approvedPlan && typeof params.approvedPlan === 'object'
        ? {
            originalRequest: typeof (params.approvedPlan as { originalRequest?: unknown }).originalRequest === 'string'
                ? (params.approvedPlan as { originalRequest: string }).originalRequest.trim()
                : '',
            planText: typeof (params.approvedPlan as { planText?: unknown }).planText === 'string'
                ? (params.approvedPlan as { planText: string }).planText.trim()
                : '',
        }
        : null;

    if (params.requestedChatMode !== 'edit' || !approvedPlanPayload?.planText) return '';

    return [
        'EJECUCION DE PLAN APROBADO POR EL USUARIO.',
        'No vuelvas a planificar ni pidas aprobacion de nuevo. Ejecuta el plan aprobado usando herramientas de edicion del documento.',
        'Antes de cerrar, verifica el resultado contra el plan aprobado. El cierre visible debe incluir una seccion breve titulada "**Cumplimiento del plan aprobado**" con:',
        '- Ubicacion final de la insercion o cambios principales.',
        '- Elementos del plan que quedaron aplicados.',
        '- Referencias/citas agregadas o actualizadas.',
        '- Diferencias frente al plan aprobado, si las hubo. Si no hubo diferencias relevantes, dilo explicitamente.',
        '- Pendientes o puntos no verificables, si existen. Si todo quedo verificado, dilo explicitamente.',
        'No afirmes cumplimiento total si no verificaste los bloques relevantes despues de editar. Usa herramientas de lectura/busqueda del documento para comprobar estructura, tablas, totales, citas y referencias cuando el plan lo requiera.',
        approvedPlanPayload.originalRequest ? `\nSolicitud original:\n${approvedPlanPayload.originalRequest}` : '',
        `\nPlan aprobado:\n${approvedPlanPayload.planText}`,
    ].filter(Boolean).join('\n');
}

export function buildChatImageNote(chatImages: unknown, _citationStyle?: CitationStyle): string {
    if (!Array.isArray(chatImages) || chatImages.length === 0) return '';
    return `\n[El usuario ha adjuntado ${chatImages.length} imagen${chatImages.length > 1 ? 'es' : ''}. Analizalas visualmente y responde en base a su contenido. Para insertar la imagen en el CUERPO del documento, crea un bloque Figure con src: "__ATTACHED_IMAGE_0__". Para insertar la imagen en el ENCABEZADO de todas las paginas (si el usuario pide logo en encabezado, header, membrete o en todas las paginas), crea un bloque HeaderImage con src: "__ATTACHED_IMAGE_0__". El servidor reemplaza automaticamente ese token por el base64 real. NO usa Generador_de_Graficas para insertar imagenes adjuntas. Si la imagen necesita leyenda o nota, decide sus cadenas visibles y decláralas literalmente en metadata.presentation.caption y metadata.presentation.note; no agregues título, número, etiqueta ni nota por defecto. Ejemplo Figure->{"type":"Figure","metadata":{"src":"__ATTACHED_IMAGE_0__","presentation":{"caption":{"label":"…","number":"auto","title":"…"},"note":{"label":"…","text":"…"}}}} | HeaderImage->{"type":"HeaderImage","metadata":{"src":"__ATTACHED_IMAGE_0__","width":90}}]`;
}

export function normalizeCodexNativeWebSearchOptions(params: {
    enabled: unknown;
    mode: unknown;
    allowedDomains: unknown;
    contextSize: unknown;
}): {
    codexNativeWebSearchEnabled: boolean;
    codexNativeWebSearchMode: 'cached' | 'live';
    codexNativeWebSearchAllowedDomains?: string[];
    codexNativeWebSearchContextSize?: 'low' | 'medium' | 'high';
} {
    return {
        codexNativeWebSearchEnabled: Boolean(params.enabled),
        codexNativeWebSearchMode: params.mode === 'live' ? 'live' : 'cached',
        codexNativeWebSearchAllowedDomains: Array.isArray(params.allowedDomains)
            ? params.allowedDomains.filter((item: unknown): item is string => typeof item === 'string')
            : undefined,
        codexNativeWebSearchContextSize: (
            params.contextSize === 'low'
            || params.contextSize === 'medium'
            || params.contextSize === 'high'
        ) ? params.contextSize : undefined,
    };
}

export function buildFocalIndices(params: {
    selectionContext: unknown;
    solvingComment: unknown;
}): Set<number> {
    return new Set<number>([
        ...(((params.selectionContext as { blockIndices?: number[] } | null)?.blockIndices) ?? []),
        ...(((params.solvingComment as { blockIndices?: number[] } | null)?.blockIndices) ?? []),
    ]);
}
