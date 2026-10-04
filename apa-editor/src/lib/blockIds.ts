/**
 * Stable block identity.
 *
 * Positional indices drift as soon as a block is inserted, deleted or moved, so
 * a model that addresses blocks only by index has to be reindexed after the
 * fact. An `id` survives edits, moves and round-trips through the embedded DOCX
 * state, so operations can target a block directly.
 *
 * Ids are opaque to the runtime: nothing is inferred from their content.
 */

const ID_PREFIX = 'b-';
const ID_RANDOM_LENGTH = 8;
const MAX_BLOCK_ID_LENGTH = 128;

function randomToken(): string {
    const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (cryptoApi?.randomUUID) return cryptoApi.randomUUID().replace(/-/g, '').slice(0, ID_RANDOM_LENGTH);
    let token = '';
    while (token.length < ID_RANDOM_LENGTH) token += Math.random().toString(36).slice(2);
    return token.slice(0, ID_RANDOM_LENGTH);
}

export function isBlockId(value: unknown): value is string {
    return typeof value === 'string'
        && value.trim().length > 0
        && value.length <= MAX_BLOCK_ID_LENGTH
        && !/[\u0000-\u001F\u007F]/.test(value);
}

export function createBlockId(taken?: ReadonlySet<string>): string {
    let id = `${ID_PREFIX}${randomToken()}`;
    while (taken?.has(id)) id = `${ID_PREFIX}${randomToken()}`;
    return id;
}

/** FNV-1a (32 bit): small, dependency-free and identical on server and client. */
function hashContent(value: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(36).padStart(7, '0');
}

/**
 * Id for a block that has none. It is derived from the block's own content so
 * that the same document yields the same ids on every request, even when the
 * ids were never returned to (and stored by) the client. Equal blocks are told
 * apart by an occurrence suffix. Once a block is edited and returned, its id is
 * persisted explicitly and no longer depends on its content.
 */
function deriveBlockId(block: Record<string, unknown>, taken: ReadonlySet<string>): string {
    let serialized = '';
    try {
        const { id: _ignored, ...rest } = block;
        serialized = JSON.stringify(rest);
    } catch {
        serialized = String(block.type ?? '');
    }
    const base = `${ID_PREFIX}${hashContent(serialized)}`;
    let candidate = base;
    for (let occurrence = 2; taken.has(candidate); occurrence++) candidate = `${base}-${occurrence}`;
    return candidate;
}

/**
 * Returns the blocks with a unique, valid `id` on every object block.
 *
 * Existing ids are kept. A missing, invalid or duplicated id is replaced (the
 * first occurrence of a duplicate keeps it) by an id derived deterministically
 * from the block content. When nothing needs to change the same array instance
 * is returned, so callers can rely on identity checks.
 */
export function ensureBlockIds<T>(blocks: T[]): T[] {
    if (!Array.isArray(blocks)) return blocks;

    // First pass: ids that are already valid and unique keep their owner, so a derived id
    // can never steal one that appears later in the document.
    const taken = new Set<string>();
    const keeps = blocks.map(block => {
        if (!block || typeof block !== 'object' || Array.isArray(block)) return true;
        const id = (block as Record<string, unknown>).id;
        if (isBlockId(id) && !taken.has(id)) {
            taken.add(id);
            return true;
        }
        return false;
    });

    let changed = false;
    const next = blocks.map((block, index) => {
        if (keeps[index]) return block;
        changed = true;
        const record = block as Record<string, unknown>;
        const id = deriveBlockId(record, taken);
        taken.add(id);
        return { ...record, id } as T;
    });
    return changed ? next : blocks;
}

export function findBlockIndexById(blocks: ReadonlyArray<unknown>, id: unknown): number {
    if (!isBlockId(id)) return -1;
    return blocks.findIndex(block => Boolean(block) && typeof block === 'object' && (block as { id?: unknown }).id === id);
}

/** Short, human/model-readable handle used in outlines and tool listings. */
export function formatBlockHandle(block: unknown): string {
    const id = block && typeof block === 'object' ? (block as { id?: unknown }).id : undefined;
    return isBlockId(id) ? `#${id}` : '';
}

/** Ensures every block inserted by an operation is addressable straight away. */
export function withFreshBlockId<T extends Record<string, unknown>>(block: T, existing: ReadonlyArray<unknown>): T {
    if (!block || typeof block !== 'object') return block;
    if (isBlockId(block.id) && findBlockIndexById(existing, block.id) === -1) return block;
    const taken = new Set<string>();
    for (const item of existing) {
        const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
        if (isBlockId(id)) taken.add(id);
    }
    return { ...block, id: createBlockId(taken) };
}
