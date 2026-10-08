
type ToolCallLike = {
    name: string;
    args: Record<string, unknown>;
};


export function hasRunnableEditOps(call: ToolCallLike): boolean {
    return call.name !== 'edit_document' || (Array.isArray(call.args?.ops) && call.args.ops.length > 0);
}

export function buildCodexFunctionCallItemIdForTest(callId: string): string {
    const normalized = callId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60);
    return normalized.startsWith('fc_') ? normalized : `fc_${normalized}`;
}

