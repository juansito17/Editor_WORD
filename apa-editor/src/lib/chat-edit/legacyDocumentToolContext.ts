import type { ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';

export function appendLegacyDocumentToolContext(params: {
    call: ToolCall;
    result: string;
    toolResultEntry: string;
    documentToolContext: string;
    documentToolKeys: Set<string>;
    documentReadRanges: Set<string>;
    fetchedBlockIndices: Set<number>;
}): string {
    if (params.call.name !== 'search_document' && params.call.name !== 'read_blocks') {
        return params.documentToolContext;
    }

    const dedupKey = `${params.call.name}:${JSON.stringify(params.call.args)}`;
    let alreadyCovered = params.documentToolKeys.has(dedupKey);

    if (!alreadyCovered && params.call.name === 'read_blocks') {
        const newFrom = Number(params.call.args?.from ?? 0);
        const newTo = Number(params.call.args?.to ?? 0);
        for (const existingKey of params.documentToolKeys) {
            if (!existingKey.startsWith('read_blocks:')) continue;
            try {
                const existingArgs = JSON.parse(existingKey.replace('read_blocks:', ''));
                const exFrom = Number(existingArgs.from ?? 0);
                const exTo = Number(existingArgs.to ?? 0);
                if (newFrom >= exFrom && newTo <= exTo) {
                    alreadyCovered = true;
                    break;
                }
            } catch {
                // Ignore malformed historical keys and keep the current result usable.
            }
        }
    }

    if (alreadyCovered) return params.documentToolContext;

    params.documentToolKeys.add(dedupKey);
    if (params.call.name === 'read_blocks') {
        const rbFrom = Number(params.call.args?.from ?? 0);
        const rbTo = Number(params.call.args?.to ?? 0);
        params.documentReadRanges.add(`${rbFrom}-${rbTo}`);
        for (let i = rbFrom; i <= rbTo; i++) params.fetchedBlockIndices.add(i);
    }

    if (params.call.name === 'search_document') {
        const idxMatches = params.result.matchAll(/>>>\s*\[(\d+)\]/g);
        for (const match of idxMatches) params.fetchedBlockIndices.add(Number(match[1]));
    }

    return params.documentToolContext + params.toolResultEntry;
}
