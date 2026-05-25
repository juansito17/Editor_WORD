import { info, warn } from '@/lib/logger';

function normalizeLogTextArg(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (['undefined', 'null', 'nan'].includes(trimmed.toLowerCase())) return null;
    return trimmed;
}

function formatReadBlocksArgsDetail(args?: any): string {
    if (!args || typeof args !== 'object') return ' [range: 0-29]';

    const fromRaw = typeof args.from === 'number' ? args.from : Number(args.from);
    const toRaw = typeof args.to === 'number' ? args.to : Number(args.to);
    if (Number.isFinite(fromRaw)) {
        const from = Math.max(0, Math.trunc(fromRaw));
        const to = Number.isFinite(toRaw) ? Math.max(from, Math.trunc(toRaw)) : from + 29;
        return ` [range: ${from}-${to}]`;
    }

    if (Array.isArray(args.block_indices) && args.block_indices.length > 0) {
        const numeric = args.block_indices
            .map((v: unknown) => Number(v))
            .filter((v: number) => Number.isFinite(v))
            .map((v: number) => Math.max(0, Math.trunc(v)));
        if (numeric.length > 0) {
            return ` [range: ${Math.min(...numeric)}-${Math.max(...numeric)}]`;
        }
    }

    return ' [range: 0-29]';
}

export function logToolCall(toolName: string, durationMs: number, resultLen: number, args?: any, error?: string): void {
    let detail = '';
    if (args) {
        if (toolName === 'grep_search') {
            detail = ` [regex: "${args.regex}"${args.case_insensitive === false ? '' : ' (i)'}${args.type ? `, type: ${args.type}` : ''}]`;
        } else if (toolName === 'web_search' || toolName === 'search_document') {
            const query = normalizeLogTextArg(args.query);
            const queryDetail = query ? `query: "${query}"` : null;
            const typeDetail = args.type ? `type: ${args.type}` : null;
            const parts = [queryDetail, typeDetail].filter(Boolean);
            detail = parts.length > 0 ? ` [${parts.join(', ')}]` : '';
        } else if (toolName === 'read_blocks') {
            detail = formatReadBlocksArgsDetail(args);
        } else if (toolName === 'resolve_doi') {
            detail = ` [doi: ${args.doi}]`;
        } else if (toolName === 'web_fetch') {
            detail = ` [url: ${args.url}]`;
        } else if (toolName === 'list_document_versions') {
            detail = ' [historial]';
        } else if (toolName === 'read_version_blocks') {
            detail = ` [version: ${args.versionId ?? 'latest'}${args.type ? `, type: ${args.type}` : ''}${args.query ? `, query: "${args.query}"` : ''}]`;
        } else if (toolName === 'verify_reference_content_APA7' || toolName === 'fetch_batch_references') {
            detail = ` [query: "${args.query ?? ''}", start: ${args.startIndex ?? 0}, limit: ${args.limit ?? 5}]`;
        } else if (typeof args === 'object' && Object.keys(args).length > 0) {
            const keys = Object.keys(args);
            if (keys.length === 1) detail = ` [${keys[0]}: ${JSON.stringify(args[keys[0]])}]`;
            else detail = ` ${JSON.stringify(args)}`;
        }
    }

    const status = error ? 'ERROR' : 'OK';
    const message = `[tool] ${toolName}${detail} ${status} en ${durationMs}ms - ${resultLen} chars${error ? ` - ${error}` : ''}`;

    if (error) {
        warn(message);
    } else {
        info(message);
    }
}
