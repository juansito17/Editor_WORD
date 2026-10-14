/**
 * Tables of an uploaded folder (CSV, TSV, Excel sheets) summarized for the agent: column
 * profile, filtered rows or grouped aggregates. The agent gets exact numbers for tables
 * and charts without reading thousands of rows.
 */

export interface Sheet { name: string; rows: string[][] }

const MAX_RESULT_ROWS = 200;

export function parseDelimited(text: string, delimiter: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === '"' && text[i + 1] === '"') { field += '"'; i++; }
            else if (char === '"') quoted = false;
            else field += char;
        } else if (char === '"' && field === '') quoted = true;
        else if (char === delimiter) { row.push(field); field = ''; }
        else if (char === '\n' || char === '\r') {
            if (char === '\r' && text[i + 1] === '\n') i++;
            row.push(field); field = '';
            if (row.some(value => value !== '')) rows.push(row);
            row = [];
        } else field += char;
    }
    row.push(field);
    if (row.some(value => value !== '')) rows.push(row);
    return rows;
}

/** Comma, semicolon (common in Spanish-locale exports) or tab, from the first lines. */
function detectDelimiter(text: string, path: string): string {
    if (/\.tsv$/i.test(path)) return '\t';
    const sample = text.slice(0, 5000).split(/\r?\n/).slice(0, 5).join('\n');
    const counts = [',', ';', '\t'].map(d => ({ d, n: sample.split(d).length }));
    return counts.sort((a, b) => b.n - a.n)[0].d;
}

/** The sheets of a data file: one for CSV/TSV, one per "## Hoja: …" section for an extracted spreadsheet. */
export function sheetsOf(path: string, text: string, spreadsheet: boolean): Sheet[] {
    if (!spreadsheet) return [{ name: path.slice(path.lastIndexOf('/') + 1), rows: parseDelimited(text, detectDelimiter(text, path)) }];
    return text.split(/^## Hoja: /m).filter(Boolean).map(section => {
        const newline = section.indexOf('\n');
        const name = (newline === -1 ? section : section.slice(0, newline)).trim();
        return { name, rows: newline === -1 ? [] : parseDelimited(section.slice(newline + 1).trim(), ',') };
    });
}

/** Number in a cell: "1234.5", "1,234.5", "1.234,5", "12,5", "45 %" or "$ 1.200". */
export function parseNumber(value: string): number | null {
    const currency = /^[$€£¥]|[$€£¥]$/.test(value.trim());
    let text = value.trim().replace(/^[$€£¥]\s*|\s*[$€£¥]$/g, '').replace(/\s*%$/, '').replace(/\s/g, '');
    if (!text || !/^[-+]?[\d.,]+(?:e[-+]?\d+)?$/i.test(text)) return null;
    const comma = text.lastIndexOf(',');
    const dot = text.lastIndexOf('.');
    if (comma > -1 && dot > -1) text = comma > dot ? text.replace(/\./g, '').replace(',', '.') : text.replace(/,/g, '');
    else if (comma > -1) text = /^[-+]?\d{1,3}(,\d{3})+$/.test(text) ? text.replace(/,/g, '') : text.replace(',', '.');
    // "1.500.000", or a price like "$ 1.500", uses the dot for thousands.
    else if ((text.match(/\./g) ?? []).length > 1 || (currency && /^[-+]?\d{1,3}(\.\d{3})+$/.test(text))) text = text.replace(/\./g, '');
    const number = Number(text);
    return Number.isFinite(number) ? number : null;
}

function format(value: number): string {
    if (Number.isInteger(value)) return String(value);
    return String(Number(value.toFixed(Math.abs(value) >= 100 ? 2 : 4)));
}

function cell(value: string): string {
    const clean = value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    return clean.length > 80 ? `${clean.slice(0, 80)}…` : clean;
}

function markdownTable(header: string[], rows: string[][]): string {
    return [`| ${header.map(cell).join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`, ...rows.map(row => `| ${header.map((_, i) => cell(row[i] ?? '')).join(' | ')} |`)].join('\n');
}

type Op = 'count' | 'sum' | 'mean' | 'min' | 'max' | 'median' | 'distinct';
const OPS: Op[] = ['count', 'sum', 'mean', 'min', 'max', 'median', 'distinct'];
const OP_LABEL: Record<Op, string> = { count: 'conteo', sum: 'suma', mean: 'media', min: 'mínimo', max: 'máximo', median: 'mediana', distinct: 'distintos' };
const COMPARE = ['=', '!=', '>', '>=', '<', '<=', 'contains', 'not_contains'] as const;

// Loops instead of Math.min(...values): a spread of 200 000 rows overflows the call stack.
const minOf = (numbers: number[]) => numbers.reduce((a, b) => (b < a ? b : a), Infinity);
const maxOf = (numbers: number[]) => numbers.reduce((a, b) => (b > a ? b : a), -Infinity);

function aggregate(op: Op, values: string[]): number | null {
    if (op === 'count') return values.filter(v => v.trim() !== '').length;
    if (op === 'distinct') return new Set(values.filter(v => v.trim() !== '')).size;
    const numbers = values.map(parseNumber).filter((n): n is number => n !== null);
    if (!numbers.length) return null;
    if (op === 'sum') return numbers.reduce((a, b) => a + b, 0);
    if (op === 'mean') return numbers.reduce((a, b) => a + b, 0) / numbers.length;
    if (op === 'min') return minOf(numbers);
    if (op === 'max') return maxOf(numbers);
    const sorted = [...numbers].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface TableQuery {
    sheet?: unknown;
    columns?: unknown;
    filter?: unknown;
    group_by?: unknown;
    metrics?: unknown;
    sort_by?: unknown;
    descending?: unknown;
    limit?: unknown;
}

/** Answers a query over one sheet; throws with a message the agent can act on. */
export function queryTable(sheets: Sheet[], query: TableQuery): string {
    if (!sheets.length) throw new Error('El archivo no tiene tablas legibles.');
    const sheetName = typeof query.sheet === 'string' ? query.sheet.trim() : '';
    const sheet = sheetName ? sheets.find(s => s.name.toLowerCase() === sheetName.toLowerCase()) : sheets[0];
    if (!sheet) throw new Error(`No existe la hoja "${sheetName}". Hojas: ${sheets.map(s => s.name).join(', ')}.`);
    if (sheet.rows.length < 1) throw new Error(`La hoja "${sheet.name}" está vacía.`);
    const header = sheet.rows[0].map((name, i) => name.trim() || `columna_${i + 1}`);
    const data = sheet.rows.slice(1);
    const columnIndex = (name: unknown): number => {
        const wanted = String(name ?? '').trim().toLowerCase();
        const index = header.findIndex(h => h.toLowerCase() === wanted);
        if (index === -1) throw new Error(`No existe la columna "${String(name)}" en "${sheet.name}". Columnas: ${header.join(', ')}.`);
        return index;
    };
    const otherSheets = sheets.length > 1 ? `\nOtras hojas: ${sheets.filter(s => s !== sheet).map(s => `${s.name} (${Math.max(0, s.rows.length - 1)} filas)`).join(', ')}.` : '';

    // Filters.
    let rows = data;
    const filters = Array.isArray(query.filter) ? query.filter : query.filter ? [query.filter] : [];
    for (const raw of filters) {
        const f = raw as { column?: unknown; op?: unknown; value?: unknown };
        const index = columnIndex(f.column);
        const op = (typeof f.op === 'string' ? f.op : '=') as typeof COMPARE[number];
        if (!COMPARE.includes(op)) throw new Error(`Operador de filtro "${String(f.op)}" no válido. Usa: ${COMPARE.join(', ')}.`);
        const target = String(f.value ?? '');
        const targetNumber = parseNumber(target);
        rows = rows.filter(row => {
            const value = row[index] ?? '';
            if (op === 'contains' || op === 'not_contains') return value.toLowerCase().includes(target.toLowerCase()) === (op === 'contains');
            const number = parseNumber(value);
            const comparison = number !== null && targetNumber !== null ? number - targetNumber : value.localeCompare(target, 'es', { sensitivity: 'base' });
            return op === '=' ? comparison === 0 : op === '!=' ? comparison !== 0 : op === '>' ? comparison > 0 : op === '>=' ? comparison >= 0 : op === '<' ? comparison < 0 : comparison <= 0;
        });
    }
    const limit = Math.min(MAX_RESULT_ROWS, Math.max(1, Math.trunc(Number(query.limit)) || 30));
    const groupBy = (Array.isArray(query.group_by) ? query.group_by : query.group_by ? [query.group_by] : []).map(columnIndex);
    const metrics = (Array.isArray(query.metrics) ? query.metrics : []).map(raw => {
        const m = raw as { column?: unknown; op?: unknown };
        const op = (typeof m.op === 'string' ? m.op : 'count') as Op;
        if (!OPS.includes(op)) throw new Error(`Operación "${String(m.op)}" no válida. Usa: ${OPS.join(', ')}.`);
        const index = m.column === undefined || m.column === '' ? null : columnIndex(m.column);
        if (index === null && op !== 'count') throw new Error(`La operación ${op} necesita "column".`);
        return { op, index, label: index === null ? 'filas' : `${OP_LABEL[op]} de ${header[index]}` };
    });
    const filterNote = filters.length ? ` (${rows.length} de ${data.length} filas tras los filtros)` : '';

    if (groupBy.length) {
        const groups = new Map<string, string[][]>();
        for (const row of rows) {
            const key = JSON.stringify(groupBy.map(i => (row[i] ?? '').trim()));
            groups.set(key, [...(groups.get(key) ?? []), row]);
        }
        const used = metrics.length ? metrics : [{ op: 'count' as Op, index: null, label: 'filas' }];
        let result = [...groups].map(([key, members]) => [...JSON.parse(key) as string[], ...used.map(m => {
            const value = m.index === null ? members.length : aggregate(m.op, members.map(r => r[m.index!] ?? ''));
            return value === null ? '' : format(value);
        })]);
        const resultHeader = [...groupBy.map(i => header[i]), ...used.map(m => m.label)];
        const sortIndex = typeof query.sort_by === 'string' ? resultHeader.findIndex(h => h.toLowerCase() === (query.sort_by as string).toLowerCase()) : resultHeader.length - 1;
        const sortAt = sortIndex >= 0 ? sortIndex : resultHeader.length - 1;
        const descending = query.descending !== false;
        result.sort((a, b) => {
            const x = parseNumber(a[sortAt]), y = parseNumber(b[sortAt]);
            const comparison = x !== null && y !== null ? x - y : a[sortAt].localeCompare(b[sortAt], 'es');
            return descending ? -comparison : comparison;
        });
        const total = result.length;
        result = result.slice(0, limit);
        return `Hoja "${sheet.name}": ${total} grupos${filterNote}${total > limit ? `; se muestran ${limit}` : ''}.\n${markdownTable(resultHeader, result)}${otherSheets}`;
    }

    if (metrics.length) {
        const values = metrics.map(m => {
            const value = m.index === null ? rows.length : aggregate(m.op, rows.map(r => r[m.index!] ?? ''));
            return value === null ? 'sin números' : format(value);
        });
        return `Hoja "${sheet.name}"${filterNote}:\n${markdownTable(metrics.map(m => m.label), [values])}${otherSheets}`;
    }

    if (Array.isArray(query.columns) && query.columns.length || filters.length) {
        const indices = Array.isArray(query.columns) && query.columns.length ? query.columns.map(columnIndex) : header.map((_, i) => i);
        const shown = rows.slice(0, limit).map(row => indices.map(i => row[i] ?? ''));
        return `Hoja "${sheet.name}": ${rows.length} filas${filterNote}${rows.length > limit ? `; se muestran ${limit}` : ''}.\n${markdownTable(indices.map(i => header[i]), shown)}${otherSheets}`;
    }

    // Profile of every column.
    const profile = header.map((name, i) => {
        const values = data.map(row => (row[i] ?? '').trim()).filter(Boolean);
        const numbers = values.map(parseNumber).filter((n): n is number => n !== null);
        const dates = values.filter(v => /^\d{4}-\d{2}-\d{2}/.test(v));
        const distinct = new Set(values).size;
        if (values.length && numbers.length >= values.length * 0.9) {
            const sum = numbers.reduce((a, b) => a + b, 0);
            return [name, 'número', String(values.length), String(distinct), `mín ${format(minOf(numbers))} · máx ${format(maxOf(numbers))} · media ${format(sum / numbers.length)} · suma ${format(sum)}`];
        }
        if (values.length && dates.length >= values.length * 0.9) {
            const sorted = [...dates].sort();
            return [name, 'fecha', String(values.length), String(distinct), `de ${sorted[0]} a ${sorted.at(-1)}`];
        }
        const counts = new Map<string, number>();
        for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
        const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([value, count]) => `${value.slice(0, 30)} (${count})`).join(', ');
        return [name, 'texto', String(values.length), String(distinct), distinct === values.length && values.length > 5 ? 'valores únicos' : top];
    });
    return `Hoja "${sheet.name}": ${data.length} filas y ${header.length} columnas (la primera fila se toma como encabezado).\n`
        + `${markdownTable(['columna', 'tipo', 'con valor', 'distintos', 'resumen'], profile)}\n\nPrimeras filas:\n${markdownTable(header, data.slice(0, 5))}${otherSheets}`;
}
