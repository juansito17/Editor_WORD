import JSZip from 'jszip';
import mammoth from 'mammoth';
import { JSDOM } from 'jsdom';
import { extractEquations, replaceEquationPlaceholders } from '@/lib/docxEquations';

/**
 * Reads a .docx chat attachment as Markdown for the model: headings, lists, tables,
 * inline emphasis, links and footnotes come from Mammoth's HTML, and equations
 * (which Mammoth drops) are converted from OMML to LaTeX — `$…$` inline and
 * `$$…$$` for display equations. Image bytes are never embedded: each image
 * becomes a label (the caller's `onImage`, or `[Imagen: alt]`) so the model
 * knows where it is.
 */

type Ctx = { inTable: boolean };

function inline(node: Node, ctx: Ctx): string {
    if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s*\n\s*/g, ' ');
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    const inner = () => Array.from(el.childNodes).map(c => inline(c, ctx)).join('');
    const wrap = (mark: string) => {
        const text = inner();
        const trimmed = text.trim();
        if (!trimmed) return text;
        const lead = text.match(/^\s*/)?.[0] ?? '';
        const trail = text.match(/\s*$/)?.[0] ?? '';
        return `${lead}${mark}${trimmed}${mark}${trail}`;
    };
    switch (el.tagName.toLowerCase()) {
        case 'strong': case 'b': return wrap('**');
        case 'em': case 'i': return wrap('*');
        case 's': case 'del': case 'strike': return wrap('~~');
        case 'sup': return `<sup>${inner()}</sup>`;
        case 'sub': return `<sub>${inner()}</sub>`;
        case 'br': return ctx.inTable ? '<br>' : '\n';
        case 'img': {
            const alt = (el.getAttribute('alt') ?? '').trim();
            if (el.hasAttribute('data-label')) return alt;
            return alt ? `[Imagen: ${alt}]` : '[Imagen]';
        }
        case 'a': {
            const href = el.getAttribute('href') ?? '';
            const text = inner();
            // Internal anchors (footnote references, bookmarks) keep only their text.
            return href && !href.startsWith('#') && text.trim() ? `[${text}](${href})` : text;
        }
        default: return inner();
    }
}

function list(el: Element, depth: number, ctx: Ctx): string[] {
    const ordered = el.tagName.toLowerCase() === 'ol';
    const lines: string[] = [];
    let index = 0;
    for (const item of Array.from(el.children)) {
        if (item.tagName.toLowerCase() !== 'li') continue;
        index++;
        const text = Array.from(item.childNodes)
            .filter(c => !(c.nodeType === 1 && ['ul', 'ol'].includes((c as Element).tagName.toLowerCase())))
            .map(c => c.nodeType === 1 && ['p', 'table'].includes((c as Element).tagName.toLowerCase()) ? blocks(c as Element, ctx).join(' ') : inline(c, ctx))
            .join('').trim();
        lines.push(`${'  '.repeat(depth)}${ordered ? `${index}.` : '-'} ${text}`);
        for (const nested of Array.from(item.children)) {
            if (['ul', 'ol'].includes(nested.tagName.toLowerCase())) lines.push(...list(nested, depth + 1, ctx));
        }
    }
    return lines;
}

function table(el: Element): string {
    const ctx: Ctx = { inTable: true };
    const rows = Array.from(el.querySelectorAll('tr')).filter(tr => tr.closest('table') === el);
    const grid: string[][] = [];
    rows.forEach((tr, r) => {
        grid[r] ??= [];
        let c = 0;
        for (const cell of Array.from(tr.children)) {
            if (!['td', 'th'].includes(cell.tagName.toLowerCase())) continue;
            while (grid[r][c] !== undefined) c++;
            const text = Array.from(cell.childNodes)
                .map(n => n.nodeType === 1 && ['p', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes((n as Element).tagName.toLowerCase())
                    ? blocks(n as Element, ctx).join('<br>')
                    : inline(n, ctx))
                .filter(Boolean).join('<br>').trim().replace(/\|/g, '\\|').replace(/\n/g, '<br>');
            const colSpan = Math.max(1, Number(cell.getAttribute('colspan')) || 1);
            const rowSpan = Math.max(1, Number(cell.getAttribute('rowspan')) || 1);
            for (let dr = 0; dr < rowSpan; dr++) {
                grid[r + dr] ??= [];
                for (let dc = 0; dc < colSpan; dc++) grid[r + dr][c + dc] = dr === 0 && dc === 0 ? text : '';
            }
            c += colSpan;
        }
    });
    if (!grid.length) return '';
    const width = Math.max(1, ...grid.map(row => row.length));
    const line = (row: string[]) => `| ${Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ')} |`;
    return [line(grid[0]), `| ${Array(width).fill('---').join(' | ')} |`, ...grid.slice(1).map(line)].join('\n');
}

function blocks(el: Element, ctx: Ctx): string[] {
    const tag = el.tagName.toLowerCase();
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
        const text = inline(el, ctx).trim();
        return text ? [`${'#'.repeat(Number(heading[1]))} ${text}`] : [];
    }
    if (tag === 'p') {
        const text = inline(el, ctx).trim();
        return text ? [text] : [];
    }
    if (tag === 'ul' || tag === 'ol') return [list(el, 0, ctx).join('\n')];
    if (tag === 'table') return [table(el)];
    if (tag === 'hr') return ['---'];
    return Array.from(el.childNodes).flatMap(c => c.nodeType === 1 ? blocks(c as Element, ctx) : (c.textContent ?? '').trim() ? [(c.textContent ?? '').trim()] : []);
}

export function mammothHtmlToMarkdown(html: string): string {
    const { document } = new JSDOM(`<body>${html}</body>`).window;
    return Array.from(document.body.childNodes)
        .flatMap(node => node.nodeType === 1 ? blocks(node as Element, { inTable: false }) : (node.textContent ?? '').trim() ? [(node.textContent ?? '').trim()] : [])
        .filter(Boolean)
        .join('\n\n');
}

export interface DocxImage { bytes: Buffer; contentType: string; alt: string }

/**
 * Markdown of a .docx, with equations as LaTeX; throws when the file is not a readable Word document.
 * `onImage` receives each embedded image in document order and returns the text that stands for it.
 */
export async function docxToMarkdown(bytes: Buffer, options: { onImage?: (image: DocxImage) => Promise<string> } = {}): Promise<string> {
    const zip = await JSZip.loadAsync(bytes);
    const file = zip.file('word/document.xml');
    if (!file) throw new Error('DOCX sin word/document.xml');
    const { xml, equations } = extractEquations(await file.async('string'));
    let input = bytes;
    if (equations.length) {
        zip.file('word/document.xml', xml);
        input = await zip.generateAsync({ type: 'nodebuffer' });
    }
    const { value } = await mammoth.convertToHtml(
        { buffer: input },
        {
            styleMap: ["br[type='page'] => hr:fresh"],
            // Image bytes would flood the model's context: each image becomes a short label.
            convertImage: mammoth.images.imgElement(async image => {
                const alt = ((image as { altText?: string }).altText || '').trim();
                if (!options.onImage) return { src: '', alt };
                const label = await options.onImage({ bytes: Buffer.from(await image.read('base64'), 'base64'), contentType: image.contentType, alt });
                return { src: '', alt: label, 'data-label': '1' };
            }),
        },
    );
    return replaceEquationPlaceholders(mammothHtmlToMarkdown(value), equations, eq => eq.display ? `$$${eq.latex}$$` : `$${eq.latex}$`);
}
