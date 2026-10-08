/**
 * Pure helpers shared by the Canvas, the Word exporter, the validator and the
 * AI context for IEEE 830 (SRS) documents: automatic multilevel heading
 * numbering ("1", "1.1", "1.1.1") and section depth.
 *
 * Numbering is never stored in a block's text. Word computes it with a
 * multilevel list; the Canvas replicates it with these counters.
 */

export const SRS_MAX_HEADING_LEVEL = 5;
/** Deepest heading level listed in the table of contents. */
export const SRS_TOC_MAX_LEVEL = 3;

const TWIPS_PER_PX = 15; // 1440 twips per inch / 96 px per inch

export function twipsToPx(twips: number): number {
    return twips / TWIPS_PER_PX;
}

export type SrsHeadingLayout = {
    level: number;
    fontSizePt: number;
    /** Where the number starts and where the heading text starts, in twips. */
    numberAtTwips: number;
    textAtTwips: number;
};

/** Heading metrics taken from the template (Heading 1-3) and extended to level 5. */
export const SRS_HEADING_LAYOUT: readonly SrsHeadingLayout[] = [
    { level: 1, fontSizePt: 16, numberAtTwips: 0, textAtTwips: 360 },
    { level: 2, fontSizePt: 14, numberAtTwips: 600, textAtTwips: 1320 },
    { level: 3, fontSizePt: 13, numberAtTwips: 1200, textAtTwips: 1920 },
    { level: 4, fontSizePt: 12, numberAtTwips: 1800, textAtTwips: 2880 },
    { level: 5, fontSizePt: 11, numberAtTwips: 2520, textAtTwips: 3720 },
];

/** Left indent of body text under a section of the given depth (0 = before any heading). */
export const SRS_BODY_INDENT_TWIPS: readonly number[] = [0, 360, 600, 1200, 1800, 2520];

export function getSrsHeadingLayout(level: number): SrsHeadingLayout {
    const index = Math.min(Math.max(level, 1), SRS_MAX_HEADING_LEVEL) - 1;
    return SRS_HEADING_LAYOUT[index];
}

export function getSrsBodyIndentTwips(depth: number): number {
    const index = Math.min(Math.max(depth, 0), SRS_BODY_INDENT_TWIPS.length - 1);
    return SRS_BODY_INDENT_TWIPS[index];
}

/**
 * Left indent of a table under a section of the given depth. The template
 * indents the tables of a numbered subsection like its text (703 twips under
 * a Heading 2); the front-matter tables (document control, signatures) span
 * the whole text width.
 */
export function getSrsTableIndentTwips(depth: number): number {
    return depth <= 1 ? 0 : getSrsBodyIndentTwips(depth) + 103;
}

/** Returns 1-5 for Heading1-Heading5 (and 1 for ReferenceHeading), otherwise 0. */
export function getSrsHeadingLevel(block: any): number {
    const type = typeof block?.type === 'string' ? block.type : '';
    const match = /^Heading([1-5])$/.exec(type);
    if (match) return Number(match[1]);
    return type === 'ReferenceHeading' ? 1 : 0;
}

/**
 * Numbered unless the model declared `metadata.presentation.numbered: false`.
 * A bibliography heading is a structural heading that never carries a number.
 */
export function isSrsHeadingNumbered(block: any): boolean {
    if (block?.type === 'ReferenceHeading') return false;
    if (getSrsHeadingLevel(block) === 0) return false;
    return block?.metadata?.presentation?.numbered !== false;
}

export type SrsStructure = {
    /** Block index -> "1.2.3" for numbered headings. */
    numbers: Map<number, string>;
    /** Block index -> heading level (1-5) for every heading, numbered or not. */
    levels: Map<number, number>;
    /** Section depth of each block: the level of the closest preceding heading. */
    depths: number[];
};

/**
 * Computes numbers and depths in one pass. An unnumbered heading does not
 * touch the counters (same as a Word paragraph without list numbering). A
 * skipped intermediate level keeps its counter at 0, so H1 followed directly
 * by H3 yields "1.0.1".
 */
export function computeSrsStructure(blocks: any[]): SrsStructure {
    const numbers = new Map<number, string>();
    const levels = new Map<number, number>();
    const depths: number[] = [];
    const counters = new Array<number>(SRS_MAX_HEADING_LEVEL).fill(0);
    let depth = 0;

    (Array.isArray(blocks) ? blocks : []).forEach((block, index) => {
        const level = getSrsHeadingLevel(block);
        if (level > 0) {
            levels.set(index, level);
            depth = level;
            if (isSrsHeadingNumbered(block)) {
                counters[level - 1] += 1;
                for (let deeper = level; deeper < SRS_MAX_HEADING_LEVEL; deeper += 1) counters[deeper] = 0;
                numbers.set(index, counters.slice(0, level).join('.'));
            }
        }
        depths.push(depth);
    });

    return { numbers, levels, depths };
}

export function computeHeadingNumbers(blocks: any[]): Map<number, string> {
    return computeSrsStructure(blocks).numbers;
}

export type SrsTocEntry = {
    index: number;
    level: number;
    /** Empty for unnumbered headings. */
    number: string;
    text: string;
};

/** Entries of the SRS table of contents (levels 1-3, numbered or not). */
export function buildSrsTocEntries(blocks: any[]): SrsTocEntry[] {
    const { numbers, levels } = computeSrsStructure(blocks);
    const entries: SrsTocEntry[] = [];
    levels.forEach((level, index) => {
        if (level > SRS_TOC_MAX_LEVEL) return;
        const text = String(blocks[index]?.text ?? '').trim();
        if (!text) return;
        entries.push({ index, level, number: numbers.get(index) ?? '', text });
    });
    return entries;
}

/** Space after a body paragraph in an SRS (6 pt). */
export const SRS_PARAGRAPH_SPACING_AFTER_TWIPS = 120;

const structureCache = new WeakMap<object, SrsStructure>();

/** Same as `computeSrsStructure`, memoized per block array (the Canvas renders every block of one array). */
export function getSrsStructureCached(blocks: any[]): SrsStructure {
    if (!Array.isArray(blocks)) return computeSrsStructure([]);
    let structure = structureCache.get(blocks);
    if (!structure) {
        structure = computeSrsStructure(blocks);
        structureCache.set(blocks, structure);
    }
    return structure;
}
