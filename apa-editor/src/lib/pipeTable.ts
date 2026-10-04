/**
 * Markdown pipe-table parser shared by the Canvas and the Word exporter.
 *
 * Empty cells are preserved: a row such as `| a |  | c |` has three cells.
 * (Earlier copies of this parser dropped empty cells, which shifted values
 * left and discarded rows with a blank cell, breaking forms such as the
 * SRS document-control and signature tables.)
 */

function splitPipeCells(line: string): string[] {
    const trimmed = line.trim();
    if (!trimmed.includes('|')) return [];
    const normalized = trimmed.replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
    // A pipe inside a cell is written \| (the importer escapes it): it is text, not a column break.
    return normalized.split(/(?<!\\)\|/).map(cell => cell.replace(/\\\|/g, '|').trim());
}

export function isMarkdownSeparatorCell(cell: string): boolean {
    const trimmed = cell.trim();
    if (!trimmed) return false;
    const withoutColons = trimmed.replace(/:/g, '');
    return withoutColons.length >= 3 && [...withoutColons].every(ch => ch === '-');
}

export function parsePipeTableRows(text: string): string[][] | null {
    const lines = text
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0 && line.includes('|'));

    if (lines.length >= 2) {
        const header = splitPipeCells(lines[0]);
        const separatorIndex = lines.findIndex((line, index) => {
            if (index === 0) return false;
            const cells = splitPipeCells(line);
            if (cells.length === 0) return false;
            return cells.every(isMarkdownSeparatorCell);
        });

        if (header.length >= 2 && separatorIndex > 0) {
            const rows = lines
                .slice(separatorIndex + 1)
                .map(splitPipeCells)
                .filter(row => row.length >= header.length)
                .map(row => row.slice(0, header.length));

            if (rows.length > 0) {
                return [header, ...rows];
            }
        }
    }

    const compactTokens = text
        .split('|')
        .map(token => token.trim())
        .filter(Boolean);
    const firstSeparatorIndex = compactTokens.findIndex(isMarkdownSeparatorCell);
    if (firstSeparatorIndex <= 1) return null;

    const header = compactTokens.slice(0, firstSeparatorIndex);
    let cursor = firstSeparatorIndex;
    while (cursor < compactTokens.length && isMarkdownSeparatorCell(compactTokens[cursor])) {
        cursor += 1;
    }

    const dataTokens = compactTokens.slice(cursor);
    if (header.length < 2 || dataTokens.length < header.length) return null;

    const rows: string[][] = [header];
    for (let i = 0; i + header.length <= dataTokens.length; i += header.length) {
        rows.push(dataTokens.slice(i, i + header.length));
    }

    return rows.length > 1 ? rows : null;
}
