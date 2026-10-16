import { randomUUID } from 'crypto';
import { warn } from '@/lib/logger';

const TOOL_RESULT_LIMITS: Record<string, number> = {
    web_search: 12_000,
    read_blocks: 20_000,
    read_version_blocks: 20_000,
    search_document: 16_000,
    grep_search: 16_000,
    resolve_doi: 6_000,
    audit_all_links: 6_000,
    check_link_connectivity: 6_000,
    verify_reference_content_APA7: 30_000,
    fetch_batch_references: 30_000,
    web_fetch: 10_000,
    edit_document: 8_000,
    read_tool_result: 20_000,
    // project_read_file pages itself by lines below this limit, so its results are never cut here.
    project_read_file: 20_000,
    project_search: 16_000,
    project_list_files: 16_000,
    project_query_table: 12_000,
    project_references: 12_000,
};

const DEFAULT_TOOL_RESULT_LIMIT = 6_000;
/** A skill's instructions are read whole: paged, the model acts on its first part only. */
const SKILL_TOOL_RESULT_LIMIT = 60_000;
const AGGREGATE_TOOL_CONTEXT_LIMIT = 90_000;

export const READ_TOOL_RESULT_TOOL = 'read_tool_result';

/** Resultados completos que no cupieron en una respuesta, para leerlos por páginas. */
const STORED_RESULT_TTL_MS = 60 * 60 * 1000;
const STORED_RESULT_MAX_ENTRIES = 50;
const storedResults = new Map<string, { toolName: string; text: string; storedAt: number }>();

export function getToolResultLimit(toolName: string): number {
    return TOOL_RESULT_LIMITS[toolName] ?? (toolName.startsWith('skill_') ? SKILL_TOOL_RESULT_LIMIT : DEFAULT_TOOL_RESULT_LIMIT);
}

/**
 * Toma elementos completos (en orden) mientras su JSON serializado quepa en `budget`.
 * Siempre incluye al menos el primero, aunque por sí solo exceda el presupuesto, para que
 * el llamador pueda avanzar. Evita que guardToolResult corte un JSON por la mitad.
 */
export function packJsonItemsWithinBudget<T>(items: T[], budget: number): { included: T[]; json: string } {
    const parts: string[] = [];
    let length = 2; // corchetes del array
    for (const item of items) {
        const serialized = JSON.stringify(item);
        const added = serialized.length + (parts.length > 0 ? 1 : 0);
        if (parts.length > 0 && length + added > budget) break;
        parts.push(serialized);
        length += added;
    }
    return { included: items.slice(0, parts.length), json: `[${parts.join(',')}]` };
}

function pruneStoredResults(now: number): void {
    for (const [id, entry] of storedResults) {
        if (now - entry.storedAt > STORED_RESULT_TTL_MS) storedResults.delete(id);
    }
    while (storedResults.size >= STORED_RESULT_MAX_ENTRIES) {
        const oldest = storedResults.keys().next().value;
        if (oldest === undefined) break;
        storedResults.delete(oldest);
    }
}

/** Fin de página que no parte un par sustituto ni, si se puede, una palabra o línea. */
function pageEnd(text: string, start: number, size: number): number {
    let end = Math.min(text.length, start + Math.max(1, size));
    if (end >= text.length) return text.length;
    const minEnd = start + Math.floor(size * 0.9);
    const newline = text.lastIndexOf('\n', end - 1);
    if (newline >= minEnd) return newline + 1;
    const space = Math.max(text.lastIndexOf(' ', end - 1), text.lastIndexOf(',', end - 1));
    if (space >= minEnd) return space + 1;
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    return end;
}

function formatPage(id: string, entry: { toolName: string; text: string }, offset: number, size: number): string {
    const end = pageEnd(entry.text, offset, size);
    const page = entry.text.slice(offset, end);
    const total = entry.text.length;
    const header = `[RESULTADO PAGINADO de ${entry.toolName}: caracteres ${offset}–${end} de ${total}]`;
    const footer = end < total
        ? `[CONTINÚA: faltan ${total - end} caracteres. Llama ${READ_TOOL_RESULT_TOOL}(id="${id}", offset=${end}) para leer la siguiente parte antes de concluir o editar con base en este resultado.]`
        : `[FIN del resultado de ${entry.toolName}.]`;
    return `${header}\n${page}\n\n${footer}`;
}

/** Espacio que ocupan encabezado y pie de una página, con holgura. */
const PAGE_FRAME_RESERVE = 400;

/**
 * Si el resultado excede el límite de la herramienta, guarda el texto completo y devuelve
 * solo la primera página con instrucciones para leer el resto con read_tool_result.
 * Así nada se pierde: el modelo puede leer todas las partes.
 */
export function guardToolResult(result: string, toolName: string): string {
    const limit = getToolResultLimit(toolName);
    if (result.length <= limit || toolName === READ_TOOL_RESULT_TOOL) return result;

    const now = Date.now();
    pruneStoredResults(now);
    const id = `tr_${randomUUID().slice(0, 8)}`;
    const entry = { toolName, text: result, storedAt: now };
    storedResults.set(id, entry);

    warn(`guardToolResult: resultado de "${toolName}" paginado (${result.length} chars, página de ${limit}); resto disponible como ${id}`);
    return formatPage(id, entry, 0, limit - PAGE_FRAME_RESERVE);
}

export function runReadToolResultTool(call: { args?: Record<string, unknown> }): string {
    const id = String(call.args?.id ?? '').trim();
    const entry = storedResults.get(id);
    if (!entry) {
        return `Error: no existe un resultado guardado con id "${id}" (pudo expirar). Vuelve a ejecutar la herramienta original con un rango o filtro más acotado.`;
    }
    const rawOffset = Number(call.args?.offset ?? 0);
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0;
    if (offset >= entry.text.length) {
        return `Error: offset ${offset} fuera de rango; el resultado ${id} tiene ${entry.text.length} caracteres.`;
    }
    return formatPage(id, entry, offset, getToolResultLimit(READ_TOOL_RESULT_TOOL) - PAGE_FRAME_RESERVE);
}

export function guardAggregateToolContext(context: string, reason: string): string {
    if (context.length <= AGGREGATE_TOOL_CONTEXT_LIMIT) return context;

    const headChars = Math.floor(AGGREGATE_TOOL_CONTEXT_LIMIT * 0.45);
    const tailChars = AGGREGATE_TOOL_CONTEXT_LIMIT - headChars;
    const omitted = context.length - AGGREGATE_TOOL_CONTEXT_LIMIT;
    warn(`guardAggregateToolContext: contexto de herramientas truncado para ${reason} (${context.length} -> ${AGGREGATE_TOOL_CONTEXT_LIMIT} chars)`);
    return [
        context.slice(0, headChars),
        `\n\n[...${omitted} caracteres de resultados de herramientas anteriores omitidos para preservar presupuesto de contexto...]\n\n`,
        context.slice(context.length - tailChars),
    ].join('');
}
