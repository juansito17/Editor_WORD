import type { PageGeometry } from './documentFormat';

/**
 * Page setup declared in the document (`metadata.documentPresentation.layout`),
 * read identically by the Canvas and the Word exporter:
 *
 *   marginInches  one margin for the four sides (legacy key)
 *   margins       { top, right, bottom, left } - a number is inches, a string carries
 *                 its unit: "2.5cm", "25mm", "1in", "72pt". Omitted sides keep marginInches.
 *   pageSize      "letter" | "a4" | "legal" | "a5" | { widthIn, heightIn }
 *   orientation   "portrait" | "landscape"
 *
 * Nothing is inferred: when a key is absent the format's own page setup stays.
 */

export type PageMarginsIn = { top: number; right: number; bottom: number; left: number };

export type PageLayoutOverride = {
    margins?: PageMarginsIn;
    /** Portrait dimensions in inches. */
    size?: { widthIn: number; heightIn: number; label: string };
    orientation?: 'portrait' | 'landscape';
};

const PAGE_SIZES: Record<string, { widthIn: number; heightIn: number; label: string }> = {
    letter: { widthIn: 8.5, heightIn: 11, label: 'Carta' },
    a4: { widthIn: 210 / 25.4, heightIn: 297 / 25.4, label: 'A4' },
    legal: { widthIn: 8.5, heightIn: 14, label: 'Oficio' },
    a5: { widthIn: 148 / 25.4, heightIn: 210 / 25.4, label: 'A5' },
};

const MIN_MARGIN_IN = 0;
const MAX_MARGIN_IN = 3;
const MIN_PAGE_IN = 3;
const MAX_PAGE_IN = 20;
const CSS_PX_PER_IN = 96;
const TWIPS_PER_IN = 1440;

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Inches from a number (inches) or a "<n><in|cm|mm|pt>" string; undefined when not a usable length. */
export function parseLengthInches(value: unknown): number | undefined {
    let inches: number | undefined;
    if (typeof value === 'number' && Number.isFinite(value)) {
        inches = value;
    } else if (typeof value === 'string') {
        const match = value.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(in|cm|mm|pt)?$/);
        if (match) {
            const amount = Number(match[1]);
            inches = match[2] === 'cm' ? amount / 2.54
                : match[2] === 'mm' ? amount / 25.4
                    : match[2] === 'pt' ? amount / 72
                        : amount;
        }
    }
    return inches;
}

function clampMargin(value: number | undefined): number | undefined {
    return value === undefined || value < MIN_MARGIN_IN || value > MAX_MARGIN_IN ? undefined : value;
}

export function resolvePageLayoutOverride(
    layout: Record<string, unknown>,
    word: Record<string, unknown> = {},
): PageLayoutOverride {
    const override: PageLayoutOverride = {};

    const uniform = clampMargin(parseLengthInches(layout.marginInches ?? word.marginInches));
    const sides = asRecord(layout.margins);
    const side = (key: keyof PageMarginsIn) => clampMargin(parseLengthInches(sides[key])) ?? uniform;
    const margins = { top: side('top'), right: side('right'), bottom: side('bottom'), left: side('left') };
    if (Object.values(margins).some(value => value !== undefined)) {
        // A side that was not declared keeps one inch, the default of the non-SRS formats.
        override.margins = {
            top: margins.top ?? 1,
            right: margins.right ?? 1,
            bottom: margins.bottom ?? 1,
            left: margins.left ?? 1,
        };
    }

    const pageSize = layout.pageSize ?? layout.paperSize;
    if (typeof pageSize === 'string' && PAGE_SIZES[pageSize.trim().toLowerCase()]) {
        override.size = PAGE_SIZES[pageSize.trim().toLowerCase()];
    } else if (pageSize && typeof pageSize === 'object') {
        const custom = asRecord(pageSize);
        const widthIn = parseLengthInches(custom.widthIn ?? custom.width);
        const heightIn = parseLengthInches(custom.heightIn ?? custom.height);
        if (widthIn !== undefined && heightIn !== undefined
            && widthIn >= MIN_PAGE_IN && widthIn <= MAX_PAGE_IN && heightIn >= MIN_PAGE_IN && heightIn <= MAX_PAGE_IN) {
            override.size = { widthIn, heightIn, label: `${widthIn.toFixed(1)} × ${heightIn.toFixed(1)} in` };
        }
    }

    if (layout.orientation === 'portrait' || layout.orientation === 'landscape') {
        override.orientation = layout.orientation;
    }

    return override;
}

export function hasPageLayoutOverride(override: PageLayoutOverride): boolean {
    return Boolean(override.margins || override.size || override.orientation);
}

export const inchesToTwips = (inches: number): number => Math.round(inches * TWIPS_PER_IN);

/** One inch, the margin of the APA / IEEE formats, in the twips Word stores (a bare number, never a unit string). */
export const DEFAULT_PAGE_MARGIN_TWIPS = TWIPS_PER_IN;

/** Letter portrait: the page of the APA / IEEE formats, written explicitly because the docx library defaults to A4. */
export const LETTER_DOCX_PAGE_SIZE = {
    width: inchesToTwips(PAGE_SIZES.letter.widthIn),
    height: inchesToTwips(PAGE_SIZES.letter.heightIn),
    orientation: 'portrait' as const,
};

/** Final page box in inches after applying orientation (landscape swaps the portrait box). */
export function resolvePageBoxInches(
    base: { widthIn: number; heightIn: number },
    override: PageLayoutOverride,
): { widthIn: number; heightIn: number } {
    const size = override.size ?? base;
    const portrait = { widthIn: Math.min(size.widthIn, size.heightIn), heightIn: Math.max(size.widthIn, size.heightIn) };
    const wantsLandscape = override.orientation === 'landscape'
        || (override.orientation === undefined && size.widthIn > size.heightIn);
    return wantsLandscape
        ? { widthIn: portrait.heightIn, heightIn: portrait.widthIn }
        : portrait;
}

/**
 * Geometry the Canvas paginates with once the document overrides the format's
 * page setup. Text capacity scales with the writable area so page counts stay
 * comparable with Word.
 */
export function applyPageLayoutOverride(base: PageGeometry, override: PageLayoutOverride): PageGeometry {
    if (!hasPageLayoutOverride(override)) return base;

    const box = resolvePageBoxInches(
        { widthIn: base.widthPx / CSS_PX_PER_IN, heightIn: base.heightPx / CSS_PX_PER_IN },
        override,
    );
    const marginPx = override.margins
        ? {
            top: Math.round(override.margins.top * CSS_PX_PER_IN),
            right: Math.round(override.margins.right * CSS_PX_PER_IN),
            bottom: Math.round(override.margins.bottom * CSS_PX_PER_IN),
            left: Math.round(override.margins.left * CSS_PX_PER_IN),
        }
        : base.marginPx;
    const widthPx = Math.round(box.widthIn * CSS_PX_PER_IN);
    const heightPx = Math.round(box.heightIn * CSS_PX_PER_IN);
    const contentWidthPx = Math.max(120, widthPx - marginPx.left - marginPx.right);
    const contentHeightPx = Math.max(120, heightPx - marginPx.top - marginPx.bottom);
    const widthRatio = contentWidthPx / base.contentWidthPx;
    const areaRatio = widthRatio * (contentHeightPx / base.contentHeightPx);

    return {
        ...base,
        size: override.size?.label === 'A4' ? 'a4' : override.size?.label === 'Carta' ? 'letter' : base.size,
        sizeLabel: override.size?.label ?? base.sizeLabel,
        widthPx,
        heightPx,
        marginPx,
        contentWidthPx,
        contentHeightPx,
        charsPerLine: Math.max(20, Math.round(base.charsPerLine * widthRatio)),
        estimateCharsPerLine: Math.max(20, Math.round(base.estimateCharsPerLine * widthRatio)),
        wordsPerBodyPage: Math.max(80, Math.round(base.wordsPerBodyPage * areaRatio)),
    };
}

/** Section `page` properties for the `docx` library (portrait box; the library swaps it for landscape). */
export function toDocxPageProperties(override: PageLayoutOverride): {
    size?: { width: number; height: number; orientation: 'portrait' | 'landscape' };
    /** Twips. */
    margin?: { top: number; right: number; bottom: number; left: number };
} {
    const result: ReturnType<typeof toDocxPageProperties> = {};
    if (override.margins) {
        result.margin = {
            top: inchesToTwips(override.margins.top),
            right: inchesToTwips(override.margins.right),
            bottom: inchesToTwips(override.margins.bottom),
            left: inchesToTwips(override.margins.left),
        };
    }
    if (override.size || override.orientation) {
        const base = override.size ?? PAGE_SIZES.letter;
        const portrait = { widthIn: Math.min(base.widthIn, base.heightIn), heightIn: Math.max(base.widthIn, base.heightIn) };
        result.size = {
            width: inchesToTwips(portrait.widthIn),
            height: inchesToTwips(portrait.heightIn),
            orientation: override.orientation === 'landscape' ? 'landscape' : 'portrait',
        };
    }
    return result;
}

/*
 * Orientation of a stretch of the document. A block declares it in
 * `metadata.presentation.orientation` ("portrait" | "landscape"); consecutive blocks with
 * the same orientation form one section. The Canvas starts a new page with the rotated page
 * box at each change and the Word exporter writes one section (w:sectPr with w:orient) per
 * stretch. A block without the key follows the document's page.
 */

export type PageOrientation = 'portrait' | 'landscape';

export function geometryOrientation(geometry: { widthPx: number; heightPx: number }): PageOrientation {
    return geometry.widthPx > geometry.heightPx ? 'landscape' : 'portrait';
}

/** Orientation the block declares, or undefined when it follows the document's page. */
export function resolveBlockOrientation(block: unknown): PageOrientation | undefined {
    const value = asRecord(asRecord(asRecord(block).metadata).presentation).orientation;
    return value === 'portrait' || value === 'landscape' ? value : undefined;
}

/** Page geometry rotated to `orientation`: same margins and header/footer allowance, swapped page box. */
export function geometryForOrientation(base: PageGeometry, orientation: PageOrientation): PageGeometry {
    if (geometryOrientation(base) === orientation) return base;
    const widthPx = base.heightPx;
    const heightPx = base.widthPx;
    // Whatever the format reserves beyond the margins (the SRS header band) is kept.
    const widthAllowance = base.widthPx - base.marginPx.left - base.marginPx.right - base.contentWidthPx;
    const heightAllowance = base.heightPx - base.marginPx.top - base.marginPx.bottom - base.contentHeightPx;
    const contentWidthPx = Math.max(120, widthPx - base.marginPx.left - base.marginPx.right - widthAllowance);
    const contentHeightPx = Math.max(120, heightPx - base.marginPx.top - base.marginPx.bottom - heightAllowance);
    const widthRatio = contentWidthPx / base.contentWidthPx;
    const areaRatio = widthRatio * (contentHeightPx / base.contentHeightPx);
    return {
        ...base,
        widthPx,
        heightPx,
        contentWidthPx,
        contentHeightPx,
        charsPerLine: Math.max(20, Math.round(base.charsPerLine * widthRatio)),
        estimateCharsPerLine: Math.max(20, Math.round(base.estimateCharsPerLine * widthRatio)),
        wordsPerBodyPage: Math.max(80, Math.round(base.wordsPerBodyPage * areaRatio)),
    };
}

/** Contiguous stretches of blocks [start, end] sharing one orientation; HeaderImage blocks never start one. */
export function resolveOrientationSections(
    blocks: readonly unknown[],
    documentOrientation: PageOrientation,
): Array<{ start: number; end: number; orientation: PageOrientation }> {
    const sections: Array<{ start: number; end: number; orientation: PageOrientation }> = [];
    blocks.forEach((block, index) => {
        const last = sections[sections.length - 1];
        const orientation = asRecord(block).type === 'HeaderImage' && last
            ? last.orientation
            : resolveBlockOrientation(block) ?? documentOrientation;
        if (last && last.orientation === orientation) last.end = index;
        else sections.push({ start: index, end: index, orientation });
    });
    return sections;
}

/**
 * Sets the orientation of blocks [from, to]. A block that ends up with the document's own
 * orientation drops the key, so a document returned to portrait carries no trace of it.
 */
export function setBlocksOrientation<T>(
    blocks: readonly T[],
    from: number,
    to: number,
    orientation: PageOrientation,
    documentOrientation: PageOrientation,
): T[] {
    return blocks.map((block, index) => {
        if (index < from || index > to) return block;
        const record = asRecord(block);
        const metadata = asRecord(record.metadata);
        const { orientation: _previous, ...presentation } = asRecord(metadata.presentation);
        const nextPresentation = orientation === documentOrientation ? presentation : { ...presentation, orientation };
        const { presentation: _old, ...rest } = metadata;
        const nextMetadata = Object.keys(nextPresentation).length > 0 ? { ...rest, presentation: nextPresentation } : rest;
        return { ...record, metadata: nextMetadata } as T;
    });
}
