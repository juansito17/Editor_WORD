/**
 * List semantics shared by the Canvas and the Word exporter.
 *
 * A `ListItem` block is one item. Consecutive ListItem blocks form a list; any
 * other block ends it. The item declares its own shape in `metadata`:
 *
 *   level      0-based nesting depth (default 0)
 *   ordered    true = numbered, otherwise bulleted
 *   listStyle  'bullet' | 'decimal' | 'lower-alpha' | 'upper-alpha' | 'lower-roman' | 'upper-roman'
 *              (overrides `ordered`; the default numbering style cycles with the level)
 *   start      first number of the list at that level (default 1)
 *   restart    true = start a new numbering at this item
 *
 * Markers are computed, not stored, so inserting or moving an item renumbers
 * the list in both renderers without rewriting any text.
 */

export type ListStyle = 'bullet' | 'decimal' | 'lower-alpha' | 'upper-alpha' | 'lower-roman' | 'upper-roman';

export type ListMarker = {
    /** Text shown before the item: `•`, `1.`, `a.`, `iv.` … */
    marker: string;
    level: number;
    style: ListStyle;
    /**
     * Word numbering definition for this item and the numbering run it belongs to. Items with the
     * same reference and instance continue one another; a new instance restarts the numbering.
     */
    reference: string;
    instance: number;
    /** First number of the run at this level (1 unless the item declared metadata.start). */
    start: number;
};

/** Name of the Word numbering definition for a list style (and custom first number). */
export function listNumberingReference(style: ListStyle, start = 1): string {
    return start === 1 ? `list-${style}` : `list-${style}-from-${start}`;
}

export const MAX_LIST_LEVEL = 8;
export const LIST_BULLETS = ['•', '◦', '▪'];
const BULLETS = LIST_BULLETS;
const ORDERED_BY_LEVEL: ListStyle[] = ['decimal', 'lower-alpha', 'lower-roman'];
const LIST_STYLES = new Set<ListStyle>(['bullet', 'decimal', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman']);

function metadataOf(block: any): Record<string, unknown> {
    const metadata = block?.metadata;
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata as Record<string, unknown> : {};
}

export function getListItemLevel(block: any): number {
    const level = Number(metadataOf(block).level);
    return Number.isInteger(level) ? Math.min(Math.max(level, 0), MAX_LIST_LEVEL) : 0;
}

/** True when the item declares anything beyond the legacy single-level bullet. */
export function isCustomListItem(block: any): boolean {
    const metadata = metadataOf(block);
    return getListItemLevel(block) > 0
        || metadata.ordered === true
        || (typeof metadata.listStyle === 'string' && metadata.listStyle !== 'bullet');
}

function resolveStyle(block: any, level: number): ListStyle {
    const metadata = metadataOf(block);
    if (typeof metadata.listStyle === 'string' && LIST_STYLES.has(metadata.listStyle as ListStyle)) {
        return metadata.listStyle as ListStyle;
    }
    return metadata.ordered === true ? ORDERED_BY_LEVEL[level % ORDERED_BY_LEVEL.length] : 'bullet';
}

function toAlpha(value: number): string {
    let n = Math.max(1, Math.trunc(value));
    let out = '';
    while (n > 0) {
        n -= 1;
        out = String.fromCharCode(97 + (n % 26)) + out;
        n = Math.floor(n / 26);
    }
    return out;
}

function toRoman(value: number): string {
    const table: Array<[number, string]> = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
    let n = Math.min(Math.max(1, Math.trunc(value)), 3999);
    let out = '';
    for (const [amount, glyph] of table) {
        while (n >= amount) {
            out += glyph;
            n -= amount;
        }
    }
    return out;
}

export function formatListNumber(style: ListStyle, value: number): string {
    switch (style) {
        case 'decimal': return `${Math.trunc(value)}.`;
        case 'lower-alpha': return `${toAlpha(value)}.`;
        case 'upper-alpha': return `${toAlpha(value).toUpperCase()}.`;
        case 'lower-roman': return `${toRoman(value)}.`;
        case 'upper-roman': return `${toRoman(value).toUpperCase()}.`;
        default: return BULLETS[0];
    }
}

const markerCache = new WeakMap<any[], Map<number, ListMarker>>();

/** Same as resolveListMarkers, computed once per blocks array (the Canvas asks per rendered item). */
export function getListMarkersCached(blocks: any[]): Map<number, ListMarker> {
    let markers = markerCache.get(blocks);
    if (!markers) {
        markers = resolveListMarkers(blocks);
        markerCache.set(blocks, markers);
    }
    return markers;
}

/** Marker for a rendered block, tolerating the page-local copies the Canvas paginates. */
export function lookupListMarker(block: any, index: number, allBlocks: any[]): ListMarker | undefined {
    const globalIndex = typeof block?._globalIdx === 'number'
        ? block._globalIdx
        : (() => { const direct = allBlocks.indexOf(block); return direct >= 0 ? direct : index; })();
    return getListMarkersCached(allBlocks).get(globalIndex);
}

/** Marker of every ListItem, keyed by its index in `blocks`. */
export function resolveListMarkers(blocks: any[]): Map<number, ListMarker> {
    const markers = new Map<number, ListMarker>();
    let counters: number[] = [];
    let styles: Array<ListStyle | undefined> = [];
    let starts: number[] = [];
    let references: string[] = [];
    let instances: number[] = [];
    const instanceByReference = new Map<string, number>();

    blocks.forEach((block, index) => {
        if (block?.type !== 'ListItem') {
            counters = [];
            styles = [];
            starts = [];
            references = [];
            instances = [];
            return;
        }

        const level = getListItemLevel(block);
        const style = resolveStyle(block, level);
        const metadata = metadataOf(block);

        // Leaving a nested list discards the numbering of the levels below it.
        counters.length = Math.min(counters.length, level + 1);
        styles.length = Math.min(styles.length, level + 1);
        starts.length = Math.min(starts.length, level + 1);
        references.length = Math.min(references.length, level + 1);
        instances.length = Math.min(instances.length, level + 1);

        const start = Number.isFinite(Number(metadata.start)) ? Math.trunc(Number(metadata.start)) : 1;
        if (counters[level] === undefined || styles[level] !== style || metadata.restart === true) {
            counters[level] = start - 1;
            starts[level] = start;
            references[level] = listNumberingReference(style, start);
            // A new numbering run gets its own instance so Word restarts at the declared first number.
            const instance = (instanceByReference.get(references[level]) ?? 0) + 1;
            instanceByReference.set(references[level], instance);
            instances[level] = instance;
        }
        styles[level] = style;
        counters[level] += 1;

        markers.set(index, {
            marker: style === 'bullet' ? BULLETS[level % BULLETS.length] : formatListNumber(style, counters[level]),
            level,
            style,
            reference: references[level],
            instance: instances[level],
            start: starts[level],
        });
    });

    return markers;
}
