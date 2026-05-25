import type { ToolCall } from './plannerToolDeclarations';
import { getFetchBatchEndIndex } from './referenceToolCallFilters';

export const LEGACY_REPEATABLE_TOOL_NAMES = new Set([
    'web_search',
    'search_document',
    'read_blocks',
    'list_document_versions',
    'read_version_blocks',
    'edit_document',
    'verify_reference_content_APA7',
    'fetch_batch_references',
]);

export const LEGACY_CITATION_TOOL_NAMES = new Set([
    'correct_in_text_citations',
    'audit_in_text_citations',
    'enforce_parenthetical_citations',
]);

export const LEGACY_DATA_GATHERING_TOOL_NAMES = new Set([
    'web_search',
    'read_blocks',
    'grep_search',
    'search_document',
    'fetch_batch_references',
]);

const LEGACY_TOOL_ORDER = new Map<string, number>([
    ['web_search', 10],
    ['audit_all_links', 20],
    ['check_link_connectivity', 20],
    ['fetch_batch_references', 30],
    ['verify_reference_content_APA7', 30],
    ['correct_references', 40],
    ['correct_in_text_citations', 50],
    ['audit_in_text_citations', 60],
]);

export function filterAlreadyExecutedLegacyCalls(
    calls: ToolCall[] | null | undefined,
    executedToolNames: string[],
    executedToolKeys: Set<string>,
    buildToolExecutionKey: (call: ToolCall) => string,
): ToolCall[] {
    return (calls ?? []).filter(call => {
        if (!LEGACY_REPEATABLE_TOOL_NAMES.has(call.name)) {
            return !executedToolNames.includes(call.name);
        }
        return !executedToolKeys.has(buildToolExecutionKey(call));
    });
}

export function sortLegacyToolCalls(calls: ToolCall[]): ToolCall[] {
    return [...calls].sort((a, b) => (LEGACY_TOOL_ORDER.get(a.name) ?? 100) - (LEGACY_TOOL_ORDER.get(b.name) ?? 100));
}

export function hasLegacyDataGatheringTool(calls: ToolCall[]): boolean {
    return calls.some(call => LEGACY_DATA_GATHERING_TOOL_NAMES.has(call.name));
}

export function dropReadBlocksWhenSearchDocumentPlanned(calls: ToolCall[]): {
    calls: ToolCall[];
    dropped: boolean;
} {
    const hasSearchDocument = calls.some(call => call.name === 'search_document');
    const hasReadBlocks = calls.some(call => call.name === 'read_blocks');
    if (!hasSearchDocument || !hasReadBlocks) {
        return { calls, dropped: false };
    }
    return {
        calls: calls.filter(call => call.name !== 'read_blocks'),
        dropped: true,
    };
}

export function dropCoveredReadBlocks(calls: ToolCall[], fetchedBlockIndices: Set<number>): {
    calls: ToolCall[];
    droppedRanges: string[];
} {
    if (fetchedBlockIndices.size === 0) {
        return { calls, droppedRanges: [] };
    }

    const droppedRanges: string[] = [];
    const filteredCalls = calls.filter(call => {
        if (call.name !== 'read_blocks') {
            return true;
        }
        const from = Number(call.args?.from ?? 0);
        const to = Number(call.args?.to ?? from);
        const allCovered = Array.from({ length: to - from + 1 }, (_, index) => from + index)
            .every(blockIndex => fetchedBlockIndices.has(blockIndex));
        if (allCovered) {
            droppedRanges.push(`${from}-${to}`);
        }
        return !allCovered;
    });

    return { calls: filteredCalls, droppedRanges };
}

export function deferReferenceVerificationDuringGrepSearch(calls: ToolCall[]): {
    calls: ToolCall[];
    deferred: boolean;
} {
    const hasGrepSearch = calls.some(call => call.name === 'grep_search');
    const hasReferenceVerification = calls.some(call => call.name === 'verify_reference_content_APA7');
    if (!hasGrepSearch || !hasReferenceVerification) {
        return { calls, deferred: false };
    }

    return {
        calls: calls.filter(call => call.name !== 'verify_reference_content_APA7'),
        deferred: true,
    };
}

export function addNextReferenceBatchIfNeeded(params: {
    calls: ToolCall[];
    referenceCount: number;
    fetchedReferenceEndIndex: number;
    availableToolNames: Set<string>;
    batchSize?: number;
}): {
    calls: ToolCall[];
    added: boolean;
} {
    const hasReferenceBatchThisRound = params.calls.some(call => call.name === 'fetch_batch_references');
    if (
        params.referenceCount <= 0
        || params.fetchedReferenceEndIndex <= 0
        || params.fetchedReferenceEndIndex >= params.referenceCount
        || hasReferenceBatchThisRound
        || !params.availableToolNames.has('fetch_batch_references')
    ) {
        return { calls: params.calls, added: false };
    }

    return {
        calls: [
            ...params.calls,
            {
                name: 'fetch_batch_references',
                args: { startIndex: params.fetchedReferenceEndIndex, limit: params.batchSize ?? 10 },
            },
        ],
        added: true,
    };
}

export function deferFinalCorrectionsUntilReferenceBatchesComplete(params: {
    calls: ToolCall[];
    referenceCount: number;
    fetchedReferenceEndIndex: number;
}): {
    calls: ToolCall[];
    referenceBatchWorkActive: boolean;
    referenceBatchesCompleteAfterRound: boolean;
    plannedReferenceFetchEnd: number;
    deferredCorrections: boolean;
} {
    const plannedReferenceFetchEnd = Math.max(
        params.fetchedReferenceEndIndex,
        ...params.calls
            .map(call => getFetchBatchEndIndex(call, params.referenceCount))
            .filter((value): value is number => typeof value === 'number'),
    );
    const referenceBatchWorkActive = params.referenceCount > 0
        && (params.fetchedReferenceEndIndex > 0 || params.calls.some(call => call.name === 'fetch_batch_references'));
    const referenceBatchesCompleteAfterRound = !referenceBatchWorkActive || plannedReferenceFetchEnd >= params.referenceCount;

    if (!referenceBatchWorkActive || referenceBatchesCompleteAfterRound) {
        return {
            calls: params.calls,
            referenceBatchWorkActive,
            referenceBatchesCompleteAfterRound,
            plannedReferenceFetchEnd,
            deferredCorrections: false,
        };
    }

    const deferredCorrections = params.calls.some(call =>
        call.name === 'correct_references'
        || LEGACY_CITATION_TOOL_NAMES.has(call.name)
        || call.name.startsWith('skill_'),
    );

    return {
        calls: params.calls.filter(call =>
            call.name !== 'correct_references'
            && !LEGACY_CITATION_TOOL_NAMES.has(call.name)
            && !call.name.startsWith('skill_')
        ),
        referenceBatchWorkActive,
        referenceBatchesCompleteAfterRound,
        plannedReferenceFetchEnd,
        deferredCorrections,
    };
}

export function reconcileInTextCitationToolCalls(params: {
    calls: ToolCall[];
    inTextCitationValidationRequested: boolean;
    referenceCorrectionRequested: boolean;
    referenceCorrectionDone: boolean;
    correctInTextCitationRequested: boolean;
    auditInTextCitationRequested: boolean;
    citationCorrectionDone: boolean;
    citationAuditResult?: {
        unmatchedCitations?: number;
        issues?: unknown[];
    } | null;
    availableToolNames: Set<string>;
    executedToolNames: string[];
}): {
    calls: ToolCall[];
    correctInTextCitationRequested: boolean;
    forcedCorrection: boolean;
} {
    if (!params.inTextCitationValidationRequested) {
        return {
            calls: params.calls,
            correctInTextCitationRequested: params.correctInTextCitationRequested,
            forcedCorrection: false,
        };
    }

    const referenceCorrectionPending = params.referenceCorrectionRequested && !params.referenceCorrectionDone;
    if (referenceCorrectionPending) {
        return {
            calls: params.calls.filter(call => !LEGACY_CITATION_TOOL_NAMES.has(call.name)),
            correctInTextCitationRequested: params.correctInTextCitationRequested,
            forcedCorrection: false,
        };
    }

    const auditHasIssues = Boolean(params.citationAuditResult && (
        (params.citationAuditResult.unmatchedCitations ?? 0) > 0
        || (params.citationAuditResult.issues?.length ?? 0) > 0
    ));
    const forcedCorrection = auditHasIssues && !params.citationCorrectionDone;
    const calls = [...params.calls];
    let correctInTextCitationRequested = params.correctInTextCitationRequested;

    if (
        (correctInTextCitationRequested || forcedCorrection)
        && params.availableToolNames.has('correct_in_text_citations')
        && !params.executedToolNames.includes('correct_in_text_citations')
        && !calls.some(call => call.name === 'correct_in_text_citations')
    ) {
        calls.push({ name: 'correct_in_text_citations', args: {} });
        if (forcedCorrection) {
            correctInTextCitationRequested = true;
        }
    }

    if (
        params.auditInTextCitationRequested
        && params.availableToolNames.has('audit_in_text_citations')
        && !params.executedToolNames.includes('audit_in_text_citations')
        && !calls.some(call => call.name === 'audit_in_text_citations')
    ) {
        calls.push({ name: 'audit_in_text_citations', args: {} });
    }

    return {
        calls,
        correctInTextCitationRequested,
        forcedCorrection,
    };
}

export function reconcileLongFormPlanningToolCall(params: {
    calls: ToolCall[];
    longFormToolApplied: boolean;
    aiLongFormPlan?: { pages: unknown } | null;
    topic: string;
}): {
    calls: ToolCall[];
    blocked: boolean;
    added: boolean;
} {
    if (hasLegacyDataGatheringTool(params.calls)) {
        const hasLongFormPlanCall = params.calls.some(call => call.name === 'plan_long_form_writing');
        if (!hasLongFormPlanCall) {
            return { calls: params.calls, blocked: false, added: false };
        }
        return {
            calls: params.calls.filter(call => call.name !== 'plan_long_form_writing'),
            blocked: true,
            added: false,
        };
    }

    if (
        params.longFormToolApplied
        || !params.aiLongFormPlan
        || params.calls.some(call => call.name === 'plan_long_form_writing')
    ) {
        return { calls: params.calls, blocked: false, added: false };
    }

    return {
        calls: [
            ...params.calls,
            {
                name: 'plan_long_form_writing',
                args: {
                    pages: params.aiLongFormPlan.pages,
                    topic: params.topic,
                },
            },
        ],
        blocked: false,
        added: true,
    };
}
