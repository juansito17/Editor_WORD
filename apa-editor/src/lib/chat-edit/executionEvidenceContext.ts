import { buildCitationAuditIssuePreview, getCitationAuditCounts } from '@/lib/chat-edit/reviewReportUtils';

export function buildExecutionEvidenceContext(params: {
    loopExitReason: string;
    toolExecutionEvidence: string[];
    executedToolNames: string[];
    pendingVerificationItems: string[];
    hasWebContext: boolean;
    hasReferenceCorrectionResult: boolean;
    hasCitationCorrectionResult: boolean;
    citationAuditResult: any | null;
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    executedSkillNames: string[];
}): string {
    const finalCitationAuditCounts = getCitationAuditCounts(params.citationAuditResult);
    return [
        '\nEVIDENCIA DE EJECUCION REAL:',
        `- Motivo de salida del bucle de herramientas: ${params.loopExitReason}.`,
        ...params.toolExecutionEvidence,
        `- Herramientas ejecutadas con exito: ${params.executedToolNames.length > 0 ? params.executedToolNames.join(', ') : 'ninguna'}.`,
        `- Verificacion HTTP de URLs: ${params.executedToolNames.some(name => name === 'check_link_connectivity' || name === 'audit_all_links') ? 'si' : 'no'}.`,
        `- Busqueda web con fuentes: ${params.hasWebContext ? 'si' : 'no'}.`,
        `- Lectura del contenido de URLs: ${params.executedToolNames.some(name => name === 'verify_reference_content_APA7' || name === 'fetch_batch_references') ? 'si' : 'no'}.`,
        `- Correccion formal de referencias: ${params.hasReferenceCorrectionResult ? 'si' : 'no'}.`,
        `- Barrido de referencias leidas: ${params.referenceCount > 0 && params.fetchedReferenceEndIndex > 0 ? `${Math.min(params.fetchedReferenceEndIndex, params.referenceCount)}/${params.referenceCount}` : 'no iniciado'}.`,
        `- Correccion de citas intratextuales: ${params.hasCitationCorrectionResult ? 'si' : 'no'}.`,
        `- Auditoria de citas intratextuales: ${params.citationAuditResult ? `si (${finalCitationAuditCounts.total} revisadas, ${finalCitationAuditCounts.unmatched} sin correspondencia, ${finalCitationAuditCounts.issues} problemas)` : 'no'}.`,
        `- Obligaciones pendientes: ${params.pendingVerificationItems.length > 0 ? params.pendingVerificationItems.join(' | ') : 'ninguna'}.`,
        `- Skills realmente cargadas: ${params.executedSkillNames.length > 0 ? params.executedSkillNames.join(', ') : 'ninguna'}.`,
        'REGLA CRITICA: En la explicacion final, NO afirmes acciones que no esten respaldadas por la evidencia anterior. Si no se ejecuto correct_references, no digas que corregiste APA 7. Si no hubo fuentes web suficientes, no afirmes validacion semantica total.',
        params.citationAuditResult && (finalCitationAuditCounts.unmatched > 0 || finalCitationAuditCounts.issues > 0)
            ? [
                `\nPRIORIDAD: La auditoria encontro ${finalCitationAuditCounts.unmatched} citas sin correspondencia exacta y ${finalCitationAuditCounts.issues} problemas. DEBES INTENTAR CORREGIRLAS en los bloques del documento usando ops quirurgicas. No ignores estos hallazgos. Cada cita huerfana debe ser resuelta o reportada como pendiente explicito en la explicacion final.`,
                'DETALLE DE CITAS HUERFANAS (datos precisos para corregir):',
                ...buildCitationAuditIssuePreview(params.citationAuditResult),
                'INSTRUCCION: Para cada cita arriba listada, busca el bloque por su indice, verifica si la cita coincide con alguna referencia por autor/ano, y aplica la correccion con op modify o replace_text. Si no encuentras correspondencia, marcalo como pendiente en la explicacion.',
            ].join('\n')
            : '',
    ].filter(Boolean).join('\n');
}
