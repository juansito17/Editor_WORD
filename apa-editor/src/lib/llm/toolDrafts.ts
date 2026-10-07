/**
 * A tool call the model is still writing. A large edit takes the model minutes
 * to generate and milliseconds to apply, so providers that stream function
 * arguments report the call while it grows (opt-in via `emitToolDrafts`); the
 * agent loop shows it as a running step instead of a silent gap.
 */
export const TOOL_DRAFT_CHUNK_PREFIX = '\x00TOOL_DRAFT\x00';
const DRAFT_INTERVAL_MS = 400;

export interface ToolDraft {
    /** Stable within one model turn; `id` is the call id once the provider knows it. */
    key: string;
    id?: string;
    name: string;
    /** Characters of argument JSON written so far. */
    chars: number;
    /** `"op":` entries written so far (edit_document batches). */
    ops: number;
}

export function countDraftOps(argumentsJson: string): number {
    return argumentsJson.match(/"op"\s*:/g)?.length ?? 0;
}

export function parseToolDraftChunk(chunk: string): ToolDraft | null {
    if (!chunk.startsWith(TOOL_DRAFT_CHUNK_PREFIX)) return null;
    try {
        const draft = JSON.parse(chunk.slice(TOOL_DRAFT_CHUNK_PREFIX.length));
        if (typeof draft?.key !== 'string' || typeof draft?.name !== 'string' || !draft.name) return null;
        return {
            key: draft.key,
            ...(typeof draft.id === 'string' ? { id: draft.id } : {}),
            name: draft.name,
            chars: Number(draft.chars) || 0,
            ops: Number(draft.ops) || 0,
        };
    } catch {
        return null;
    }
}

/** Accumulates argument deltas per call and emits throttled draft chunks. */
export class ToolDraftTracker {
    private readonly drafts = new Map<string, { id?: string; name: string; args: string; sentAt?: number; sentChars: number }>();

    constructor(private readonly now: () => number = Date.now, private readonly intervalMs = DRAFT_INTERVAL_MS) {}

    update(key: string, patch: { id?: string; name?: string; args?: string }): void {
        const draft = this.drafts.get(key) ?? { name: '', args: '', sentChars: -1 };
        if (patch.id) draft.id = patch.id;
        if (patch.name && !draft.name) draft.name = patch.name;
        if (patch.args) draft.args += patch.args;
        this.drafts.set(key, draft);
    }

    delete(key: string): void {
        this.drafts.delete(key);
    }

    clear(): void {
        this.drafts.clear();
    }

    /** Chunks for the drafts that grew; the first sighting is reported at once, then at most once per interval. */
    *take(): Generator<string> {
        const now = this.now();
        for (const [key, draft] of this.drafts) {
            if (!draft.name || draft.args.length === draft.sentChars) continue;
            if (draft.sentAt !== undefined && now - draft.sentAt < this.intervalMs) continue;
            draft.sentAt = now;
            draft.sentChars = draft.args.length;
            const payload: ToolDraft = { key, ...(draft.id ? { id: draft.id } : {}), name: draft.name, chars: draft.args.length, ops: countDraftOps(draft.args) };
            yield `${TOOL_DRAFT_CHUNK_PREFIX}${JSON.stringify(payload)}`;
        }
    }
}
