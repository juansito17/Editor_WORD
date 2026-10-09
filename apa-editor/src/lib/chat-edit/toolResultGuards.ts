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
};

const DEFAULT_TOOL_RESULT_LIMIT = 6_000;
const AGGREGATE_TOOL_CONTEXT_LIMIT = 90_000;

export function getToolResultLimit(toolName: string): number {
    return TOOL_RESULT_LIMITS[toolName] ?? DEFAULT_TOOL_RESULT_LIMIT;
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

export function guardToolResult(result: string, toolName: string): string {
    const limit = getToolResultLimit(toolName);
    if (result.length <= limit) return result;

    const headChars = Math.floor(limit * 0.70);
    const tailChars = limit - headChars;
    const omitted = result.length - limit;

    const head = result.slice(0, headChars);
    const tail = result.slice(result.length - tailChars);

    warn(`guardToolResult: resultado de "${toolName}" truncado (${result.length} -> ${limit} chars)`);
    return `${head}\n\n[...${omitted} caracteres omitidos...]\n\n${tail}`;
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
