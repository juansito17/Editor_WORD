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

/**
 * Mapa de skill → nivel de complejidad de thinking.
 * Permite que el thinking budget se ajuste al tipo de tarea sin regex frágil.
 * Inspirado en el sistema de thinking modes de Claude Code.
 */
const SKILL_COMPLEXITY_MAP: Record<string, TaskComplexity> = {
    // Skills de citación y referencias — requieren razonamiento moderado
    citation_fixer: 'moderate',
    citation_auditor: 'moderate',
    reference_manager: 'moderate',
    // Redacción extensa — máximo razonamiento
    longform_planner: 'complex',
    academic_writer: 'complex',
    // Análisis y revisión completa
    analyzer: 'moderate',
    researcher: 'moderate',
    // Formato puro — razonamiento simple (reglas deterministas)
    formatter: 'simple',
    chart_generator: 'simple',
    // Editor principal — depende del mensaje, no del skill
    main_editor: 'simple',
};

/**
 * Retorna la complejidad sugerida para un skill específico.
 * Si el skill no está en el mapa, retorna undefined (usa la clasificación por mensaje).
 */
export function getSkillComplexity(skillRole?: string): TaskComplexity | undefined {
    if (!skillRole) return undefined;
    return SKILL_COMPLEXITY_MAP[skillRole];
}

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
    message: string,
    hasDocument: boolean,
    _editScope: EditScope,
    hasLongFormPlan: boolean,
    skillMaxLoops?: number,
    blockCount?: number,
    referenceCount?: number,
): { complexity: TaskComplexity; maxLoops: number } {
    if (hasLongFormPlan) return { complexity: 'complex', maxLoops: 6 };

    const msg = message.toLowerCase();

    // Detectar intención que requiere herramientas externas o revisión completa
    const needsResearch = /busca|fuente|url|internet|verifica|doi|referencia|cita|bibliograf/i.test(msg);
    const needsFullReview = /tod[ao]s?|completo|todo el documento|lista completa|revisa todo|documento entero/i.test(msg);
    const isSimpleEdit = hasDocument &&
        /^(agrega|añade|cambia|corrige esta|modifica este|reemplaza|elimina)\b/i.test(msg.trim()) &&
        !needsResearch && !needsFullReview;

    const baseLoops = skillMaxLoops ?? 3;
    const extraForLargeDoc = blockCount && blockCount > 40 ? 2 : 0;
    const extraForResearch = needsResearch ? 3 : 0; // Subimos de 2 a 3
    const extraForFullReview = needsFullReview ? 2 : 0;
    const reductionForSimple = isSimpleEdit ? 1 : 0;

    // Fix #6: Escalar maxLoops con los lotes necesarios para barrer todas las referencias
    // (ceil(refs / 10)). Se suman 4 loops fijos para herramientas terminales
    // (correct_references, correct_in_text_citations, audit_in_text_citations, planning).
    // El cap sube de 15 a 20 para documentos con muchas referencias.
    const referenceBatches = referenceCount && referenceCount > 10
        ? Math.ceil(referenceCount / 10)
        : 0;
    const extraForReferences = referenceBatches > 0
        ? Math.min(10, referenceBatches + 4)
        : 0;

    const maxLoops = Math.min(20, Math.max(2,
        baseLoops + extraForLargeDoc + extraForResearch + extraForFullReview + extraForReferences - reductionForSimple,
    ));

    const complexity: TaskComplexity = maxLoops >= 10 ? 'complex' : maxLoops >= 5 ? 'moderate' : 'simple';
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
        else if (tool === 'check_link_connectivity') steps.push(`Verificar estado HTTP de los enlaces`);
        else if (tool === 'audit_all_links') steps.push(`Auditar estado HTTP de todos los enlaces`);
        else if (tool === 'fetch_batch_references') steps.push(`Leer contenido de fuentes por lotes`);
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
