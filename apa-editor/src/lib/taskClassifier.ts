/**
 * taskClassifier.ts
 * Genera los pasos visibles del plan de ejecución.
 * La clasificación de intención queda en manos del AI.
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

/** El AI decide qué tipo de tarea es — siempre retorna generic */
export function classifyTaskType(
    _message: string,
    _editScope: EditScope,
    _hasWebContext: boolean,
    hasDocument: boolean,
): TaskType {
    return hasDocument ? 'simple_edit' : 'general_query';
}

/** Determina el número máximo de loops del agente */
export function classifyTaskComplexity(
    _message: string,
    _hasDocument: boolean,
    _editScope: EditScope,
    hasLongFormPlan: boolean,
    skillMaxLoops?: number,
    blockCount?: number,
): { complexity: TaskComplexity; maxLoops: number } {
    if (hasLongFormPlan) return { complexity: 'complex', maxLoops: 4 };
    // Documentos grandes necesitan más rondas de lectura antes de poder editar
    const baseLoops = skillMaxLoops ?? 3;
    const extraForLargeDoc = blockCount && blockCount > 40 ? 2 : 0;
    const maxLoops = Math.min(6, baseLoops + extraForLargeDoc);
    const complexity: TaskComplexity = maxLoops >= 5 ? 'complex' : 'moderate';
    return { complexity, maxLoops };
}

/** Genera los pasos visibles del plan de ejecución para el usuario */
export function buildVisibleTaskSteps(
    _taskType: TaskType,
    _complexity: TaskComplexity,
    plannedToolNames: string[],
    selectedSkills: string[],
    _editScope: EditScope,
    hasDocument: boolean,
): string[] {
    const steps: string[] = [];

    steps.push(`Analizar la petición y el alcance del documento`);

    if (selectedSkills.length > 0) {
        steps.push(`Activar ${selectedSkills.slice(0, 2).join(' + ')}`);
    }

    for (const tool of plannedToolNames) {
        if (tool === 'web_search') steps.push(`Buscar información en internet`);
        else if (tool === 'verify_links') steps.push(`Verificar estado HTTP de los enlaces`);
        else if (tool === 'resolve_doi') steps.push(`Resolver metadatos DOI vía Crossref`);
        else if (tool === 'correct_in_text_citations') steps.push(`Revisar y corregir citas intratextuales`);
        else if (tool === 'audit_in_text_citations') steps.push(`Auditar consistencia de citas`);
        else if (tool === 'correct_references') steps.push(`Corregir lista de referencias bibliográficas`);
        else if (tool === 'plan_long_form_writing') steps.push(`Planificar escritura por secciones (subagentes)`);
        else if (tool.startsWith('skill_')) steps.push(`Cargar instrucciones especializadas: ${tool.replace('skill_', '')}`);
    }

    if (hasDocument) {
        steps.push(`Aplicar cambios al documento`);
    } else {
        steps.push(`Responder a la consulta`);
    }

    steps.push(`Verificar bloques generados`);

    return steps;
}
