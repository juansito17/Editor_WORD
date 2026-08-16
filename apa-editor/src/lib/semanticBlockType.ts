/**
 * A block type is a label chosen by the model or user, not a closed enum.
 * Keep the transport constraint deliberately structural: it only rules out
 * missing, excessively large, or control-character values that cannot travel
 * safely through JSON, DOCX custom XML, and the Canvas.
 */
export const MAX_SEMANTIC_BLOCK_TYPE_LENGTH = 256;

export function isSemanticBlockType(value: unknown): value is string {
    if (typeof value !== 'string') return false;
    const type = value.trim();
    return type.length > 0
        && type.length <= MAX_SEMANTIC_BLOCK_TYPE_LENGTH
        && !/[\u0000-\u001F\u007F]/.test(type);
}

/**
 * Only use the neutral fallback when the response breaks the block contract.
 * This never categorizes content or converts one valid semantic label into
 * another one.
 */
export function normalizeSemanticBlockType(value: unknown, fallback = 'SemanticBlock'): string {
    return isSemanticBlockType(value) ? value.trim() : fallback;
}

/**
 * `Reference` remains the legacy visual type. A model may instead keep its
 * own type and declare the role explicitly in metadata. This is the only
 * semantic bridge used by Canvas, validation, Word, and editing tools; it
 * never inspects a reference's prose to guess its role.
 */
export function isReferenceSemanticBlock(block: unknown): boolean {
    if (!block || typeof block !== 'object' || Array.isArray(block)) return false;
    const record = block as Record<string, unknown>;
    if (record.type === 'Reference') return true;
    const metadata = record.metadata;
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
    const metadataRecord = metadata as Record<string, unknown>;
    const role = [metadataRecord.semanticRole, metadataRecord.role, metadataRecord.kind]
        .find(value => typeof value === 'string');
    const normalizedRole = typeof role === 'string' ? role.trim().toLocaleLowerCase() : '';
    return normalizedRole === 'reference'
        || normalizedRole === 'references'
        || normalizedRole === 'bibliography'
        || normalizedRole === 'bibliographic-source';
}

const PRESENTATION_METADATA_KEYS = new Set([
    'label', 'title', 'description', 'summary', 'content', 'rows', 'columns',
]);
const MAX_PRESENTATION_DEPTH = 4;
const MAX_PRESENTATION_ITEMS = 100;

export type SemanticMetadataEntry = {
    key: string;
    label: string;
    value: string;
};

export function humanizeSemanticLabel(value: unknown): string {
    const label = String(value ?? 'Bloque semántico')
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .replace(/[_:-]+/g, ' ')
        .trim();
    if (!label) return 'Bloque semántico';
    return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

/**
 * Produces a readable view of arbitrary metadata without assigning it a
 * domain-specific meaning. This keeps a model-defined block understandable
 * in both Canvas and Word.
 */
export function stringifySemanticMetadata(value: unknown, depth = 0): string {
    if (value === null) return 'null';
    if (value === undefined) return '';
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return /^data:/i.test(trimmed) ? '[recurso adjunto]' : trimmed;
    }
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
    if (depth >= MAX_PRESENTATION_DEPTH) return '[estructura anidada]';
    if (Array.isArray(value)) {
        const entries = value
            .slice(0, MAX_PRESENTATION_ITEMS)
            .map(item => stringifySemanticMetadata(item, depth + 1))
            .filter(Boolean);
        return entries.join('; ') + (value.length > MAX_PRESENTATION_ITEMS ? '; …' : '');
    }
    if (typeof value === 'object') {
        const record = value as Record<string, unknown>;
        const entries = Object.entries(record)
            .slice(0, MAX_PRESENTATION_ITEMS)
            .map(([key, nested]) => {
                const formatted = stringifySemanticMetadata(nested, depth + 1);
                return formatted ? `${humanizeSemanticLabel(key)}: ${formatted}` : '';
            })
            .filter(Boolean);
        return entries.join('; ') + (Object.keys(record).length > MAX_PRESENTATION_ITEMS ? '; …' : '');
    }
    return String(value);
}

export function getSemanticMetadataEntries(metadata: unknown): SemanticMetadataEntry[] {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return [];
    return Object.entries(metadata as Record<string, unknown>)
        .filter(([key, value]) => !PRESENTATION_METADATA_KEYS.has(key) && value !== undefined)
        .map(([key, value]) => ({
            key,
            label: humanizeSemanticLabel(key),
            value: stringifySemanticMetadata(value),
        }))
        .filter(entry => Boolean(entry.value));
}
