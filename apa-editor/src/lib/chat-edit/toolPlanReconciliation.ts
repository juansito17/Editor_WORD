import { jsonrepair } from 'jsonrepair';
import { warn } from '@/lib/logger';
import { extractJsonObject, robustJsonParse, sanitizeJsonControlChars } from '@/lib/jsonUtils';
import type { EditScope } from '@/lib/prompts';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';
import { normalizePlannedCalls, type ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';
import { buildReferenceReconciliationFallback } from '@/lib/chat-edit/referenceReconciliationFallback';
import { PLANNER_RECONCILIATION_TIMEOUT_MS } from '@/lib/chat-edit/plannerRuntimeUtils';
import { buildLocalReferenceTextPatchPlanForTest, hasNonEmptyStringArrayArg } from '@/lib/chat-edit/toolExecutionTracker';
export async function reconcileToolPlanWithAi(params: {
    message: string;
    plannedCalls: ToolCall[] | null | undefined;
    hasReferenceBlocks: boolean;
    hasDocument: boolean;
    editScope: EditScope;
    citationStyle?: CitationStyle;
    availableToolNames: Set<string>;
    callModel: (systemPrompt: string, prompt: string, signal?: AbortSignal) => Promise<string>;
}): Promise<ToolCall[] | null> {
    const citationStyle = normalizeCitationStyle(params.citationStyle);
    const styleProfile = getCitationStyleProfile(citationStyle);
    const styleReferenceLabel = citationStyle === 'ieee'
        ? 'IEEE: referencias numeradas [n] bajo el encabezado References, ordenadas por primera cita'
        : 'APA 7: referencias autor-fecha bajo el encabezado Referencias, ordenadas alfabéticamente';
    const styleCitationLabel = citationStyle === 'ieee'
        ? 'IEEE: citas numéricas [n], listas [1], [3] y rangos [1]-[3]'
        : 'APA 7: citas autor-fecha, parentéticas o narrativas según corresponda';
    const rawPlannedCalls = params.plannedCalls ?? [];
    const structurallyValidCalls = normalizePlannedCalls(rawPlannedCalls) ?? [];
    const droppedInvalidCalls = structurallyValidCalls.length !== rawPlannedCalls.length;

    if (!params.hasDocument) return structurallyValidCalls.length > 0 ? structurallyValidCalls : null;
    if (!params.hasReferenceBlocks) return structurallyValidCalls.length > 0 ? structurallyValidCalls : null;
    if (
        !params.availableToolNames.has('correct_references')
        && !params.availableToolNames.has('check_link_connectivity')
        && !params.availableToolNames.has('audit_all_links')
        && !params.availableToolNames.has('verify_reference_content_APA7')
        && !params.availableToolNames.has('fetch_batch_references')
        && !params.availableToolNames.has('correct_in_text_citations')
        && !params.availableToolNames.has('audit_in_text_citations')
        && !params.availableToolNames.has('web_search')
    ) {
        return structurallyValidCalls.length > 0 ? structurallyValidCalls : null;
    }

    const inspectionOnlyToolNames = new Set(['grep_search', 'search_document', 'read_blocks']);
    const asksForReviewSignals = structurallyValidCalls.some(call =>
        ['web_search', 'check_link_connectivity', 'audit_all_links', 'verify_reference_content_APA7', 'fetch_batch_references', 'correct_references', 'correct_in_text_citations', 'audit_in_text_citations'].includes(call.name),
    );
    const shouldValidatePlan = droppedInvalidCalls
        || structurallyValidCalls.length === 0
        || structurallyValidCalls.every(call => inspectionOnlyToolNames.has(call.name))
        || asksForReviewSignals
        || params.editScope === 'references';
    if (!shouldValidatePlan) return structurallyValidCalls.length > 0 ? structurallyValidCalls : null;
    const heavyToolFilterPrompt = [
        'Antes de ejecutar el plan, filtra semanticamente las herramientas planeadas. Devuelve keepToolNames con solo los nombres exactos del plan que si deben ejecutarse.',
        'correct_references, correct_in_text_citations y audit_in_text_citations son herramientas pesadas globales. Mantenerlas solo si revisar/corregir bibliografia o citas existentes es objetivo principal, no si las citas/referencias son apoyo para redactar contenido nuevo.',
        'Si la tarea puede resolverse como una sustitucion textual local y segura en un tipo de bloque concreto, prefiere una edicion local con edit_document o el editor principal (patch_text) en vez de una herramienta pesada global.',
        'CASO CONCRETO: Si el usuario pide modificar la nota al pie de una tabla (metadata.note de bloques Table), usa SIEMPRE edit_document con patch_text o deja que el editor principal lo haga con replace_text — NUNCA actives correct_references para esto.',
    ].join(' ');

    const systemPrompt = [
        heavyToolFilterPrompt,
        'Eres un validador de suficiencia para planes de herramientas en un editor académico.',
        `Estilo bibliográfico activo: ${styleProfile.label}. ${styleProfile.promptRules}`,
        'Tu tarea es decidir si el plan actual es suficiente, si sobran herramientas pesadas y si faltan herramientas para verificar referencias y URLs correctamente.',
        `correct_references: corrige y normaliza la lista de referencias existentes usando el estilo activo (${styleReferenceLabel}) y evidencia ya obtenida.`,
        'edit_document: aplica cambios locales exactos al documento. Para sustituciones textuales simples y seguras en referencias, devuelve localTextPatch con search, replace y blockType.',
        `correct_in_text_citations: corrige citas intratextuales existentes usando el estilo activo (${styleCitationLabel}) y como fuente de verdad la bibliografia final.`,
        'audit_in_text_citations: audita citas intratextuales existentes contra la bibliografia final y reporta correspondencias faltantes o ambiguas.',
        'audit_all_links: extrae automaticamente las URLs/DOIs de las referencias del documento y verifica solo conectividad HTTP. No valida estilo bibliografico ni contenido.',
        'fetch_batch_references: lee por lotes el contenido real de las referencias del documento para barridos generales.',
        'Regla de alcance: para barridos generales usa audit_all_links solo si necesitas links activos/caidos y fetch_batch_references si necesitas contenido/metadatos. Reserva check_link_connectivity y verify_reference_content_APA7 para URLs o blockIndices concretos.',
        'check_link_connectivity: verifica si las URLs o DOIs presentes en las referencias existentes responden o están caídos. No valida autor, año, título, estilo bibliografico ni correspondencia semántica.',
        'verify_reference_content_APA7: nombre legacy compatible; lee el contenido real de URLs o bloques Reference concretos y permite contrastar si la fuente enlazada coincide con el autor, título, año, tema o documento que se está citando. No encuentra fuentes nuevas por sí sola.',
        'web_search: busca fuentes nuevas en internet cuando el usuario pide evidencia externa, fuentes reales, referencias nuevas o contenido nuevo sustentado con citas, especialmente si no hay una URL o bloque Reference concreto.',
        `Interpretacion obligatoria: si los resultados dicen "BARRIDO COMPLETADO CON LIMITACIONES", "No se encontraron URLs o DOIs", errores, redirects o mismatch, no cierres afirmando que todas las referencias cumplen ${styleProfile.label}; reporta pendientes y cobertura parcial.`,
        'Si ya estás en una tarea de validación o corrección semántica de referencias con check_link_connectivity, web_search, verify_reference_content_APA7 o correct_references, NO agregues grep_search, search_document ni read_blocks: esas herramientas no aportan a esa fase.',
        'Si el usuario pide agregar referencias nuevas, buscar fuentes nuevas o redactar contenido nuevo con citas/referencias, web_search debe cubrir la búsqueda externa; NO actives correct_references salvo que también pida revisar o corregir la bibliografía existente.',
        'Decide por intención semántica completa del mensaje, no por palabras sueltas.',
        'Activa correct_references solo cuando el usuario realmente quiera que se apliquen cambios en la bibliografía existente; si solo quiere diagnóstico o auditoría, no la actives.',
        'NUNCA actives correct_references cuando el usuario pida editar notas al pie de tablas, figuras, o cualquier metadata.note/note de un bloque que no sea Reference. Ej: "cambia la nota de la tabla" → no uses correct_references; el editor principal debe usar patch_text o replace_text sobre el metadata.note del bloque Table.',
        'Si el mensaje menciona "tabla", "nota al pie", "nota de la tabla" o "Nota.", la operación es sobre bloques Table, NO sobre bloques Reference — no actives correct_references ni correct_in_text_citations.',
        'Si el usuario pide leer el contenido de fuentes concretas, verificar que una referencia existente sí trate del tema citado, o comprobar que una URL concreta apunte al documento correcto, verify_reference_content_APA7 es obligatoria.',
        'Si el usuario pide solo comprobar accesibilidad de enlaces, check_link_connectivity puede bastar; si pide validación semántica del destino, check_link_connectivity por sí sola es insuficiente.',
        'Si el plan solo inspecciona el documento pero no verifica externamente URLs o destinos cuando el usuario lo pidió, el plan es insuficiente.',
        'Si el usuario pide validar o corregir la correspondencia entre citas intratextuales y referencias finales, decide si hacen falta correct_in_text_citations y/o audit_in_text_citations.',
        `Cuando el objetivo combine validacion de fuentes/referencias con cumplimiento ${styleProfile.label} del contenido citado, el plan debe cubrir ambos niveles: bibliografia final y citas intratextuales. No basta con correct_references.`,
        'Devuelve exclusivamente JSON valido con esta forma: {"keepToolNames":["tool_name"],"needWebSearch":true|false,"needVerifyLinks":true|false,"needVerifyReferenceContent":true|false,"needCorrectReferences":true|false,"needCorrectInTextCitations":true|false,"needAuditInTextCitations":true|false,"localTextPatch":{"search":"texto exacto","replace":"texto reemplazo","blockType":"Reference"}|null}.',
    ].join(' ');
    const prompt = [
        'Devuelve ademas keepToolNames con los nombres de herramientas ya planeadas que si deben ejecutarse.',
        `Mensaje del usuario: ${JSON.stringify(params.message)}`,
        `Edit scope detectado: ${params.editScope}`,
        `Herramientas ya planeadas: ${JSON.stringify(structurallyValidCalls.map(call => call.name))}`,
        'Decide si faltan herramientas para que el plan quede completo.',
    ].join('\n');

    try {
        const raw = await params.callModel(systemPrompt, prompt, AbortSignal.timeout(PLANNER_RECONCILIATION_TIMEOUT_MS));
        const parsed = robustJsonParse(
            extractJsonObject(sanitizeJsonControlChars(raw)),
            jsonrepair,
        ) as {
            needWebSearch?: boolean;
            needCorrectReferences?: boolean;
            needCorrectInTextCitations?: boolean;
            needAuditInTextCitations?: boolean;
            needVerifyLinks?: boolean;
            needVerifyReferenceContent?: boolean;
            keepToolNames?: string[];
            localTextPatch?: { search?: unknown; replace?: unknown; blockType?: unknown } | null;
        } | null;
        if (!parsed) {
            return buildReferenceReconciliationFallback({
                message: params.message,
                editScope: params.editScope,
                availableToolNames: params.availableToolNames,
            }, structurallyValidCalls);
        }

        const keepNames = Array.isArray(parsed.keepToolNames)
            ? new Set(parsed.keepToolNames.filter((name): name is string => typeof name === 'string'))
            : null;
        let reconciled = keepNames
            ? structurallyValidCalls.filter(call => keepNames.has(call.name))
            : [...structurallyValidCalls];
        const localTextPatchPlan = parsed.localTextPatch && params.availableToolNames.has('edit_document')
            ? buildLocalReferenceTextPatchPlanForTest(parsed.localTextPatch)
            : null;
        if (localTextPatchPlan) return localTextPatchPlan;
        reconciled = reconciled.filter(call =>
            call.name !== 'check_link_connectivity' || hasNonEmptyStringArrayArg(call, 'urls')
        );
        if (params.availableToolNames.has('fetch_batch_references')) {
            reconciled = reconciled.filter(call => {
                if (call.name !== 'verify_reference_content_APA7') return true;
                const args = (call.args && typeof call.args === 'object') ? call.args : {};
                const hasBlockIndices = Array.isArray(args.blockIndices) && args.blockIndices.length > 0;
                const hasUrls = Array.isArray(args.urls) && args.urls.some(url => typeof url === 'string' && url.trim());
                return hasBlockIndices || hasUrls;
            });
        }
        const plannedNames = new Set(reconciled.map(call => call.name));

        if (parsed.needWebSearch && params.availableToolNames.has('web_search') && !plannedNames.has('web_search')) {
            // Fix #5: No pasar el mensaje completo del usuario como query de búsqueda web.
            // Si el mensaje es una instrucción meta (ej. "verifica que..."), una query vacía
            // activa la generación de queries por LLM en executeTool, que produce resultados mucho
            // más relevantes que buscar la instrucción literal.
            reconciled.push({ name: 'web_search', args: {} });
            plannedNames.add('web_search');
        }
        if (parsed.needVerifyLinks) {
            if (params.availableToolNames.has('audit_all_links') && !plannedNames.has('audit_all_links')) {
                reconciled.push({ name: 'audit_all_links', args: {} });
                plannedNames.add('audit_all_links');
            }
        }
        if (
            parsed.needVerifyReferenceContent
            && params.availableToolNames.has('fetch_batch_references')
            && !plannedNames.has('fetch_batch_references')
        ) {
            reconciled.push({ name: 'fetch_batch_references', args: { query: params.message, startIndex: 0, limit: 10 } });
            plannedNames.add('fetch_batch_references');
        } else if (
            parsed.needVerifyReferenceContent
            && params.availableToolNames.has('verify_reference_content_APA7')
            && !plannedNames.has('verify_reference_content_APA7')
        ) {
            reconciled.push({ name: 'verify_reference_content_APA7', args: { query: params.message, urls: [] } });
            plannedNames.add('verify_reference_content_APA7');
        }
        if (parsed.needCorrectReferences && params.availableToolNames.has('correct_references') && !plannedNames.has('correct_references')) {
            reconciled.push({ name: 'correct_references', args: {} });
            plannedNames.add('correct_references');
        }
        if (parsed.needCorrectInTextCitations && params.availableToolNames.has('correct_in_text_citations') && !plannedNames.has('correct_in_text_citations')) {
            reconciled.push({ name: 'correct_in_text_citations', args: {} });
            plannedNames.add('correct_in_text_citations');
        }
        if (parsed.needAuditInTextCitations && params.availableToolNames.has('audit_in_text_citations') && !plannedNames.has('audit_in_text_citations')) {
            reconciled.push({ name: 'audit_in_text_citations', args: {} });
            plannedNames.add('audit_in_text_citations');
        }

        const hasSemanticReferenceWork = params.editScope === 'references' && reconciled.some(call =>
            ['check_link_connectivity', 'audit_all_links', 'web_search', 'verify_reference_content_APA7', 'fetch_batch_references', 'correct_references', 'correct_in_text_citations', 'audit_in_text_citations'].includes(call.name),
        );
        if (hasSemanticReferenceWork) {
            return reconciled.filter(call => !inspectionOnlyToolNames.has(call.name));
        }

        return reconciled.length > 0 ? reconciled : null;
    } catch (error) {
        warn('reconcileToolPlanWithAi failed, using conservative fallback:', error);
        return buildReferenceReconciliationFallback({
            message: params.message,
            editScope: params.editScope,
            availableToolNames: params.availableToolNames,
        }, structurallyValidCalls);
    }
}
