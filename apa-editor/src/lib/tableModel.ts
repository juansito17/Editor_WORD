import { parsePipeTableRows } from './pipeTable';

/**
 * Table layout shared by the Canvas and the Word exporter.
 *
 * The cell text stays in `block.text` as a Markdown pipe table, so it remains
 * searchable, patchable and paginable. What a pipe table cannot say - merged
 * cells, header rows, per-cell alignment, fills and column widths - is declared
 * in `metadata.presentation.table`:
 *
 *   headerRows  number of leading header rows (APA / IEEE; default 1)
 *   widths      relative column widths
 *   align       per-column alignment ('left' | 'center' | 'right')
 *   merges      [{ row, col, colSpan?, rowSpan? }]  anchor cell + spans over the grid
 *   cells       [{ row, col, align?, bold?, italic?, fill?, color? }]  per-cell style
 *
 * `row` is 0-based over the table rows, header first (the `---` separator
 * line is not a row). A merged cell keeps its text in the anchor cell; the
 * cells it covers stay empty in the pipe text.
 */

export type CellAlign = 'left' | 'center' | 'right';

export type TableCell = {
    text: string;
    /** 0-based row and grid column of the anchor cell. */
    row: number;
    col: number;
    colSpan: number;
    rowSpan: number;
    align?: CellAlign;
    bold?: boolean;
    italic?: boolean;
    /** Hex without `#`. */
    fill?: string;
    color?: string;
};

export type TableLayout = {
    /** Only anchor cells: cells covered by a merge are not listed. */
    rows: TableCell[][];
    rowCount: number;
    columnCount: number;
    /** Relative widths, empty when not declared or inconsistent with the column count. */
    widths: number[];
    columnAlign: CellAlign[];
    headerRows?: number;
};

const MAX_SPAN = 50;

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function toIndex(value: unknown): number | undefined {
    const n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
}

function toSpan(value: unknown): number {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_SPAN) : 1;
}

function toAlign(value: unknown): CellAlign | undefined {
    return value === 'left' || value === 'center' || value === 'right' ? value : undefined;
}

function toHex(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const hex = value.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(hex)) return hex.toUpperCase();
    if (/^[0-9a-f]{3}$/i.test(hex)) return hex.split('').map(ch => ch + ch).join('').toUpperCase();
    return undefined;
}

export function getTablePresentation(block: any): Record<string, unknown> {
    return record(record(record(block?.metadata).presentation).table);
}

/** Cell grid of the pipe text, or null when `text` is not a table. */
export function getTableGrid(block: any): string[][] | null {
    const rows = parsePipeTableRows(String(block?.text ?? ''));
    return rows && rows.length > 0 ? rows : null;
}

export function resolveTableLayout(block: any, grid: string[][] | null = getTableGrid(block)): TableLayout | null {
    if (!grid || grid.length === 0) return null;

    const presentation = getTablePresentation(block);
    const rowCount = grid.length;
    const columnCount = Math.max(...grid.map(row => row.length));

    const merges = new Map<string, { colSpan: number; rowSpan: number }>();
    for (const raw of Array.isArray(presentation.merges) ? presentation.merges : []) {
        const merge = record(raw);
        const row = toIndex(merge.row);
        const col = toIndex(merge.col);
        if (row === undefined || col === undefined || row >= rowCount || col >= columnCount) continue;
        const colSpan = Math.min(toSpan(merge.colSpan ?? merge.colspan), columnCount - col);
        const rowSpan = Math.min(toSpan(merge.rowSpan ?? merge.rowspan), rowCount - row);
        if (colSpan > 1 || rowSpan > 1) merges.set(`${row}:${col}`, { colSpan, rowSpan });
    }

    const cellStyles = new Map<string, Partial<TableCell>>();
    for (const raw of Array.isArray(presentation.cells) ? presentation.cells : []) {
        const style = record(raw);
        const row = toIndex(style.row);
        const col = toIndex(style.col);
        if (row === undefined || col === undefined) continue;
        cellStyles.set(`${row}:${col}`, {
            align: toAlign(style.align),
            bold: typeof style.bold === 'boolean' ? style.bold : undefined,
            italic: typeof style.italic === 'boolean' ? style.italic : undefined,
            fill: toHex(style.fill),
            color: toHex(style.color),
        });
    }

    const columnAlign = Array.isArray(presentation.align)
        ? presentation.align.map(item => toAlign(item) ?? 'left')
        : [];
    const declaredWidths = Array.isArray(presentation.widths)
        ? presentation.widths.map(item => Number(item)).filter(item => Number.isFinite(item) && item >= 0)
        : [];
    const widths = declaredWidths.length === columnCount && declaredWidths.some(width => width > 0) ? declaredWidths : [];

    const covered = new Set<string>();
    const rows: TableCell[][] = [];
    for (let r = 0; r < rowCount; r++) {
        const cells: TableCell[] = [];
        for (let c = 0; c < columnCount; c++) {
            if (covered.has(`${r}:${c}`)) continue;
            const span = merges.get(`${r}:${c}`) ?? { colSpan: 1, rowSpan: 1 };
            // A merge may not run over a cell another merge already claimed.
            let { colSpan, rowSpan } = span;
            for (let dr = 0; dr < rowSpan; dr++) {
                for (let dc = 0; dc < colSpan; dc++) {
                    if ((dr > 0 || dc > 0) && covered.has(`${r + dr}:${c + dc}`)) {
                        colSpan = Math.min(colSpan, Math.max(1, dc));
                        rowSpan = Math.min(rowSpan, Math.max(1, dr));
                    }
                }
            }
            for (let dr = 0; dr < rowSpan; dr++) {
                for (let dc = 0; dc < colSpan; dc++) {
                    if (dr > 0 || dc > 0) covered.add(`${r + dr}:${c + dc}`);
                }
            }
            const style = cellStyles.get(`${r}:${c}`) ?? {};
            cells.push({
                text: grid[r][c] ?? '',
                row: r,
                col: c,
                colSpan,
                rowSpan,
                align: style.align ?? columnAlign[c],
                ...(style.bold !== undefined ? { bold: style.bold } : {}),
                ...(style.italic !== undefined ? { italic: style.italic } : {}),
                ...(style.fill ? { fill: style.fill } : {}),
                ...(style.color ? { color: style.color } : {}),
            });
        }
        rows.push(cells);
    }

    const headerRows = toIndex(presentation.headerRows);
    return {
        rows,
        rowCount,
        columnCount,
        widths,
        columnAlign,
        ...(headerRows !== undefined ? { headerRows: Math.min(headerRows, rowCount) } : {}),
    };
}

/** Number of leading header rows for the APA / IEEE table style (default 1). */
export function getHeaderRowCount(layout: TableLayout): number {
    return layout.headerRows ?? 1;
}

/**
 * When the Canvas splits a long table across pages, the second part repeats the
 * header and continues with the remaining rows: decorations anchored to data
 * rows follow their rows, and merges that cross the cut are trimmed.
 */
export function splitTablePresentation(
    metadata: Record<string, unknown> | undefined,
    headerRowCount: number,
    keptDataRows: number,
): [Record<string, unknown> | undefined, Record<string, unknown> | undefined] {
    const presentation = record(metadata?.presentation);
    const table = record(presentation.table);
    if (!Array.isArray(table.merges) && !Array.isArray(table.cells)) return [metadata, metadata];

    const cutAfter = headerRowCount + keptDataRows; // first row index that moves to the second part
    const shift = keptDataRows;
    const clamp = (items: unknown, forSecond: boolean): Array<Record<string, unknown>> => (Array.isArray(items) ? items : []).flatMap((raw): Array<Record<string, unknown>> => {
        const item = record(raw);
        const row = toIndex(item.row);
        if (row === undefined) return [];
        if (row < headerRowCount) {
            // Header decorations are repeated; a header merge never spans into data rows here.
            return [{ ...item }];
        }
        if (!forSecond) {
            if (row >= cutAfter) return [];
            const rowSpan = toSpan(item.rowSpan ?? item.rowspan);
            return [{ ...item, ...(rowSpan > 1 ? { rowSpan: Math.min(rowSpan, cutAfter - row) } : {}) }];
        }
        if (row < cutAfter) return []; // anchored in the first part: its covered cells stay empty
        return [{ ...item, row: row - shift }];
    });

    const withTable = (forSecond: boolean) => ({
        ...(metadata ?? {}),
        presentation: {
            ...presentation,
            table: {
                ...table,
                ...(Array.isArray(table.merges) ? { merges: clamp(table.merges, forSecond) } : {}),
                ...(Array.isArray(table.cells) ? { cells: clamp(table.cells, forSecond) } : {}),
            },
        },
    });
    return [withTable(false), withTable(true)];
}
