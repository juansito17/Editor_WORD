export function formatReadBlocksRange(args?: Record<string, unknown>): string {
    const arg = args ?? {};
    const fromRaw = arg.from ?? arg.start; const from = typeof fromRaw === 'number' ? fromRaw : Number(fromRaw);
    const toRawArg = arg.to ?? arg.end; const toRaw = typeof toRawArg === 'number' ? toRawArg : Number(toRawArg);
    const hasFrom = Number.isFinite(from);
    const hasTo = Number.isFinite(toRaw);
    if (hasFrom) {
        const to = hasTo ? toRaw : from;
        return `[${from}–${to}]`;
    }
    if (Array.isArray(arg.block_indices) && arg.block_indices.length > 0) {
        const values = (arg.block_indices as number[]).slice(0, 4).join(', ');
        return `[${values}${(arg.block_indices as number[]).length > 4 ? '...' : ''}]`;
    }
    return '';
}

export function formatEditDocumentDetail(args?: Record<string, unknown>): string {
    const ops: any[] = Array.isArray(args?.ops) ? args.ops : [];
    if (ops.length === 0) return 'sin operaciones';
    const typeCount: Record<string, number> = {};
    for (const op of ops) {
        const t = typeof op?.op === 'string' ? op.op : 'modify';
        typeCount[t] = (typeCount[t] ?? 0) + 1;
    }
    const types = Object.keys(typeCount).slice(0, 2);
    return `${ops.length} op${ops.length > 1 ? 's' : ''} · ${types.join(', ')}${Object.keys(typeCount).length > 2 ? '...' : ''}`;
}

/** Detail of a tool call the model is still writing: an edit counts its ops as they appear. */
export function formatToolDraftDetail(name: string, draft: { chars: number; ops: number }): string {
    if (name === 'edit_document') {
        return draft.ops > 0 ? `redactando · ${draft.ops} op${draft.ops === 1 ? '' : 's'}` : 'redactando cambios…';
    }
    return draft.chars > 2000 ? `preparando · ${Math.round(draft.chars / 1000)} k caracteres` : 'preparando…';
}

/** One native web search, as the timeline shows it: the query, or the page it opened. */
export function formatWebSearchAction(action: { type: string; query?: string; url?: string; pattern?: string }): string {
    let host = '';
    if (action.url) {
        try { host = new URL(action.url).hostname.replace(/^www\./, ''); } catch { host = action.url.slice(0, 60); }
    }
    if (action.type === 'open_page' && host) return `Abrir ${host}`;
    if (action.type === 'find_in_page' && action.pattern) return `Buscar ${quoteQuery(action.pattern, 60)}${host ? ` en ${host}` : ''}`;
    if (action.query) return quoteQuery(action.query, 120);
    return host;
}

/** A query in quotes, unless it already carries its own (search operators like `"exact phrase"`). */
function quoteQuery(query: string, limit: number): string {
    const text = query.slice(0, limit);
    return text.includes('"') ? text : `"${text}"`;
}

export function detectRiskyDeleteInsertRewrite(ops: any[]): string | null {
    if (!Array.isArray(ops) || ops.length < 10) return null;
    const deletes = ops.filter(op => op?.op === 'delete');
    const inserts = ops.filter(op => op?.op === 'insert');
    if (deletes.length < 5 || inserts.length < 5) return null;

    const deleteIndexes = deletes
        .map(op => Number(op?.index))
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
    const contiguous =
        deleteIndexes.length > 0 &&
        deleteIndexes.every((value, idx) => idx === 0 || value === deleteIndexes[idx - 1] + 1);
    if (contiguous || deletes.length + inserts.length >= Math.max(10, ops.length * 0.8)) {
        return `Edicion masiva riesgosa detectada: ${deletes.length} delete + ${inserts.length} insert. Conserva los bloques existentes cuando sea posible; decide la operacion concreta con el contexto actual y evita borrar y reconstruir un rango completo.`;
    }
    return null;
}

export function resultLooksLikeToolError(result: string): boolean {
    return /^\s*(error|error de seguridad)\b/i.test(result) || /^\s*\{\s*"error"\s*:/.test(result);
}

export function toolStepInfo(name: string, args?: Record<string, unknown>): { label: string; detail: string } {
    const arg = args ?? {};
    if (name === 'web_search') {
        const q = typeof arg.query === 'string' ? `"${arg.query.slice(0, 60)}"` : '';
        return { label: 'Búsqueda web', detail: q };
    }
    if (name === 'check_link_connectivity') return { label: 'Verificar enlaces', detail: '' };
    if (name === 'audit_all_links') return { label: 'Auditar enlaces', detail: 'Todas las referencias' };
    if (name === 'verify_reference_content_APA7' || name === 'fetch_batch_references') {
        const start = Number(arg.startIndex ?? 0);
        const limit = Number(arg.limit ?? 5);
        return { label: 'Leer referencias', detail: `índices [${start} a ${start + limit - 1}]` };
    }
    if (name === 'resolve_doi') {
        const d = typeof arg.doi === 'string' ? arg.doi.slice(0, 40) : '';
        return { label: 'Resolver DOI', detail: d };
    }
    if (name === 'correct_in_text_citations') return { label: 'Corregir citas en el texto', detail: 'Aplicando formato bibliografico activo' };
    if (name === 'enforce_parenthetical_citations') return { label: 'Ajustar citas parentéticas', detail: 'Convirtiendo al formato (Autor, Año)' };
    if (name === 'audit_in_text_citations') return { label: 'Revisar citas en el texto', detail: 'Detectando citas huérfanas o inconsistentes' };
    if (name === 'find_unused_references') return { label: 'Buscar referencias no citadas', detail: 'Detectando referencias sin uso en el texto' };
    if (name === 'correct_references') return { label: 'Corregir referencias', detail: 'Ajustando la bibliografia al estilo activo' };
    if (name === 'plan_long_form_writing') return { label: 'Planificar escritura', detail: 'estructura por secciones' };
    if (name === 'list_document_versions') return { label: 'Consultar historial', detail: 'Versiones recientes' };
    if (name === 'read_version_blocks') return { label: 'Leer historial', detail: 'Contenido anterior del documento' };
    if (name === 'search_document' || name === 'grep_search') {
        const term = typeof arg.query === 'string' ? arg.query : typeof arg.regex === 'string' ? arg.regex : '';
        return { label: 'Buscar en documento', detail: term ? `"${term.slice(0, 50)}"` : '' };
    }
    if (name === 'web_fetch') {
        const url = typeof arg.url === 'string' ? arg.url : '';
        let host = '';
        try { host = url ? new URL(url).hostname : ''; } catch { host = url.slice(0, 50); }
        const part = Number(arg.part);
        return { label: 'Leer página web', detail: part > 1 ? `${host} · parte ${part}` : host };
    }
    if (name === 'read_blocks') {
        const range = formatReadBlocksRange(arg);
        return { label: 'Leer bloques', detail: range };
    }
    if (name === 'edit_document') {
        return { label: 'Editar documento', detail: formatEditDocumentDetail(arg) };
    }
    if (name === 'get_document_stats') return { label: 'Estadísticas del doc', detail: '' };
    if (name === 'view_document_images') {
        const indices = Array.isArray(arg.indices) ? arg.indices.filter(index => Number.isInteger(index)) : [];
        return { label: 'Ver imágenes del doc', detail: indices.length ? `bloque${indices.length === 1 ? '' : 's'} ${indices.join(', ')}` : '' };
    }
    if (name === 'view_attachment_images') {
        const numbers = Array.isArray(arg.images) ? arg.images.filter(number => Number.isInteger(number)) : [];
        return { label: 'Ver imágenes del adjunto', detail: numbers.length ? `imagen${numbers.length === 1 ? '' : 'es'} ${numbers.join(', ')}` : '' };
    }
    if (name === 'add_comments' || name === 'edit_comments') {
        const count = Array.isArray(arg.comments) ? arg.comments.length : 0;
        return { label: name === 'add_comments' ? 'Agregar comentarios' : 'Editar comentarios', detail: count ? `${count} comentario${count === 1 ? '' : 's'}` : '' };
    }
    if (name === 'mark_comments_resolved') return { label: 'Resolver comentarios', detail: '' };
    if (name === 'read_comments') return { label: 'Leer comentarios pendientes', detail: '' };
    if (name === 'remember_preference') return { label: 'Recordar preferencia', detail: typeof arg.key === 'string' ? arg.key : '' };
    if (name === 'fix_merged_words') return { label: 'Separar palabras pegadas', detail: formatReadBlocksRange(arg) };
    if (name === 'insert_srs_template') return { label: 'Insertar plantilla IEEE 830', detail: '' };
    if (name === 'set_page_orientation') {
        const range = Number.isInteger(arg.from) ? `bloques ${arg.from}${Number.isInteger(arg.to) && arg.to !== arg.from ? `–${arg.to}` : ''}` : '';
        return { label: 'Cambiar orientación', detail: [arg.orientation === 'landscape' ? 'horizontal' : arg.orientation === 'portrait' ? 'vertical' : '', range].filter(Boolean).join(' · ') };
    }
    if (name === 'add_srs_requirement') return { label: 'Agregar requisito', detail: typeof arg.title === 'string' ? arg.title.slice(0, 60) : '' };
    if (name === 'read_tool_result') return { label: 'Leer resultado completo', detail: typeof arg.offset === 'number' ? `desde ${arg.offset}` : '' };
    if (name === 'read_attachment') return { label: 'Leer archivo adjunto', detail: '' };
    if (name === 'project_list_files') return { label: 'Explorar carpeta', detail: [arg.path, arg.pattern].filter(value => typeof value === 'string' && value).join(' · ') };
    if (name === 'project_read_file') {
        const range = Number.isInteger(arg.start_line) ? ` · líneas ${arg.start_line}${Number.isInteger(arg.end_line) ? `-${arg.end_line}` : '+'}` : '';
        return { label: 'Leer archivo de la carpeta', detail: typeof arg.path === 'string' ? `${arg.path}${range}` : '' };
    }
    if (name === 'project_search') return { label: 'Buscar en la carpeta', detail: typeof arg.query === 'string' ? arg.query.slice(0, 60) : '' };
    if (name === 'project_query_table') return { label: 'Consultar tabla', detail: [arg.path, arg.sheet].filter(value => typeof value === 'string' && value).join(' · ') };
    if (name === 'view_project_pdf_pages') {
        const pages = Array.isArray(arg.pages) ? arg.pages.filter(page => Number.isInteger(page)) : [];
        return { label: 'Ver páginas del PDF', detail: [typeof arg.path === 'string' ? arg.path : '', pages.length ? `pág. ${pages.join(', ')}` : ''].filter(Boolean).join(' · ') };
    }
    if (name === 'project_references') return { label: 'Detectar referencias de la carpeta', detail: '' };
    if (name === 'view_project_images') {
        const paths = Array.isArray(arg.paths) ? arg.paths.filter(path => typeof path === 'string') : [];
        return { label: 'Ver imágenes de la carpeta', detail: paths.length ? paths.join(', ').slice(0, 80) : '' };
    }
    if (name === 'generate_media') return { label: 'Generar contenido multimedia', detail: typeof arg.operation === 'string' ? arg.operation : '' };
    if (name === 'ask_clarification') return { label: 'Pedir aclaración', detail: '' };
    if (name === 'edit_chart') return { label: 'Editar gráfica', detail: '' };
    if (name.startsWith('skill_')) {
        const skillName = name.replace('skill_', '').replace(/_/g, ' ');
        return { label: 'Activar habilidad', detail: skillName };
    }
    return { label: name.replace(/_/g, ' '), detail: '' };
}
