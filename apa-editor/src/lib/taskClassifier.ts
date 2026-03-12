/**
 * taskClassifier.ts
 * Clasifica la complejidad de una tarea sin llamar a la IA,
 * y genera los pasos visibles del plan de ejecución.
 */

export type TaskComplexity = 'trivial' | 'simple' | 'moderate' | 'complex';
export type EditScope = 'full' | 'references' | 'abstract' | 'introduction' | 'conclusion';
export type TaskType =
    | 'simple_edit'
    | 'format_review'
    | 'citation_review'
    | 'reference_correction'
    | 'research_edit'
    | 'long_form'
    | 'consistency_check'
    | 'translation'
    | 'general_query';

const CITATION_KEYWORDS = ['cita', 'citación', 'citas', 'intext', 'in-text', 'parentétic', 'parenthetical', 'apa', 'formato'];
const REFERENCE_KEYWORDS = ['referencia', 'referencias', 'bibliography', 'doi', 'bibliografía', 'fuente', 'fuentes'];
const RESEARCH_KEYWORDS = ['busca', 'búsqueda', 'buscar', 'internet', 'web', 'investiga', 'autor real', 'verifica url'];
const LONGFORM_KEYWORDS = ['escribe', 'redacta', 'genera', 'crea', 'desarrolla', 'páginas', 'palabras', 'completo', 'completa'];
const CONSISTENCY_KEYWORDS = ['consistencia', 'coherencia', 'contradicción', 'revisar todo', 'audita', 'audit'];
const TRANSLATION_KEYWORDS = ['traduce', 'traducción', 'inglés', 'español', 'translate'];
const FOLLOWUP_KEYWORDS = ['eso', 'ahí', 'allí', 'corrige', 'corrígelo', 'ajusta', 'mejora', 'ok', 'bien', 'perfecto', 'sí'];

function msgContainsAny(msg: string, keywords: string[]): boolean {
    const lower = msg.toLowerCase();
    return keywords.some(k => lower.includes(k));
}

/** Detecta el tipo de tarea a partir del mensaje y contexto */
export function classifyTaskType(
    message: string,
    editScope: EditScope,
    hasWebContext: boolean,
    hasDocument: boolean,
): TaskType {
    if (msgContainsAny(message, TRANSLATION_KEYWORDS)) return 'translation';
    if (msgContainsAny(message, LONGFORM_KEYWORDS) && !hasDocument) return 'long_form';
    if (msgContainsAny(message, CONSISTENCY_KEYWORDS)) return 'consistency_check';
    if (editScope === 'references' || msgContainsAny(message, REFERENCE_KEYWORDS)) return 'reference_correction';
    if (msgContainsAny(message, CITATION_KEYWORDS)) return 'citation_review';
    if (hasWebContext || msgContainsAny(message, RESEARCH_KEYWORDS)) return 'research_edit';
    if (msgContainsAny(message, FOLLOWUP_KEYWORDS) && message.trim().split(' ').length < 6) return 'simple_edit';
    if (!hasDocument) return 'general_query';
    return 'simple_edit';
}

/** Determina la complejidad y el número máximo de loops del agente */
export function classifyTaskComplexity(
    message: string,
    hasDocument: boolean,
    editScope: EditScope,
    hasLongFormPlan: boolean,
    skillMaxLoops?: number,
): { complexity: TaskComplexity; maxLoops: number } {
    if (hasLongFormPlan) return { complexity: 'complex', maxLoops: 4 };

    if (msgContainsAny(message, CONSISTENCY_KEYWORDS)) return { complexity: 'complex', maxLoops: 4 };
    if (msgContainsAny(message, RESEARCH_KEYWORDS)) return { complexity: 'moderate', maxLoops: 2 };
    if (editScope === 'references' || msgContainsAny(message, REFERENCE_KEYWORDS)) return { complexity: 'moderate', maxLoops: 2 };
    if (msgContainsAny(message, CITATION_KEYWORDS)) return { complexity: 'moderate', maxLoops: 2 };

    const words = message.trim().split(/\s+/).length;
    const isShortFollowUp = words < 6 && msgContainsAny(message, FOLLOWUP_KEYWORDS);

    if (isShortFollowUp) return { complexity: 'trivial', maxLoops: 1 };
    if (!hasDocument) return { complexity: 'simple', maxLoops: 1 };

    const resolvedMax = skillMaxLoops ?? 1;
    return { complexity: 'simple', maxLoops: resolvedMax };
}

/** Genera los pasos visibles del plan de ejecución para el usuario */
export function buildVisibleTaskSteps(
    taskType: TaskType,
    complexity: TaskComplexity,
    plannedToolNames: string[],
    selectedSkills: string[],
    editScope: EditScope,
    hasDocument: boolean,
): string[] {
    const steps: string[] = [];
    let i = 1;

    // Paso 1: análisis de la petición
    steps.push(`${i++}. Analizar la petición y el alcance del documento`);
    if (editScope !== 'full') {
        steps[steps.length - 1] += ` (sección: ${editScope})`;
    }

    // Paso 2: skill seleccionada
    if (selectedSkills.length > 0) {
        steps.push(`${i++}. Activar ${selectedSkills.slice(0, 2).join(' + ')}`);
    }

    // Pasos de herramientas
    for (const tool of plannedToolNames) {
        if (tool === 'web_search') steps.push(`${i++}. Buscar información en internet`);
        else if (tool === 'verify_links') steps.push(`${i++}. Verificar estado HTTP de los enlaces`);
        else if (tool === 'resolve_doi') steps.push(`${i++}. Resolver metadatos DOI vía Crossref`);
        else if (tool === 'correct_in_text_citations') steps.push(`${i++}. Revisar y corregir citas intratextuales`);
        else if (tool === 'audit_in_text_citations') steps.push(`${i++}. Auditar consistencia de citas`);
        else if (tool === 'correct_references') steps.push(`${i++}. Corregir lista de referencias bibliográficas`);
        else if (tool === 'plan_long_form_writing') steps.push(`${i++}. Planificar escritura por secciones (subagentes)`);
        else if (tool.startsWith('skill_')) steps.push(`${i++}. Cargar instrucciones especializadas: ${tool.replace('skill_', '')}`);
    }

    // Paso de redacción/respuesta
    if (taskType === 'general_query') {
        steps.push(`${i++}. Responder a la consulta`);
    } else if (taskType === 'long_form') {
        steps.push(`${i++}. Generar documento completo con bloques APA`);
    } else if (hasDocument) {
        steps.push(`${i++}. Aplicar cambios al documento`);
    }

    // Paso de verificación siempre al final
    steps.push(`${i++}. Verificar bloques generados`);

    return steps;
}
