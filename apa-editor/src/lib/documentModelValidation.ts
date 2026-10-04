import type { FormatIssue } from './formatValidation';
import { resolveDocumentPresentation } from './modelPresentation';
import { resolvePageLayoutOverride } from './pageLayout';
import { MAX_LIST_LEVEL } from './listMarkers';
import { getTableGrid, getTablePresentation } from './tableModel';

/**
 * Checks of the document-model vocabulary (ids, lists, tables, page, inline tags).
 *
 * The renderers are forgiving: a value they cannot honour is clamped or ignored so the document still
 * renders. That must not be silent, or the author never learns why a merge, a margin or a list style
 * did not apply. Everything here is advisory (warnings): nothing is rewritten or removed.
 */

const LIST_STYLES = new Set(['bullet', 'decimal', 'lower-alpha', 'upper-alpha', 'lower-roman', 'upper-roman']);
const PAIRED_INLINE_TAGS = ['u', 'sub', 'sup', 's', 'del', 'mark', 'span'] as const;

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const warning = (code: string, blockId: string, message: string): FormatIssue => (
    { code, severity: 'warning', blockId, message, fixable: false }
);

function validateIds(blocks: any[], issues: FormatIssue[]): void {
    const seen = new Map<string, number>();
    blocks.forEach((block, index) => {
        const id = block && typeof block === 'object' ? block.id : undefined;
        if (typeof id !== 'string' || !id.trim()) return;
        const first = seen.get(id);
        if (first === undefined) {
            seen.set(id, index);
            return;
        }
        issues.push(warning('DUPLICATE_BLOCK_ID', id, `El id "${id}" está repetido (bloques ${first} y ${index}): las operaciones por id apuntarían al primero.`));
    });
}

function validateInlineTags(block: any, blockId: string, issues: FormatIssue[]): void {
    const text = typeof block?.text === 'string' ? block.text : '';
    if (!text.includes('<')) return;
    for (const tag of PAIRED_INLINE_TAGS) {
        const opens = (text.match(new RegExp(`<${tag}(?:\\s[^>]*)?>`, 'gi')) ?? []).length;
        const closes = (text.match(new RegExp(`</${tag}>`, 'gi')) ?? []).length;
        if (opens !== closes) {
            issues.push(warning('INLINE_TAG_UNBALANCED', blockId, `La marca <${tag}> no está cerrada de forma equilibrada (${opens} aperturas, ${closes} cierres): se mostrará como texto literal.`));
        }
    }
}

function validateList(blocks: any[], issues: FormatIssue[]): void {
    let previousLevel = -1;
    blocks.forEach((block, index) => {
        if (block?.type !== 'ListItem') {
            previousLevel = -1;
            return;
        }
        const blockId = String(block?.id ?? index);
        const metadata = record(block.metadata);
        let level = 0;
        if (metadata.level !== undefined) {
            const declared = Number(metadata.level);
            if (!Number.isInteger(declared) || declared < 0 || declared > MAX_LIST_LEVEL) {
                issues.push(warning('LIST_LEVEL_INVALID', blockId, `metadata.level debe ser un entero entre 0 y ${MAX_LIST_LEVEL}; se usará el valor más cercano válido.`));
            }
            level = Number.isInteger(declared) ? Math.min(Math.max(declared, 0), MAX_LIST_LEVEL) : 0;
        }
        if (metadata.listStyle !== undefined && !LIST_STYLES.has(String(metadata.listStyle))) {
            issues.push(warning('LIST_STYLE_INVALID', blockId, `metadata.listStyle "${String(metadata.listStyle)}" no existe (${[...LIST_STYLES].join(', ')}); se usará ${metadata.ordered === true ? 'numeración decimal' : 'viñeta'}.`));
        }
        if (metadata.start !== undefined && !Number.isInteger(Number(metadata.start))) {
            issues.push(warning('LIST_START_INVALID', blockId, 'metadata.start debe ser un entero; se empezará en 1.'));
        }
        if (level > previousLevel + 1 && previousLevel >= 0) {
            issues.push(warning('LIST_LEVEL_SKIPPED', blockId, `El elemento salta del nivel ${previousLevel} al ${level}; Word lo sangra pero no hay un nivel intermedio.`));
        }
        previousLevel = level;
    });
}

function validateTable(block: any, blockId: string, issues: FormatIssue[]): void {
    const presentation = getTablePresentation(block);
    if (Object.keys(presentation).length === 0) return;

    const grid = getTableGrid(block);
    if (!grid) {
        issues.push(warning('TABLE_PRESENTATION_WITHOUT_TABLE', blockId, 'metadata.presentation.table está declarado pero el texto no es una tabla Markdown con pipes: se ignora.'));
        return;
    }
    const rowCount = grid.length;
    const columnCount = Math.max(...grid.map(row => row.length));

    const covered = new Set<string>();
    for (const raw of Array.isArray(presentation.merges) ? presentation.merges : []) {
        const merge = record(raw);
        const row = Number(merge.row);
        const col = Number(merge.col);
        const colSpan = Number(merge.colSpan ?? merge.colspan ?? 1);
        const rowSpan = Number(merge.rowSpan ?? merge.rowspan ?? 1);
        const label = `(fila ${String(merge.row)}, columna ${String(merge.col)})`;
        if (![row, col, colSpan, rowSpan].every(Number.isInteger) || row < 0 || col < 0 || colSpan < 1 || rowSpan < 1) {
            issues.push(warning('TABLE_MERGE_INVALID', blockId, `La combinación ${label} no tiene índices o tamaños enteros válidos: se ignora.`));
            continue;
        }
        if (row >= rowCount || col >= columnCount) {
            issues.push(warning('TABLE_MERGE_INVALID', blockId, `La combinación ${label} cae fuera de la tabla (${rowCount} filas × ${columnCount} columnas): se ignora.`));
            continue;
        }
        if (col + colSpan > columnCount || row + rowSpan > rowCount) {
            issues.push(warning('TABLE_MERGE_INVALID', blockId, `La combinación ${label} se sale de la tabla (colSpan ${colSpan}, rowSpan ${rowSpan}): se recortará.`));
        }
        const cells: string[] = [];
        for (let r = row; r < Math.min(row + rowSpan, rowCount); r++) {
            for (let c = col; c < Math.min(col + colSpan, columnCount); c++) cells.push(`${r}:${c}`);
        }
        if (cells.some(cell => covered.has(cell))) {
            issues.push(warning('TABLE_MERGE_INVALID', blockId, `La combinación ${label} se solapa con otra: se recortará.`));
        }
        cells.forEach(cell => covered.add(cell));
    }

    for (const raw of Array.isArray(presentation.cells) ? presentation.cells : []) {
        const cell = record(raw);
        const row = Number(cell.row);
        const col = Number(cell.col);
        if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= rowCount || col >= columnCount) {
            issues.push(warning('TABLE_CELL_STYLE_INVALID', blockId, `El estilo de celda (fila ${String(cell.row)}, columna ${String(cell.col)}) cae fuera de la tabla: se ignora.`));
        }
    }

    if (presentation.widths !== undefined) {
        const widths = Array.isArray(presentation.widths) ? presentation.widths : [];
        if (widths.length !== columnCount) {
            issues.push(warning('TABLE_WIDTHS_INVALID', blockId, `widths tiene ${widths.length} valores y la tabla ${columnCount} columnas: se ignora y las columnas se reparten por igual.`));
        }
    }
    if (presentation.headerRows !== undefined) {
        const headerRows = Number(presentation.headerRows);
        if (!Number.isInteger(headerRows) || headerRows < 0 || headerRows >= rowCount) {
            issues.push(warning('TABLE_HEADER_ROWS_INVALID', blockId, `headerRows debe ser un entero menor que el número de filas (${rowCount}): se usará el encabezado de una fila.`));
        }
    }
}

function validatePageLayout(blocks: any[], issues: FormatIssue[]): void {
    const context = resolveDocumentPresentation(blocks);
    const layout = context.layout;
    if (Object.keys(layout).length === 0) return;
    const resolved = resolvePageLayoutOverride(layout, context.word);
    const blockId = String(blocks.find(block => block?.metadata?.documentPresentation || block?.metadata?.presentation?.document)?.id ?? 'documentPresentation');

    if ((layout.pageSize ?? layout.paperSize) !== undefined && !resolved.size) {
        issues.push(warning('PAGE_LAYOUT_INVALID', blockId, 'layout.pageSize no es "letter", "a4", "legal", "a5" ni {widthIn, heightIn} entre 3 y 20 pulgadas: se usará la página del formato.'));
    }
    if (layout.orientation !== undefined && layout.orientation !== 'portrait' && layout.orientation !== 'landscape') {
        issues.push(warning('PAGE_LAYOUT_INVALID', blockId, 'layout.orientation debe ser "portrait" o "landscape": se ignora.'));
    }
    const declaredMargins = record(layout.margins);
    const marginKeys = ['top', 'right', 'bottom', 'left'] as const;
    const brokenSides = marginKeys.filter(side => declaredMargins[side] !== undefined
        && resolvePageLayoutOverride({ margins: { [side]: declaredMargins[side] } }).margins === undefined);
    if (brokenSides.length > 0) {
        issues.push(warning('PAGE_LAYOUT_INVALID', blockId, `layout.margins.${brokenSides.join(', ')} no es una medida válida entre 0 y 3 pulgadas (número en pulgadas o texto con in, cm, mm o pt): ese margen se ignora.`));
    }
    if (layout.marginInches !== undefined && resolvePageLayoutOverride({ marginInches: layout.marginInches }).margins === undefined) {
        issues.push(warning('PAGE_LAYOUT_INVALID', blockId, 'layout.marginInches debe estar entre 0 y 3 pulgadas: se ignora.'));
    }
}

export function validateDocumentModel(blocks: any[], issues: FormatIssue[]): void {
    validateIds(blocks, issues);
    validateList(blocks, issues);
    validatePageLayout(blocks, issues);
    blocks.forEach((block, index) => {
        const blockId = String(block?.id ?? index);
        validateInlineTags(block, blockId, issues);
        if (block?.type === 'Table') validateTable(block, blockId, issues);
    });
}
