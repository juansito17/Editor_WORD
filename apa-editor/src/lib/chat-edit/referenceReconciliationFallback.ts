import type { EditScope } from '@/lib/prompts';
import { normalizePlannedCalls, type ToolCall } from '@/lib/chat-edit/plannerToolDeclarations';

export function buildReferenceReconciliationFallback(params: {
    message: string;
    editScope: EditScope;
    availableToolNames: Set<string>;
}, plannedCalls: ToolCall[] | null | undefined): ToolCall[] | null {
    const normalized = normalizePlannedCalls(plannedCalls) ?? [];
    if (normalized.length === 0) return null;

    const clarificationToolNames = new Set(['ask_clarification']);
    let reconciled = normalized.filter(call => !clarificationToolNames.has(call.name));
    if (params.availableToolNames.has('fetch_batch_references')) {
        reconciled = reconciled.filter(call => {
            if (call.name !== 'verify_reference_content_APA7') return true;
            const args = (call.args && typeof call.args === 'object') ? call.args : {};
            const hasBlockIndices = Array.isArray(args.blockIndices) && args.blockIndices.length > 0;
            const hasUrls = Array.isArray(args.urls) && args.urls.some(url => typeof url === 'string' && url.trim());
            return hasBlockIndices || hasUrls;
        });
    }
    const conservativeFallbackToolNames = new Set([
        'edit_document',
        'search_document',
        'grep_search',
        'read_blocks',
        'get_document_stats',
        'list_document_versions',
        'read_version_blocks',
        'restore_document_version',
        'compare_document_versions',
        'add_comments',
        'edit_comments',
    ]);
    reconciled = reconciled.filter(call =>
        conservativeFallbackToolNames.has(call.name) || call.name.startsWith('skill_')
    );

    return reconciled.length > 0 ? reconciled : null;
}
