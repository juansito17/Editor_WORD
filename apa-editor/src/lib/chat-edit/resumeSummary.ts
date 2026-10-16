import type { ToolCall } from './plannerToolDeclarations';
import { toolStepInfo } from './toolStepPresentation';

/** One tool call of the turn and whether it failed. */
export interface ExecutedToolCall {
    call: ToolCall;
    failed: boolean;
}

const MAX_SUMMARY_CHARS = 6000;
const MAX_OPS_PER_EDIT = 12;

function snippet(value: unknown, limit = 90): string {
    if (typeof value !== 'string') return '';
    const text = value.replace(/\s+/g, ' ').trim();
    if (!text) return '';
    return `"${text.length > limit ? `${text.slice(0, limit)}…` : text}"`;
}

/** Where an op points: block index, heading or id. */
function opTarget(op: Record<string, any>): string {
    if (typeof op.index === 'number') return `bloque ${op.index}`;
    if (typeof op.after === 'number') return `tras bloque ${op.after}`;
    if (typeof op.from === 'number' && typeof op.to === 'number') return `bloque ${op.from} → ${op.to}`;
    if (typeof op.heading === 'string') return `sección ${snippet(op.heading, 60)}`;
    if (typeof op.id === 'string') return `id ${op.id}`;
    return '';
}

/** One op of an edit, with what it wrote, so a later turn can recognize it in the document. */
function describeOp(op: unknown): string {
    if (!op || typeof op !== 'object') return '';
    const record = op as Record<string, any>;
    const kind = typeof record.op === 'string' ? record.op : 'modify';
    const target = opTarget(record);
    let content = '';
    if (record.block && typeof record.block === 'object') {
        content = `${typeof record.block.type === 'string' ? `${record.block.type} ` : ''}${snippet(record.block.text)}`.trim();
    } else if (Array.isArray(record.blocks) && record.blocks.length > 0) {
        content = `${record.blocks.length} bloque(s), desde ${snippet(record.blocks[0]?.text)}`;
    } else if (typeof record.search === 'string') {
        content = `${snippet(record.search, 50)} → ${snippet(record.replace, 50) || '""'}`;
    }
    return [kind, target, content].filter(Boolean).join(' · ');
}

function describeEdit(call: ToolCall): string[] {
    const { label, detail } = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
    if (call.name !== 'edit_document') return [`- ${label}${detail ? ` (${detail})` : ''}`];
    const ops: unknown[] = Array.isArray(call.args?.ops) ? call.args.ops as unknown[] : [];
    const lines = ops.slice(0, MAX_OPS_PER_EDIT).map(op => `  - ${describeOp(op)}`).filter(line => line.trim() !== '-');
    if (ops.length > MAX_OPS_PER_EDIT) lines.push(`  - … y ${ops.length - MAX_OPS_PER_EDIT} operación(es) más`);
    return [`- ${label} (${ops.length} op${ops.length === 1 ? '' : 's'}):`, ...lines];
}

/**
 * What an unfinished turn already did, for the turn that continues it: the
 * edits in order (with the text they wrote) and the rest of the work counted
 * by kind. Without it the next turn only sees the final answer text and would
 * redo or skip work.
 */
export function buildResumeSummary(executed: ExecutedToolCall[], editToolNames: ReadonlySet<string>): string {
    const edits: string[] = [];
    const other = new Map<string, number>();
    let failedCount = 0;
    for (const { call, failed } of executed) {
        if (failed) {
            failedCount++;
            continue;
        }
        if (editToolNames.has(call.name)) {
            edits.push(...describeEdit(call));
        } else {
            const { label } = toolStepInfo(call.name, call.args as Record<string, unknown> | undefined);
            other.set(label, (other.get(label) ?? 0) + 1);
        }
    }

    const sections: string[] = [];
    sections.push(edits.length > 0
        ? `Cambios ya aplicados al documento (no los repitas):\n${edits.join('\n')}`
        : 'No se llegó a aplicar ningún cambio al documento.');
    if (other.size > 0) {
        sections.push(`Otras acciones hechas: ${[...other].map(([label, count]) => count > 1 ? `${label} ×${count}` : label).join(', ')}.`);
    }
    if (failedCount > 0) sections.push(`${failedCount} acción(es) fallaron y no tuvieron efecto.`);

    let summary = sections.join('\n\n');
    if (summary.length > MAX_SUMMARY_CHARS) summary = `${summary.slice(0, MAX_SUMMARY_CHARS)}\n… (resumen recortado)`;
    return summary;
}
