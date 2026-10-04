import type { EditScope } from '@/lib/prompts';
import type { TaskType } from '@/lib/taskClassifier';
import { CLASSIFY_SCOPE_TIMEOUT_MS } from '@/lib/chat-edit/plannerRuntimeUtils';

/** Appended to the request in Plan mode: research and propose, never edit. */
export const PLAN_MODE_INSTRUCTION = '[Modo Plan activo: investiga, lee el documento y elabora un plan de edicion accionable para aprobacion. No modifiques el documento ni emitas operaciones de edicion todavia. Cierra preguntando si el usuario aprueba pasar al modo Edit para ejecutar el plan.]';

/**
 * Detecta la sección objetivo del mensaje usando una llamada LLM minimal.
 * Inspirado en la detección semántica de intención de Claude Code.
 *
 * Gate: solo se invoca cuando el mensaje es corto (<350 chars) y el doc tiene >20 bloques.
 * Si la llamada LLM falla o excede el timeout de 2s → fallback a 'full'.
 *
 * @param message Mensaje del usuario
 * @param blockCount Cantidad de bloques del documento actual
 * @param callModel Función para llamar al modelo (ya configurada en el request handler)
 */
export async function classifyEditScopeLLM(
    message: string,
    blockCount: number,
    callModel: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>,
): Promise<EditScope> {
    // Documents with a trivial number of blocks do not need section narrowing.
    if (blockCount <= 20) return 'full';

    const VALID_SCOPES: EditScope[] = ['full', 'references', 'abstract', 'introduction', 'conclusion'];

    const systemPrompt = [
        'Eres un clasificador semantico de alcance editorial.',
        'Responde UNICAMENTE con una de estas palabras: full, references, abstract, introduction, conclusion.',
        '',
        'GUIA PARA CADA SCOPE:',
        '- full: modificaciones en el cuerpo del documento (parrafos, tablas, figuras, titulos, notas al pie, etc.) o en multiples secciones. Es la opcion por defecto — si tienes duda, elige full.',
        '- references: SOLO cuando el usuario pide editar directamente los bloques de la bibliografia final (Reference blocks). Ej: "corrige el formato APA de las referencias", "normaliza los DOIs".',
        '- abstract: SOLO cuando el usuario pide editar especificamente el resumen/abstract del documento.',
        '- introduction: SOLO cuando el usuario pide editar especificamente la introduccion.',
        '- conclusion: SOLO cuando el usuario pide editar especificamente la conclusion.',
        '',
        'EJEMPLOS CLAVE:',
        '"cambia la nota al pie de la tabla" → full (es editar metadata de Table, no la bibliografia)',
        '"en la tabla, reemplaza Elaboracion propia por citas" → full',
        '"corrige las referencias bibliograficas" → references',
        '"arregla el resumen" → abstract',
        'Si el mensaje menciona "tabla", "nota al pie", "Figura", "Heading" o cualquier bloque que no sea Reference/Abstract/Introduccion/Conclusion: elige full.',
        'Las solicitudes de conversion global de estilo bibliografico o formato del documento son full: afectan citas, referencias, headings, tablas, figuras, notas y render/export.',
    ].join('\n');
    const prompt = `Mensaje completo del usuario:\n${message}\n\nCual es el alcance principal de edicion? Responde una sola palabra.`;

    try {
        const result = await callModel(systemPrompt, prompt, AbortSignal.timeout(CLASSIFY_SCOPE_TIMEOUT_MS));
        const clean = result.trim().toLowerCase().replace(/[^a-z]/g, '') as EditScope;
        return VALID_SCOPES.includes(clean) ? clean : 'full';
    } catch {
        return 'full';
    }
}

export async function classifyTaskTypeLLM(
    message: string,
    hasDocument: boolean,
    callModel: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>,
): Promise<TaskType> {
    const VALID_TYPES: TaskType[] = ['simple_edit', 'document_review', 'general_query'];
    const systemPrompt = [
        'Eres un clasificador semantico de intencion para un editor de documentos.',
        'Responde UNICAMENTE con una de estas etiquetas: simple_edit, document_review, general_query.',
        '',
        hasDocument
            ? 'document_review: el usuario quiere leer, evaluar, auditar, analizar, resumir o comparar el documento y recibir un informe, sin pedir que el documento sea modificado.'
            : 'document_review: el usuario pide evaluar un documento existente, pero no hay documento cargado; en ese caso usa general_query.',
        hasDocument
            ? 'simple_edit: el usuario pide cambiar, corregir, reemplazar, agregar, eliminar, reescribir o formatear contenido del documento.'
            : 'simple_edit: el usuario pide crear/redactar un informe, reporte, ensayo, artículo, monografía o documento desde el lienzo en blanco, aunque no use literalmente la palabra "crear".',
        'general_query: el usuario solo quiere una respuesta factual, una explicación o resultados de búsqueda en el chat, sin pedir que se redacte un documento.',
        '',
        hasDocument
            ? 'Si el usuario pide solo un informe o analisis sobre el documento cargado, elige document_review.'
            : 'En un lienzo en blanco, "informe sobre X", "reporte de X" o una petición de investigar y redactar contenido académico es simple_edit: debe producir bloques para el documento, no solo texto de chat.',
        hasDocument
            ? 'Si hay duda entre revisar y editar, elige document_review salvo que haya una orden clara de modificar el documento.'
            : 'Si pide "quién es X" o "qué es X" sin pedir informe/documento, elige general_query.',
    ].join('\n');
    const prompt = `Mensaje completo del usuario:\n${message}\n\nQue tipo de tarea es? Responde una sola etiqueta.`;

    try {
        const result = await callModel(systemPrompt, prompt, AbortSignal.timeout(CLASSIFY_SCOPE_TIMEOUT_MS));
        const clean = result.trim().toLowerCase().replace(/[^a-z_]/g, '') as TaskType;
        // La intención la decide el clasificador LLM. Si su respuesta no es
        // válida o no responde, usamos una salida conservadora sin heurísticas
        // basadas en palabras del mensaje.
        return VALID_TYPES.includes(clean) ? clean : 'general_query';
    } catch {
        return 'general_query';
    }
}

export function resolveChatModeTaskState(params: {
    chatMode?: unknown;
    classifiedTaskType: TaskType;
    intentMessageBase: string;
}): {
    requestedChatMode: 'plan' | 'edit';
    taskType: TaskType;
    reviewOnly: boolean;
    planOnly: boolean;
    intentMessage: string;
} {
    const requestedChatMode = params.chatMode === 'plan' ? 'plan' : 'edit';
    const planOnly = requestedChatMode === 'plan';
    const taskType = planOnly ? 'planning_edit' : params.classifiedTaskType;
    return {
        requestedChatMode,
        planOnly,
        taskType,
        reviewOnly: planOnly || taskType === 'document_review',
        intentMessage: planOnly
            ? `${params.intentMessageBase}\n\n${PLAN_MODE_INSTRUCTION}`
            : params.intentMessageBase,
    };
}
