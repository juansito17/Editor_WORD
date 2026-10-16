/**
 * Size and placement of a Figure (or HeaderImage) read from its metadata.
 * The Canvas and the Word exporter both resolve figures through this module,
 * so what the editor shows is what Word receives.
 *
 * Lengths accept a number (points) or a string with unit: "150", "150pt",
 * "4cm", "40mm", "2in", "200px" or "50%" (of the text width).
 */

export type FigureAlign = 'left' | 'center' | 'right';
export type FigureVerticalAlign = 'top' | 'center' | 'bottom';

export type FigureFloat = {
    h: FigureAlign;
    v: FigureVerticalAlign;
    /** Distance from the left edge of the page, in points. */
    offsetXPt?: number;
    /** Distance from the top edge of the page, in points. */
    offsetYPt?: number;
};

export type FigureLayout = {
    widthPt?: number;
    align: FigureAlign;
    /** Space between the left margin and the image, in points (inline figures only). */
    indentLeftPt: number;
    float?: FigureFloat;
};

export const PX_PER_PT = 96 / 72;

/**
 * Smallest scale a figure is shrunk to so it stays on the page where it falls instead of
 * leaving the rest of that page blank; below it the image would lose legible detail.
 */
export const MIN_FIGURE_FIT_SCALE = 0.8;
export const TWIPS_PER_PT = 20;
export const EMU_PER_PT = 12700;

const ALIGNS = new Set<FigureAlign>(['left', 'center', 'right']);
const VERTICAL_ALIGNS = new Set<FigureVerticalAlign>(['top', 'center', 'bottom']);

/** Converts a length to points; `percentOfPt` is the 100 % reference. */
export function parseLengthPt(value: unknown, percentOfPt?: number): number | undefined {
    let points: number | undefined;
    if (typeof value === 'number' && Number.isFinite(value)) {
        points = value;
    } else if (typeof value === 'string') {
        const match = value.trim().toLowerCase().replace(',', '.').match(/^(-?\d+(?:\.\d+)?)\s*(pt|px|cm|mm|in|%)?$/);
        if (match) {
            const amount = Number(match[1]);
            switch (match[2]) {
                case 'px': points = amount / PX_PER_PT; break;
                case 'cm': points = amount * 72 / 2.54; break;
                case 'mm': points = amount * 72 / 25.4; break;
                case 'in': points = amount * 72; break;
                case '%': points = percentOfPt !== undefined ? amount / 100 * percentOfPt : undefined; break;
                default: points = amount;
            }
        }
    }
    return points !== undefined && Number.isFinite(points) ? points : undefined;
}

function asAlign(value: unknown): FigureAlign | undefined {
    const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return ALIGNS.has(normalized as FigureAlign) ? normalized as FigureAlign : undefined;
}

export function resolveFigureLayout(metadata: any, contentWidthPt: number): FigureLayout {
    const m = metadata && typeof metadata === 'object' ? metadata : {};
    const width = parseLengthPt(m.width, contentWidthPt);
    const indent = parseLengthPt(m.indentLeft ?? m.indent, contentWidthPt);
    const indentLeftPt = indent !== undefined && indent > 0 ? Math.min(indent, contentWidthPt - 1) : 0;
    // An indent measures from the left margin, so it implies a left-aligned image.
    const align = asAlign(m.align) ?? (indentLeftPt > 0 ? 'left' : 'center');

    let float: FigureFloat | undefined;
    if (m.float && typeof m.float === 'object') {
        const v = typeof m.float.v === 'string' ? m.float.v.trim().toLowerCase() : '';
        const offsetXPt = parseLengthPt(m.float.offsetX);
        const offsetYPt = parseLengthPt(m.float.offsetY);
        float = {
            h: asAlign(m.float.h) ?? 'left',
            v: VERTICAL_ALIGNS.has(v as FigureVerticalAlign) ? v as FigureVerticalAlign : 'top',
            ...(offsetXPt !== undefined && offsetXPt >= 0 ? { offsetXPt } : {}),
            ...(offsetYPt !== undefined && offsetYPt >= 0 ? { offsetYPt } : {}),
        };
    }

    return {
        ...(width !== undefined && width > 0 ? { widthPt: width } : {}),
        align,
        indentLeftPt: float ? 0 : indentLeftPt,
        ...(float ? { float } : {}),
    };
}

/**
 * Display size in pixels (96 dpi). Without a declared width the image keeps its
 * natural size (never enlarged); either way it fits the available width and the
 * maximum height while keeping its proportions.
 */
export function resolveFigureSizePx(
    natural: { width: number; height: number } | null | undefined,
    layout: FigureLayout,
    maxWidthPx: number,
    maxHeightPx: number,
): { width: number; height: number } {
    const naturalW = natural && natural.width > 0 ? natural.width : maxWidthPx;
    const naturalH = natural && natural.height > 0 ? natural.height : Math.round(maxWidthPx * 0.6);
    const ratio = naturalH / naturalW;
    const availableW = Math.max(1, maxWidthPx - layout.indentLeftPt * PX_PER_PT);

    let width = layout.widthPt !== undefined ? layout.widthPt * PX_PER_PT : naturalW;
    width = Math.min(width, availableW);
    let height = width * ratio;
    if (height > maxHeightPx) {
        height = maxHeightPx;
        width = height / ratio;
    }
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}
