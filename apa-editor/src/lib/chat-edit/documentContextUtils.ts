export function getDocumentTitle(blocks: any[] | undefined): string {
    return blocks?.find((block: any) => block.type === 'TitlePage')?.metadata?.title?.trim()
        ?? blocks?.find((block: any) => ['Title', 'Heading1'].includes(block.type))?.text?.trim()
        ?? '';
}

export function getDocumentHeadingSnippets(blocks: any[] | undefined): string[] {
    return Array.isArray(blocks)
        ? blocks
            .filter((block: any) => block.type === 'Paragraph' && block.text?.trim().length > 40)
            .map((block: any) => (block.text as string).trim().slice(0, 200))
            .slice(0, 3)
        : [];
}

export function buildPlannerLoopProgressNote(params: {
    loopCount: number;
    dynamicMaxLoops: number;
    toolContextLength: number;
    executedToolNames: string[];
    documentReadRanges: Set<string>;
    hasPendingEditAfterResearch: boolean;
    recommendedNextReferenceIndex: number;
}): string {
    if (params.loopCount <= 0) return '';

    const readRangesNote = params.documentReadRanges.size > 0
        ? ` Rangos ya leidos: ${Array.from(params.documentReadRanges).join(', ')}.`
        : '';
    const pendingEditNote = params.hasPendingEditAfterResearch
        ? ' ATENCION: ya leiste contenido de URLs pero aun NO has llamado edit_document. DEBES llamar edit_document en esta ronda para aplicar las correcciones encontradas. No pasar a generacion sin haber aplicado los cambios.'
        : '';
    const nextRefNote = params.recommendedNextReferenceIndex > 0
        ? ` Si usas verify_reference_content_APA7, TU PROXIMO startIndex OBLIGATORIO es ${params.recommendedNextReferenceIndex}. NO repitas indices menores.`
        : '';

    return `\n\n[ESTADO DEL BUCLE: ronda ${params.loopCount + 1}/${params.dynamicMaxLoops}. Contexto acumulado: ${params.toolContextLength} chars. Herramientas ya usadas: ${params.executedToolNames.join(', ') || 'ninguna'}.${readRangesNote}${pendingEditNote}${nextRefNote} Si ya aplicaste todos los cambios con edit_document Y terminaste de procesar TODAS las URLs/iteraciones necesarias, NO llames mas herramientas - pasa a generacion. De lo contrario, continua con el siguiente lote.]`;
}
