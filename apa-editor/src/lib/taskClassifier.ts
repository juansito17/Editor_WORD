/**
 * taskClassifier.ts
 * Genera los pasos visibles del plan de ejecución.
 * La clasificación de intención queda en manos del AI.
 */

export type TaskComplexity = 'trivial' | 'simple' | 'moderate' | 'complex';
export type EditScope = 'full' | 'references' | 'abstract' | 'introduction' | 'conclusion';
export type TaskType =
    | 'simple_edit'
    | 'document_review'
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

/** El AI decide qué tipo de tarea es — siempre retorna simple_edit si hay documento */
export function classifyTaskType(
    message: string,
    _editScope: EditScope,
    _hasWebContext: boolean,
    hasDocument: boolean,
): TaskType {
    if (!hasDocument) return 'general_query';
    const lower = message.toLowerCase();
    const isReview = /\b(revisa|revision|revisión|audita|auditor[ií]a|informe|omisiones|errores de formato)\b/.test(lower);
    const forbidsEdit = /\b(sin modificar|no modifiques|no editar|sin editar)\b/.test(lower);
    const explicitEdit = /\b(corrige|corrigir|modifica|reescribe|agrega|añade|elimina|aplica)\b/.test(lower);
    if (isReview && forbidsEdit && !explicitEdit) return 'document_review';
    return 'simple_edit';
}

/** Determina el numero maximo de loops del agente */
export function classifyTaskComplexity(
    _message: string,
    _hasDocument: boolean,
    _editScope: EditScope,
    hasLongFormPlan: boolean,
    skillMaxLoops?: number,
    blockCount?: number,
    referenceCount?: number,
): { complexity: TaskComplexity; maxLoops: number } {
    if (hasLongFormPlan) return { complexity: 'complex', maxLoops: 4 };

    const lower = _message.toLowerCase();
    const asksResearch = /\b(busca|investiga|fuentes?|referencias reales|web|internet|verifica cada referencia)\b/.test(lower);
    const asksFullReview = /\b(revisa todo|documento completo|todas las citas|todas las fuentes|todas las referencias)\b/.test(lower);
    const isSimpleDirect = /\b(agrega|añade|corrige el formato|corrige)\b/.test(lower) && !asksResearch && !asksFullReview;

    let baseLoops = skillMaxLoops ?? (isSimpleDirect ? 2 : 3);
    if (asksResearch || asksFullReview) baseLoops = Math.max(baseLoops, 5);
    const extraForLargeDoc = blockCount && blockCount > 40 ? 2 : 0;

    // Escalar segun lotes de referencias necesarios para barrer todo el documento
    const referenceBatches = referenceCount && referenceCount > 10
        ? Math.ceil(referenceCount / 10)
        : 0;
    const extraForReferences = referenceBatches > 0
        ? Math.min(10, referenceBatches + 4)
        : 0;

    const maxLoops = Math.min(15, Math.max(2,
        baseLoops + extraForLargeDoc + extraForReferences,
    ));

    const complexity: TaskComplexity = maxLoops >= 6 ? 'complex' : maxLoops >= 5 ? 'moderate' : 'simple';
    return { complexity, maxLoops };
}

/** Genera los pasos visibles del plan de ejecución para el usuario */
export function buildVisibleTaskSteps(
    taskType: TaskType,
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
        else if (tool === 'verify_links' || tool === 'check_link_connectivity') steps.push(`Verificar estado HTTP de los enlaces`);
        else if (tool === 'audit_all_links') steps.push(`Auditar estado HTTP de todos los enlaces`);
        else if (tool === 'fetch_batch_references') steps.push(`Leer contenido de fuentes por lotes`);
        else if (tool === 'resolve_doi') steps.push(`Resolver metadatos DOI vía Crossref`);
        else if (tool === 'correct_in_text_citations') steps.push(`Revisar y corregir citas intratextuales`);
        else if (tool === 'audit_in_text_citations') steps.push(`Auditar consistencia de citas`);
        else if (tool === 'correct_references') steps.push(`Corregir lista de referencias bibliográficas`);
        else if (tool === 'plan_long_form_writing') steps.push(`Planificar escritura por secciones (subagentes)`);
        else if (tool.startsWith('skill_')) steps.push(`Cargar instrucciones especializadas: ${tool.replace('skill_', '')}`);
    }

    if (taskType === 'document_review') {
        steps.push(`Comparar el documento con los criterios solicitados`);
        steps.push(`Emitir informe sin modificar el documento`);
    } else if (hasDocument) {
        steps.push(`Aplicar cambios al documento`);
    } else {
        steps.push(`Responder a la consulta`);
    }

    steps.push(taskType === 'document_review' ? `Verificar que no se generen cambios` : `Verificar bloques generados`);

    return steps;
}
