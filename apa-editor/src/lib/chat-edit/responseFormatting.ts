export function formatReviewReportForChat(text: string): string {
    return collapseBlankLines(fixMarkdownTablesInText(normalizeNewlines(text))).trim();
}

export function isDangerouslyPartialLegacyBlocks(originalBlocks: unknown, candidateBlocks: unknown, replaceDocument?: unknown): boolean {
    if (replaceDocument === true) return false;
    if (!Array.isArray(originalBlocks) || !Array.isArray(candidateBlocks)) return false;
    if (originalBlocks.length < 10) return false;
    return candidateBlocks.length < Math.ceil(originalBlocks.length * 0.7);
}

export function countAppliedOpsForDisplay(totalOps: number, changedUnits: number, warnings: string[] | undefined): number {
    if (totalOps <= 0 || changedUnits <= 0) return 0;
    const warningCount = warnings?.length ?? 0;
    if (warningCount > 0) return Math.max(0, Math.min(totalOps, totalOps - warningCount));
    return Math.min(totalOps, changedUnits);
}

export function fixMarkdownTablesInText(text: string): string {
    if (text.indexOf('|') === -1) return text;

    const lines = normalizeNewlines(text).split('\n');
    const output: string[] = [];

    for (let i = 0; i < lines.length; i++) {
        const line = trimRightAscii(lines[i]);
        const trimmed = line.trim();

        if (countChar(line, '|') >= 3 && line.indexOf('||') !== -1) {
            pushBlankBeforeTable(output);
            const rows = parseInlineTableRows(line);
            if (rows.length > 0) {
                emitNormalizedTable(output, ensureMarkdownSeparator(rows));
                output.push('');
            }
            continue;
        }

        if (isBrokenMarkdownTableStart(trimmed)) {
            const block: string[] = [];
            while (i < lines.length) {
                const current = lines[i].trim();
                const isBlank = current === '';
                const isTableLine = current.indexOf('|') !== -1 || isSeparatorFragment(current);
                if (!isBlank && !isTableLine) break;
                block.push(lines[i]);
                i++;
            }
            i--;

            const repaired = repairBrokenMarkdownTableBlock(block);
            if (repaired) {
                pushBlankBeforeTable(output);
                output.push(repaired);
                output.push('');
            } else {
                output.push(...block.map(trimRightAscii).filter(row => row.trim() !== '|'));
            }
            continue;
        }

        output.push(line);
    }

    return output.join('\n');
}

function normalizeNewlines(text: string): string {
    return text.split('\r\n').join('\n').split('\r').join('\n');
}

function collapseBlankLines(text: string): string {
    const lines = normalizeNewlines(text).split('\n');
    const out: string[] = [];
    let blankCount = 0;
    for (const line of lines) {
        if (line.trim() === '') {
            blankCount++;
            if (blankCount <= 1) out.push('');
            continue;
        }
        blankCount = 0;
        out.push(line);
    }
    return out.join('\n');
}

function trimRightAscii(value: string): string {
    let end = value.length;
    while (end > 0) {
        const code = value.charCodeAt(end - 1);
        if (code !== 9 && code !== 10 && code !== 13 && code !== 32) break;
        end--;
    }
    return value.slice(0, end);
}

function countChar(value: string, char: string): number {
    let count = 0;
    for (let i = 0; i < value.length; i++) {
        if (value[i] === char) count++;
    }
    return count;
}

function pushBlankBeforeTable(output: string[]): void {
    if (output.length > 0 && output[output.length - 1].trim() !== '') {
        output.push('');
    }
}

function parseInlineTableRows(line: string): string[][] {
    return line
        .split('||')
        .map(row => normalizeTableRowBoundary(row.trim()))
        .filter(Boolean)
        .map(splitMarkdownTableCells);
}

function normalizeTableRowBoundary(row: string): string {
    if (!row) return '';
    let normalized = row;
    if (normalized[0] !== '|') normalized = `| ${normalized}`;
    if (normalized[normalized.length - 1] !== '|') normalized = `${normalized} |`;
    return normalized;
}

function ensureMarkdownSeparator(rows: string[][]): string[][] {
    const maxCols = Math.max(...rows.map(row => row.length), 1);
    const normalizedRows = rows.map(row => padCells(row, maxCols));
    if (!normalizedRows.some(isMarkdownTableSeparatorCells)) {
        normalizedRows.splice(1, 0, Array(maxCols).fill('---'));
    }
    return normalizedRows;
}

function padCells(cells: string[], maxCols: number): string[] {
    const next = [...cells];
    while (next.length < maxCols) next.push('');
    return next;
}

function emitNormalizedTable(output: string[], rows: string[][]): void {
    for (const cells of rows) {
        output.push(`| ${cells.join(' | ')} |`);
    }
}

function isBrokenMarkdownTableStart(line: string): boolean {
    if (!line) return false;
    if (line === '|') return true;
    if (line[0] === '|' && line.indexOf('|', 1) !== -1) return true;
    return isSeparatorFragment(line);
}

function isSeparatorFragment(line: string): boolean {
    if (!line) return false;
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char !== '|' && char !== ':' && char !== '-' && char !== ' ' && char !== '\t') {
            return false;
        }
    }
    return true;
}

function repairBrokenMarkdownTableBlock(block: string[]): string | null {
    const rows = block
        .map(row => row.trim())
        .filter(row => row !== '' && row !== '|');

    const pipeRows = rows.filter(row => row.indexOf('|') !== -1);
    if (pipeRows.length < 2) return null;

    const separatorIndex = rows.findIndex(isMarkdownTableSeparatorRow);
    if (separatorIndex <= 0) return null;

    const separatorCells = countMarkdownTableCells(rows[separatorIndex]);
    const headerCells = countMarkdownTableCells(rows[separatorIndex - 1]);
    const firstDataRow = rows.slice(separatorIndex + 1).find(row => row.indexOf('|') !== -1);
    const firstDataCell = firstDataRow ? splitMarkdownTableCells(firstDataRow)[0]?.trim() : '';

    const normalizedRows = rows
        .filter((row, rowIndex) => rowIndex <= separatorIndex || !isMarkdownTableSeparatorRow(row))
        .map(row => {
            const trimmed = row.trim();
            if (isMarkdownTableSeparatorRow(trimmed)) {
                return `| ${Array.from({ length: countMarkdownTableCells(trimmed) }, () => '---').join(' | ')} |`;
            }
            return normalizeTableRowBoundary(trimmed);
        });

    if (separatorCells === headerCells + 1 && firstDataCell && isIntegerCell(firstDataCell)) {
        normalizedRows[separatorIndex - 1] = `| N.º | ${splitMarkdownTableCells(normalizedRows[separatorIndex - 1]).join(' | ')} |`;
    }

    return normalizedRows.join('\n');
}

function countMarkdownTableCells(line: string): number {
    return splitMarkdownTableCells(line).length;
}

function splitMarkdownTableCells(line: string): string[] {
    let normalized = line.trim();
    if (normalized[0] === '|') normalized = normalized.slice(1);
    if (normalized[normalized.length - 1] === '|') normalized = normalized.slice(0, -1);
    return normalized
        .split('|')
        .map(cell => cell.trim())
        .filter(Boolean);
}

function isMarkdownTableSeparatorRow(line: string): boolean {
    return isMarkdownTableSeparatorCells(splitMarkdownTableCells(line));
}

function isMarkdownTableSeparatorCells(cells: string[]): boolean {
    return cells.length > 0 && cells.every(isMarkdownSeparatorCell);
}

function isMarkdownSeparatorCell(cell: string): boolean {
    const trimmed = cell.trim();
    if (!trimmed) return false;
    let dashCount = 0;
    for (let i = 0; i < trimmed.length; i++) {
        const char = trimmed[i];
        if (char === '-') {
            dashCount++;
            continue;
        }
        if (char === ':' && (i === 0 || i === trimmed.length - 1)) {
            continue;
        }
        return false;
    }
    return dashCount >= 3;
}

function isIntegerCell(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return false;
    const lastIndex = trimmed[trimmed.length - 1] === '.' ? trimmed.length - 2 : trimmed.length - 1;
    if (lastIndex < 0) return false;
    for (let i = 0; i <= lastIndex; i++) {
        const code = trimmed.charCodeAt(i);
        if (code < 48 || code > 57) return false;
    }
    return true;
}
