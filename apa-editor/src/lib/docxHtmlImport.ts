import { JSDOM } from 'jsdom';

/**
 * Turns the HTML Mammoth produces from a .docx into editor blocks.
 *
 * The importer is loss-preserving and makes no semantic decisions: it keeps the
 * structure Word declared (headings, lists with their nesting and numbering,
 * tables with merged cells, page breaks, images) and the inline formatting the
 * editor understands (see inlineMarks.ts). Deciding what a block *means* (cover
 * page, abstract, reference…) belongs to the model after import.
 */

export type ParsedBlock = {
    type: string;
    text?: string;
    metadata?: Record<string, unknown>;
};

function countMojibakeSignals(text: string): number {
    const matches = text.match(/(?:Ã.|Â.|â.|�)/g);
    return matches ? matches.length : 0;
}

export function repairMojibake(text: string): string {
    if (!text) return text;
    const suspiciousScore = countMojibakeSignals(text);
    if (suspiciousScore === 0) return text;

    const repaired = Buffer.from(text, 'latin1').toString('utf8');
    return countMojibakeSignals(repaired) < suspiciousScore ? repaired : text;
}

const HEADING_TYPES: Record<string, string> = {
    h1: 'Heading1', h2: 'Heading2', h3: 'Heading3', h4: 'Heading4', h5: 'Heading5', h6: 'Heading5',
};

/** A typed bullet at the start of a paragraph that Word did not mark as a list. */
const GLYPH_BULLET = /^[•▪◦■∙]\s*/;
const MARK_BULLET = /^[-–—*°]\s+/;

function stripTypedBullet(text: string): string | null {
    if (GLYPH_BULLET.test(text)) return text.replace(GLYPH_BULLET, '').trim();
    if (MARK_BULLET.test(text)) return text.replace(MARK_BULLET, '').trim();
    return null;
}

type NodeLike = {
    nodeType: number;
    nodeValue: string | null;
    childNodes: ArrayLike<NodeLike>;
    tagName?: string;
    getAttribute?: (name: string) => string | null;
};

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const BLOCK_LIST_TAGS = new Set(['ul', 'ol']);

function tagOf(node: NodeLike): string {
    return node.nodeType === ELEMENT_NODE ? String(node.tagName ?? '').toLowerCase() : '';
}

function children(node: NodeLike): NodeLike[] {
    return Array.from(node.childNodes);
}

function wrap(open: string, inner: string, close = open): string {
    return inner.trim() ? `${open}${inner}${close}` : inner;
}

/** Inline content of a node as editor markup (bold, italic, underline, links…). */
function inlineMarkup(node: NodeLike): string {
    if (node.nodeType === TEXT_NODE) return (node.nodeValue ?? '').replace(/ /g, ' ').replace(/[\r\n]+/g, ' ');
    if (node.nodeType !== ELEMENT_NODE) return '';

    const tag = tagOf(node);
    if (tag === 'img' || tag === 'hr') return '';
    if (tag === 'br') return ' ';
    const inner = children(node).map(inlineMarkup).join('');

    switch (tag) {
        case 'strong':
        case 'b':
            return wrap('**', inner);
        case 'em':
        case 'i':
            return wrap('*', inner);
        case 'u':
            return wrap('<u>', inner, '</u>');
        case 's':
        case 'strike':
        case 'del':
            return wrap('<s>', inner, '</s>');
        case 'sup':
            return wrap('<sup>', inner, '</sup>');
        case 'sub':
            return wrap('<sub>', inner, '</sub>');
        case 'p':
        case 'div':
            // Paragraphs nested in a list item or a cell are separated by a space, never glued.
            return inner + ' ';
        case 'a': {
            const href = node.getAttribute?.('href') ?? '';
            // Footnote / bookmark anchors are internal; their back-references carry no content.
            if (href.startsWith('#')) return /^#(?:footnote|endnote)-ref/i.test(href) ? '' : inner;
            if (!/^(?:https?:\/\/|mailto:)/i.test(href) || !inner.trim()) return inner;
            // Word underlines hyperlink runs by style: that is the link's look, not a formatting choice.
            const label = inner.replace(/<\/?u>/g, '');
            return label.trim() === href ? href : `[${label}](${href})`;
        }
        default:
            return inner;
    }
}

function plainText(node: NodeLike): string {
    if (node.nodeType === TEXT_NODE) return (node.nodeValue ?? '').replace(/ /g, ' ');
    return children(node).map(plainText).join('');
}

const clean = (markup: string): string => repairMojibake(markup.replace(/\s+/g, ' ').trim());

function collectImages(node: NodeLike, out: NodeLike[]): void {
    if (tagOf(node) === 'img') out.push(node);
    else children(node).forEach(child => collectImages(child, out));
}

function decodeBlock(tag: string, markup: string, plain: string): ParsedBlock | null {
    if (tag in HEADING_TYPES) {
        const text = repairMojibake(plain.replace(/\s+/g, ' ').trim());
        return text ? { type: HEADING_TYPES[tag], text } : null;
    }
    const text = clean(markup);
    if (!text) return null;
    if (tag === 'li') return { type: 'ListItem', text: stripTypedBullet(text) ?? text };
    const bullet = stripTypedBullet(text);
    return bullet !== null ? { type: 'ListItem', text: bullet } : { type: 'Paragraph', text };
}

function paragraphBlocks(element: NodeLike, out: ParsedBlock[]): void {
    const tag = tagOf(element);

    // A page break inside a paragraph splits it; the break itself is an explicit block.
    const parts: NodeLike[][] = [[]];
    for (const child of children(element)) {
        if (tagOf(child) === 'hr') parts.push([]);
        else parts[parts.length - 1].push(child);
    }

    parts.forEach((part, partIndex) => {
        const holder: NodeLike = { nodeType: ELEMENT_NODE, nodeValue: null, childNodes: part, tagName: tag };
        const images: NodeLike[] = [];
        part.forEach(child => collectImages(child, images));

        if (images.length > 0) {
            // Alt text can describe an equation, a figure or anything else in any language: keep it as
            // source data. Text beside an image stays ordinary content, never a localized caption.
            for (const image of images) {
                const src = image.getAttribute?.('src');
                if (!src) continue;
                const altText = repairMojibake((image.getAttribute?.('alt') ?? '').trim());
                out.push({ type: 'Figure', text: '', metadata: { src, ...(altText ? { altText } : {}) } });
            }
        }

        const block = decodeBlock(tag, inlineMarkup(holder), plainText(holder));
        if (block) out.push(block);
        if (partIndex < parts.length - 1) out.push({ type: 'PageBreak' });
    });
}

function listBlocks(list: NodeLike, level: number, out: ParsedBlock[]): void {
    const ordered = tagOf(list) === 'ol';
    for (const item of children(list)) {
        if (tagOf(item) !== 'li') continue;

        const own: NodeLike[] = [];
        const nested: NodeLike[] = [];
        for (const child of children(item)) {
            (BLOCK_LIST_TAGS.has(tagOf(child)) ? nested : own).push(child);
        }
        const holder: NodeLike = { nodeType: ELEMENT_NODE, nodeValue: null, childNodes: own, tagName: 'li' };
        const text = clean(inlineMarkup(holder));
        if (text) {
            const metadata = ordered || level > 0 ? { ...(ordered ? { ordered: true } : {}), ...(level > 0 ? { level } : {}) } : undefined;
            out.push({ type: 'ListItem', text: stripTypedBullet(text) ?? text, ...(metadata ? { metadata } : {}) });
        }
        nested.forEach(sub => listBlocks(sub, level + 1, out));
    }
}

type GridCell = { text: string; header: boolean };

function tableBlock(table: NodeLike & { rows?: ArrayLike<NodeLike> }, out: ParsedBlock[]): void {
    const rows = Array.from(table.rows ?? []);
    if (rows.length === 0) return;

    const grid: GridCell[][] = [];
    const merges: Array<{ row: number; col: number; colSpan?: number; rowSpan?: number }> = [];
    const taken = new Set<string>();
    let headerRows = 0;
    let stillHeader = true;

    rows.forEach((row, rowIndex) => {
        const cells = Array.from((row as unknown as { cells?: ArrayLike<NodeLike> }).cells ?? []);
        const line: GridCell[] = grid[rowIndex] ?? (grid[rowIndex] = []);
        let col = 0;
        let allHeader = cells.length > 0;
        for (const cell of cells) {
            while (taken.has(`${rowIndex}:${col}`)) col += 1;
            const colSpan = Math.max(1, Number((cell as unknown as { colSpan?: number }).colSpan) || 1);
            const rowSpan = Math.max(1, Number((cell as unknown as { rowSpan?: number }).rowSpan) || 1);
            const isHeader = tagOf(cell) === 'th';
            allHeader = allHeader && isHeader;
            const text = clean(inlineMarkup(cell)).replace(/\|/g, '\\|');
            line[col] = { text, header: isHeader };
            for (let dr = 0; dr < rowSpan; dr++) {
                for (let dc = 0; dc < colSpan; dc++) {
                    if (dr === 0 && dc === 0) continue;
                    taken.add(`${rowIndex + dr}:${col + dc}`);
                    const covered = grid[rowIndex + dr] ?? (grid[rowIndex + dr] = []);
                    covered[col + dc] = { text: '', header: isHeader };
                }
            }
            if (colSpan > 1 || rowSpan > 1) {
                merges.push({ row: rowIndex, col, ...(colSpan > 1 ? { colSpan } : {}), ...(rowSpan > 1 ? { rowSpan } : {}) });
            }
            col += colSpan;
        }
        if (stillHeader && allHeader) headerRows += 1;
        else stillHeader = false;
    });

    const rowTotal = Math.min(rows.length, grid.length);
    const width = Math.max(1, ...grid.slice(0, rowTotal).map(line => line.length));
    // A header that spans every row is not a header: Word files written by other tools mark rows with a bare
    // <w:tblHeader/> (even when it is "false"), which Mammoth reads as "header" for the whole table.
    const declaredHeaderRows = headerRows >= rowTotal ? 0 : headerRows;
    const headerRowCount = Math.max(1, declaredHeaderRows);
    // A header cell is bold by definition of the header row; deliberate bold anywhere else is kept.
    const cellText = (cell: GridCell | undefined, row: number) => (
        cell && cell.header && row < headerRowCount ? cell.text.replace(/^\*\*([^*]+)\*\*$/, '$1') : (cell?.text ?? '')
    );
    const lines = Array.from({ length: rowTotal }, (_, r) => {
        const line = grid[r] ?? [];
        return `| ${Array.from({ length: width }, (_, c) => cellText(line[c], r)).join(' | ')} |`;
    });
    if (lines.length === 0) return;
    lines.splice(1, 0, `| ${Array(width).fill('---').join(' | ')} |`);

    const tablePresentation = {
        ...(declaredHeaderRows > 1 ? { headerRows: declaredHeaderRows } : {}),
        ...(merges.length > 0 ? { merges } : {}),
    };
    out.push({
        type: 'Table',
        text: lines.join('\n'),
        ...(Object.keys(tablePresentation).length > 0 ? { metadata: { presentation: { table: tablePresentation } } } : {}),
    });
}

function walk(container: NodeLike, out: ParsedBlock[]): void {
    for (const node of children(container)) {
        if (node.nodeType !== ELEMENT_NODE) continue;
        const tag = tagOf(node);
        if (tag === 'hr') out.push({ type: 'PageBreak' });
        else if (tag in HEADING_TYPES || tag === 'p' || tag === 'li') paragraphBlocks(node, out);
        else if (BLOCK_LIST_TAGS.has(tag)) listBlocks(node, 0, out);
        else if (tag === 'table') tableBlock(node as NodeLike & { rows?: ArrayLike<NodeLike> }, out);
        else walk(node, out);
    }
}

export function parseMammothHtmlToBlocks(html: string): ParsedBlock[] {
    if (!html.trim()) return [];
    // Scripts never run and nothing is fetched: the HTML is only walked as a tree.
    const dom = new JSDOM(`<!DOCTYPE html><body>${html}</body>`);
    try {
        const blocks: ParsedBlock[] = [];
        walk(dom.window.document.body as unknown as NodeLike, blocks);
        return blocks;
    } finally {
        dom.window.close();
    }
}
