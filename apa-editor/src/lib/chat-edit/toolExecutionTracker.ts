import { guardAggregateToolContext } from './toolResultGuards';

type ToolCallLike = {
    name: string;
    args: Record<string, unknown>;
};

export type ToolExecutionStatus = 'planned' | 'running' | 'succeeded' | 'failed' | 'skipped';

export type ToolExecutionRecord = {
    key: string;
    name: string;
    loop: number;
    status: ToolExecutionStatus;
    argsPreview: string;
    startedAt?: number;
    durationMs?: number;
    resultLength?: number;
    error?: string;
};

function normalizePlannerTextArg(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return null;
    return trimmed;
}

export function buildToolExecutionKey(call: ToolCallLike): string {
    const args = (call.args && typeof call.args === 'object' && !Array.isArray(call.args))
        ? call.args as Record<string, unknown>
        : {};

    if (call.name === 'web_search' || call.name === 'search_document') {
        const query = normalizePlannerTextArg(args.query);
        const type = normalizePlannerTextArg(args.type);
        return `${call.name}:${query ?? ''}:${type ?? ''}`;
    }

    if (call.name === 'grep_search') {
        const regex = normalizePlannerTextArg(args.regex);
        const type = normalizePlannerTextArg(args.type);
        return `${call.name}:${regex ?? ''}:${type ?? ''}:${args.case_insensitive === false ? 'case' : 'nocase'}`;
    }

    if (call.name === 'read_blocks') {
        const fromRaw = args.from ?? args.start ?? 0;
        const toRaw = args.to ?? args.end ?? fromRaw;
        const from = Number(fromRaw);
        const to = Number(toRaw);
        return `${call.name}:${from}-${to}`;
    }

    if (call.name === 'check_link_connectivity') {
        const query = normalizePlannerTextArg(args.query);
        const urls = Array.isArray(args.urls)
            ? (args.urls as unknown[])
                .map(item => typeof item === 'string' ? item.trim() : '')
                .filter(Boolean)
                .sort()
            : [];
        return `${call.name}:${query ?? ''}:${urls.join('|')}`;
    }

    if (call.name === 'verify_reference_content_APA7') {
        const startIndex = Number(args.startIndex ?? args.start ?? 0);
        const limit = Number(args.limit ?? 10);
        const urls = Array.isArray(args.urls)
            ? (args.urls as unknown[])
                .map(item => typeof item === 'string' ? item.trim() : '')
                .filter(Boolean)
                .sort()
            : [];
        const blockIndices = Array.isArray(args.blockIndices)
            ? (args.blockIndices as unknown[]).map(Number).filter(Number.isFinite).sort((a, b) => a - b)
            : [];
        return `${call.name}:${startIndex}:${limit}:${blockIndices.join(',')}:${urls.join('|')}`;
    }

    if (call.name === 'fetch_batch_references') {
        const startIndex = Number(args.startIndex ?? args.start ?? 0);
        const limit = Number(args.limit ?? 10);
        return `${call.name}:${startIndex}:${limit}`;
    }

    if (call.name === 'read_version_blocks') {
        return `${call.name}:${normalizePlannerTextArg(args.versionId) ?? 'latest'}:${normalizePlannerTextArg(args.type) ?? ''}:${normalizePlannerTextArg(args.query) ?? ''}`;
    }

    return `${call.name}:${JSON.stringify(args)}`;
}

export function appendLegacyToolContext(params: {
    toolContextStr: string;
    call: ToolCallLike;
    entry: string;
    executedToolNames: string[];
    executedToolKeys: Set<string>;
    guardReason?: string;
}): string {
    markLegacyToolExecuted(params.call, params.executedToolNames, params.executedToolKeys);
    return guardAggregateToolContext(
        params.toolContextStr + params.entry,
        params.guardReason ?? 'tool-result',
    );
}

export function markLegacyToolExecuted(
    call: ToolCallLike,
    executedToolNames: string[],
    executedToolKeys: Set<string>,
): void {
    executedToolNames.push(call.name);
    executedToolKeys.add(buildToolExecutionKey(call));
}

export function formatLegacyToolContextEntry(params: {
    toolName: string;
    lines: string[];
}): string {
    return [
        '',
        `━━━ HERRAMIENTA: ${params.toolName} ━━━`,
        ...params.lines,
        `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    ].filter(Boolean).join('\n');
}

export function appendLegacyToolFailureContext(params: {
    toolContextStr: string;
    toolName: string;
    detail: string;
}): string {
    return guardAggregateToolContext(
        `${params.toolContextStr}\n\n[HERRAMIENTA ${params.toolName} FALLÓ]: ${params.detail}`,
        'tool-error',
    );
}

export function appendLegacySystemContext(params: {
    toolContextStr: string;
    message: string;
    guardReason: string;
}): string {
    return guardAggregateToolContext(
        `${params.toolContextStr}\n\n${params.message}`,
        params.guardReason,
    );
}

export function hasNonEmptyStringArrayArg(call: ToolCallLike, key: string): boolean {
    const value = call.args?.[key];
    return Array.isArray(value) && value.some(item => typeof item === 'string' && item.trim().length > 0);
}

export function hasRunnableEditOps(call: ToolCallLike): boolean {
    return call.name !== 'edit_document' || (Array.isArray(call.args?.ops) && call.args.ops.length > 0);
}

export function buildLocalReferenceTextPatchPlanForTest(patch: {
    search?: unknown;
    replace?: unknown;
    blockType?: unknown;
}): ToolCallLike[] | null {
    const search = typeof patch.search === 'string' ? patch.search : '';
    const replace = typeof patch.replace === 'string' ? patch.replace : '';
    const blockType = typeof patch.blockType === 'string' && patch.blockType.trim()
        ? patch.blockType.trim()
        : undefined;
    if (!search) return null;
    return [{
        name: 'edit_document',
        args: {
            ops: [{
                op: 'patch_text_all',
                search,
                replace,
                ...(blockType ? { type: blockType } : {}),
            }],
        },
    }];
}

export function buildCodexFunctionCallItemIdForTest(callId: string): string {
    const normalized = callId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
    return normalized.startsWith('fc_') ? normalized : `fc_${normalized}`;
}

function previewToolArgs(args: Record<string, unknown> | undefined): string {
    if (!args || Object.keys(args).length === 0) return '{}';
    const raw = JSON.stringify(args);
    return raw.length > 180 ? `${raw.slice(0, 180)}...` : raw;
}

export function recordToolExecution(
    records: ToolExecutionRecord[],
    byKey: Map<string, ToolExecutionRecord>,
    call: ToolCallLike,
    status: ToolExecutionStatus,
    loop: number,
    detail: { resultLength?: number; error?: string } = {},
): ToolExecutionRecord {
    const key = buildToolExecutionKey(call);
    let record = byKey.get(key);
    if (!record) {
        record = {
            key,
            name: call.name,
            loop,
            status: 'planned',
            argsPreview: previewToolArgs(call.args),
        };
        records.push(record);
        byKey.set(key, record);
    }

    if (status === 'running' && !record.startedAt) {
        record.startedAt = Date.now();
    }
    if (status === 'succeeded' || status === 'failed' || status === 'skipped') {
        record.durationMs = record.startedAt ? Date.now() - record.startedAt : record.durationMs;
    }
    record.status = status;
    if (typeof detail.resultLength === 'number') record.resultLength = detail.resultLength;
    if (detail.error) record.error = detail.error;
    return record;
}

export function buildToolExecutionEvidence(records: ToolExecutionRecord[]): string[] {
    if (records.length === 0) return ['- Herramientas planeadas: ninguna.'];

    const counts = records.reduce((acc, record) => {
        acc[record.status] = (acc[record.status] ?? 0) + 1;
        return acc;
    }, {} as Record<ToolExecutionStatus, number>);
    const succeededNames = records
        .filter(record => record.status === 'succeeded')
        .map(record => record.name);
    const incomplete = records.filter(record => record.status !== 'succeeded');

    return [
        `- Herramientas planeadas: ${records.length}.`,
        `- Herramientas con resultado real: ${counts.succeeded ?? 0}${succeededNames.length > 0 ? ` (${Array.from(new Set(succeededNames)).join(', ')})` : ''}.`,
        `- Herramientas sin resultado exitoso: ${incomplete.length > 0 ? incomplete.map(record => `${record.name}:${record.status}${record.error ? ` (${record.error.slice(0, 80)})` : ''}`).join(' | ') : 'ninguna'}.`,
    ];
}

export function buildToolExecutionPendingItems(records: ToolExecutionRecord[]): string[] {
    return records
        .filter(record => record.status !== 'succeeded')
        .map(record => {
            if (record.status === 'failed') return `La herramienta ${record.name} fallo; no afirmes que esa parte quedo completada.`;
            if (record.status === 'skipped') return `La herramienta ${record.name} no produjo resultado util; no uses esa parte como evidencia.`;
            return `La herramienta ${record.name} quedo en estado ${record.status}; no afirmes que esa accion termino.`;
        });
}
