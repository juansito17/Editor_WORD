type ToolCallLike = {
    name: string;
    args: Record<string, unknown>;
};

export function isHistoryRestoreRequest(message: string): boolean {
    const normalized = message.toLowerCase();
    return [
        /restaur/,
        /recuper/,
        /vuelve? a poner/,
        /deja(?:r)? .*como estaba/,
        /deja(?:r)? .*que estaba/,
        /ten[ií]a antes/,
        /versi[oó]n anterior/,
        /historial/,
    ].some(pattern => pattern.test(normalized));
}

export function isReferenceRestoreRequest(message: string): boolean {
    const normalized = message.toLowerCase();
    return isHistoryRestoreRequest(normalized) && /(referenc|bibliograf|url|doi|enlace|link)/.test(normalized);
}

export function buildHeuristicToolPlan(
    message: string,
    options: { sessionId?: string; availableToolNames?: Set<string> },
): ToolCallLike[] | null {
    const toolNames = options.availableToolNames ?? new Set<string>();

    if (!options.sessionId || !isHistoryRestoreRequest(message)) return null;

    if (toolNames.has('read_version_blocks')) {
        return [{
            name: 'read_version_blocks',
            args: isReferenceRestoreRequest(message)
                ? { type: 'Reference', limit: 20 }
                : { limit: 20 },
        }];
    }

    if (toolNames.has('list_document_versions')) {
        return [{ name: 'list_document_versions', args: {} }];
    }

    return null;
}
