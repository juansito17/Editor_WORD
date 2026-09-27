/**
 * Resolve the index contract declared by a model response/tool call.
 *
 * `ops_are_sequential` belongs at the root of the payload.  Older tool
 * declarations exposed it inside an individual op, so keep that shape as an
 * explicit read-only compatibility path while all new schemas advertise only
 * the root property.
 */
export function resolveOpsAreSequential(payload: unknown): boolean {
    if (!payload || typeof payload !== 'object') return false;

    const record = payload as Record<string, unknown>;
    if (record.ops_are_sequential === true) return true;

    return Array.isArray(record.ops)
        && record.ops.some(op => (
            Boolean(op)
            && typeof op === 'object'
            && (op as Record<string, unknown>).ops_are_sequential === true
        ));
}
