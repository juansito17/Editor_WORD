import { jsonrepair } from 'jsonrepair';

import { warn } from '@/lib/logger';
import { extractJsonObject, robustJsonParse, sanitizeJsonControlChars } from '@/lib/jsonUtils';
import { PLANNER_RECONCILIATION_TIMEOUT_MS } from '@/lib/chat-edit/plannerRuntimeUtils';

export async function buildNoToolsRetryHintWithAi(params: {
    message: string;
    hasDocument: boolean;
    blockCount?: number;
    availableToolNames: Set<string>;
    callModel: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>;
}): Promise<string | null> {
    const canReadDocument = params.hasDocument && (
        params.availableToolNames.has('read_blocks')
        || params.availableToolNames.has('search_document')
        || params.availableToolNames.has('grep_search')
    );
    const canSearchWeb = params.availableToolNames.has('web_search');
    if (!canReadDocument && !canSearchWeb) return null;

    const systemPrompt = [
        'Eres un validador de recuperacion para un planner que devolvio cero herramientas.',
        'Debes decidir si conviene reintentar el planner con un recordatorio sobre lectura del documento, busqueda web o ambos.',
        'Razona por intencion del usuario y suficiencia del plan, no por palabras sueltas.',
        'REGLA CLAVE: Si el documento tiene mas de 60 bloques, el editor principal solo recibe un indice resumido (TOC) y NO puede ver el contenido real de los bloques. En ese caso, si el usuario pide cualquier edicion, el planner DEBE incluir herramientas de lectura (grep_search, search_document o read_blocks). Siempre elige retry:true y needDocumentRead:true en ese escenario.',
        'Devuelve exclusivamente JSON valido con esta forma: {"retry":true|false,"needDocumentRead":true|false,"needWebSearch":true|false}.',
    ].join(' ');
    const prompt = [
        `Mensaje del usuario: ${JSON.stringify(params.message)}`,
        `Hay documento disponible: ${params.hasDocument ? 'si' : 'no'}`,
        `Cantidad de bloques: ${params.blockCount ?? 'desconocida'}${params.blockCount && params.blockCount > 60 ? ' (MODO LAZY - el editor solo ve un indice TOC, no el contenido real)' : ''}`,
        `Herramientas disponibles: ${JSON.stringify(Array.from(params.availableToolNames).sort())}`,
        'El planner devolvio []. Decide si un reintento con recordatorio seria util.',
    ].join('\n');

    try {
        const raw = await params.callModel(systemPrompt, prompt, AbortSignal.timeout(PLANNER_RECONCILIATION_TIMEOUT_MS));
        const parsed = robustJsonParse(
            extractJsonObject(sanitizeJsonControlChars(raw)),
            jsonrepair,
        ) as { retry?: boolean; needDocumentRead?: boolean; needWebSearch?: boolean } | null;
        if (!parsed?.retry) return null;

        const hintParts: string[] = [];
        if (parsed.needWebSearch && canSearchWeb) {
            hintParts.push('incluye `web_search` si necesitas verificar datos externos, URLs o destinos fuera del documento');
        }
        if (parsed.needDocumentRead && canReadDocument) {
            hintParts.push('incluye `read_blocks`, `search_document` o `grep_search` si necesitas inspeccionar el contenido real del documento');
        }
        if (hintParts.length === 0) return null;

        return `\n\n[HINT PLANNER: No devuelvas [] si todavia falta evidencia para completar la tarea; ${hintParts.join(' y ')}.]`;
    } catch (error) {
        warn('buildNoToolsRetryHintWithAi failed, skipping planner retry hint:', error);
        return null;
    }
}
