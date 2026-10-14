import JSZip from 'jszip';
import type { ProjectDocumentFormat } from './projectFilter';
import type { ProjectDocumentMeta } from './types';

/**
 * Text of the documents inside an uploaded folder (PDF, Word, Excel, PowerPoint), extracted
 * once on upload so the agent reads and searches them like any text file.
 * Spreadsheets become one CSV section per sheet ("## Hoja: …"), slides one section per slide.
 */

const MAX_PDF_PAGES = 300;
const MAX_DOCUMENT_CHARS = 2_000_000;
const MAX_SHEET_ROWS = 200_000;
/** Fewer visible characters than this and a PDF page counts as a scan or an image. */
const MIN_PAGE_TEXT = 25;
export const TEXTLESS_PAGE_NOTE = '[Página sin texto legible (escaneada o imagen): para leerla usa view_project_pdf_pages con este número de página.]';
/** Width in pixels of a PDF page shown to the model: enough to read the body text of a scan. */
const PAGE_IMAGE_WIDTH = 1500;

export interface ExtractedDocument { text: string; meta: ProjectDocumentMeta }

function decodeXml(value: string): string {
    return value
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function attribute(tag: string, name: string): string | undefined {
    const match = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
    return match ? decodeXml(match[1]) : undefined;
}

/** Text of every <prefix:t> run inside a fragment. */
function runs(xml: string, prefix: string): string {
    return [...xml.matchAll(new RegExp(`<${prefix}:t(?:\\s[^>]*)?>([\\s\\S]*?)</${prefix}:t>`, 'g'))].map(m => decodeXml(m[1])).join('');
}

async function zipText(zip: JSZip, path: string): Promise<string | null> {
    const file = zip.file(path);
    return file ? file.async('string') : null;
}

/** Relationship id → target path (resolved against `base`). */
async function relationships(zip: JSZip, relsPath: string, base: string): Promise<Map<string, string>> {
    const xml = await zipText(zip, relsPath) ?? '';
    const map = new Map<string, string>();
    for (const [tag] of xml.matchAll(/<Relationship\b[^>]*>/g)) {
        const id = attribute(tag, 'Id');
        const target = attribute(tag, 'Target');
        if (!id || !target) continue;
        const parts = (target.startsWith('/') ? target.slice(1) : `${base}/${target}`).split('/');
        const resolved: string[] = [];
        for (const part of parts) {
            if (part === '..') resolved.pop();
            else if (part && part !== '.') resolved.push(part);
        }
        map.set(id, resolved.join('/'));
    }
    return map;
}

/** Title, authors and date from docProps/core.xml of an Office file. */
async function officeMeta(zip: JSZip): Promise<ProjectDocumentMeta> {
    const xml = await zipText(zip, 'docProps/core.xml');
    if (!xml) return {};
    const field = (name: string) => {
        const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
        return match ? decodeXml(match[1]).trim() : '';
    };
    const title = field('dc:title');
    const creator = field('dc:creator');
    const created = field('dcterms:created');
    return {
        ...(title ? { title } : {}),
        ...(creator ? { authors: creator.split(/\s*[;,]\s*(?=\S)/).filter(Boolean) } : {}),
        ...(/^\d{4}/.test(created) ? { year: Number(created.slice(0, 4)) } : {}),
    };
}

// ------------------------------------------------------------------- PDF ---

/** PDF producers' placeholder titles that say nothing about the document. */
function usefulTitle(title: string | undefined): string | undefined {
    const clean = title?.replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 4) return undefined;
    if (/^(untitled|sin t[ií]tulo|microsoft word|document\d*|documento\d*|title|presentation|\d+)\b/i.test(clean) || /\.(docx?|pdf|tex|indd|dvi)$/i.test(clean)) return undefined;
    return clean;
}

/** Identifiers and year found in the first pages; the agent verifies them before citing. */
export function scanBibliographicIds(text: string): Pick<ProjectDocumentMeta, 'doi' | 'arxiv' | 'isbn' | 'year'> {
    const doi = /\b(10\.\d{4,9}\/[^\s"<>]+)/i.exec(text)?.[1].replace(/[.,;:)\]}>]+$/, '');
    const arxiv = /\barXiv:\s?(\d{4}\.\d{4,5})(?:v\d+)?/i.exec(text)?.[1];
    const isbn = /\bISBN(?:-1[03])?:?\s*((?:97[89][- ]?)?(?:\d[- ]?){9}[\dX])\b/i.exec(text)?.[1].replace(/\s/g, '');
    const copyright = /(?:©|\(c\)|copyright|published(?: online)?:?|publicado:?|received:?)\s*(?:\d{1,2}\s+(?:de\s+)?)?(?:[a-záéíóú]+\.?,?\s+(?:de\s+)?)?(?:\d{1,2},?\s+)?((?:19|20)\d{2})\b/i.exec(text)?.[1];
    return {
        ...(doi ? { doi } : {}),
        ...(arxiv ? { arxiv } : {}),
        ...(isbn ? { isbn } : {}),
        ...(copyright ? { year: Number(copyright) } : {}),
    };
}

async function extractPdf(bytes: Buffer): Promise<ExtractedDocument> {
    const { openPdfDocument } = await import('@/lib/referenceTools');
    const pdf = await openPdfDocument(bytes);
    const pages = Math.min(pdf.numPages, MAX_PDF_PAGES);
    const parts: string[] = [];
    let length = 0;
    let titleCandidate = '';
    const textless: number[] = [];
    for (let number = 1; number <= pages && length < MAX_DOCUMENT_CHARS; number++) {
        const page = await pdf.getPage(number);
        const content = await page.getTextContent();
        const items = content.items.filter((item: any) => 'str' in item);
        if (number === 1) {
            // The title is usually the largest text on the first page.
            const size = (item: any) => Math.abs(item.transform?.[3] ?? item.height ?? 0);
            const largest = Math.max(0, ...items.filter((item: any) => item.str.trim().length > 2).map(size));
            titleCandidate = items.filter((item: any) => item.str.trim() && size(item) >= largest - 0.5).map((item: any) => item.str.trim()).join(' ').replace(/\s+/g, ' ').slice(0, 300);
        }
        const text = items.map((item: any) => item.str + (item.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
        // A page with almost no text is usually a scan or a picture: the agent can look at it.
        if (text.replace(/\s/g, '').length < MIN_PAGE_TEXT) {
            textless.push(number);
            parts.push(`[Página ${number}]\n${text ? `${text}\n` : ''}${TEXTLESS_PAGE_NOTE}`);
        } else parts.push(`[Página ${number}]\n${text}`);
        length += text.length;
    }
    let info: any = {};
    try { info = (await pdf.getMetadata())?.info ?? {}; } catch { /* sin metadatos */ }
    const firstPages = parts.slice(0, 3).join('\n');
    const ids = scanBibliographicIds(`${info.Subject ?? ''}\n${info.Keywords ?? ''}\n${firstPages}`);
    const created = /^D:(\d{4})/.exec(info.CreationDate ?? '')?.[1];
    const author = typeof info.Author === 'string' ? info.Author.trim() : '';
    const title = usefulTitle(info.Title) ?? usefulTitle(titleCandidate);
    const meta: ProjectDocumentMeta = {
        pages: pdf.numPages,
        ...(title ? { title } : {}),
        ...(author ? { authors: author.split(/\s*(?:;|,\s*(?=[A-ZÁÉÍÓÚÑ][^,]*\s)|\sand\s|\sy\s)\s*/).map((a: string) => a.trim()).filter(Boolean) } : {}),
        ...ids,
        ...(ids.year === undefined && created ? { year: Number(created), yearSource: 'metadatos' as const } : {}),
    };
    if (textless.length) meta.textlessPages = textless.slice(0, 500);
    if (textless.length === pages) meta.scanned = true;
    const note = pdf.numPages > pages ? `\n\n[Se extrajeron las primeras ${pages} de ${pdf.numPages} páginas.]` : '';
    return { text: parts.join('\n\n').slice(0, MAX_DOCUMENT_CHARS) + note, meta };
}

// ------------------------------------------------------------------ DOCX ---

async function extractDocx(bytes: Buffer): Promise<ExtractedDocument> {
    const { docxToMarkdown } = await import('./docxMarkdown');
    let images = 0;
    const text = await docxToMarkdown(bytes, { onImage: async image => `[Imagen ${++images}${image.alt ? `: ${image.alt.slice(0, 200)}` : ''}]` });
    const meta = await officeMeta(await JSZip.loadAsync(bytes));
    return { text: text.slice(0, MAX_DOCUMENT_CHARS), meta: { ...meta, ...scanBibliographicIds(text.slice(0, 20000)), ...(meta.year ? { year: meta.year } : {}) } };
}

// ------------------------------------------------------------------ XLSX ---

/** Number formats Excel uses for dates (built-in ids and custom codes with day/month/year). */
const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function columnIndex(reference: string): number {
    let index = 0;
    for (const char of reference.replace(/\d+$/, '')) index = index * 26 + (char.charCodeAt(0) - 64);
    return index - 1;
}

function csvField(value: string): string {
    return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function excelDate(serial: number, date1904: boolean): string {
    const ms = Math.round((serial + (date1904 ? 1462 : 0)) * 86_400_000) + Date.UTC(1899, 11, 30);
    const iso = new Date(ms).toISOString();
    return serial % 1 === 0 ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
}

async function extractXlsx(bytes: Buffer): Promise<ExtractedDocument> {
    const zip = await JSZip.loadAsync(bytes);
    const workbook = await zipText(zip, 'xl/workbook.xml');
    if (!workbook) throw new Error('El libro de Excel no tiene xl/workbook.xml');
    const date1904 = /date1904="(?:1|true)"/.test(workbook);
    const shared = [...(await zipText(zip, 'xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => [...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t => decodeXml(t[1])).join(''));
    const styles = await zipText(zip, 'xl/styles.xml') ?? '';
    const customDates = new Set([...styles.matchAll(/<numFmt\b[^>]*>/g)].map(([tag]) => tag)
        .filter(tag => /[dmyh]/i.test((attribute(tag, 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, '')))
        .map(tag => Number(attribute(tag, 'numFmtId'))));
    const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '';
    const styleIsDate = [...cellXfs.matchAll(/<xf\b[^>]*>/g)].map(([tag]) => {
        const id = Number(attribute(tag, 'numFmtId') ?? 0);
        return DATE_FORMAT_IDS.has(id) || customDates.has(id);
    });
    const rels = await relationships(zip, 'xl/_rels/workbook.xml.rels', 'xl');
    const sheets: NonNullable<ProjectDocumentMeta['sheets']> = [];
    const sections: string[] = [];
    let length = 0;
    for (const [tag] of workbook.matchAll(/<sheet\b[^>]*>/g)) {
        const name = attribute(tag, 'name') ?? `Hoja ${sheets.length + 1}`;
        const target = rels.get(attribute(tag, 'r:id') ?? '');
        const xml = target ? await zipText(zip, target) : null;
        if (!xml) continue;
        const rows: string[][] = [];
        let columns = 0;
        for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
            if (rows.length >= MAX_SHEET_ROWS) break;
            const row: string[] = [];
            for (const cell of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
                const attrs = cell[1];
                const body = cell[2] ?? '';
                const ref = attribute(attrs, 'r');
                const index = ref ? columnIndex(ref) : row.length;
                const type = attribute(attrs, 't');
                const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
                let value = '';
                if (type === 's') value = shared[Number(raw)] ?? '';
                else if (type === 'inlineStr') value = [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t => decodeXml(t[1])).join('');
                else if (type === 'b') value = raw === '1' ? 'VERDADERO' : 'FALSO';
                else if (raw !== undefined) {
                    value = decodeXml(raw);
                    const style = Number(attribute(attrs, 's') ?? -1);
                    if (type !== 'str' && type !== 'e' && styleIsDate[style] && /^-?\d+(\.\d+)?$/.test(value)) value = excelDate(Number(value), date1904);
                }
                while (row.length < index) row.push('');
                row[index] = value;
            }
            if (row.some(value => value !== '')) {
                rows.push(row);
                columns = Math.max(columns, row.length);
            }
        }
        sheets.push({ name, rows: rows.length, columns });
        const csv = rows.map(row => row.map(csvField).join(',')).join('\n');
        sections.push(`## Hoja: ${name}\n${csv}`);
        length += csv.length;
        if (length > MAX_DOCUMENT_CHARS * 10) break;
    }
    return { text: sections.join('\n\n'), meta: { ...(await officeMeta(zip)), sheets } };
}

// ------------------------------------------------------------------ PPTX ---

async function extractPptx(bytes: Buffer): Promise<ExtractedDocument> {
    const zip = await JSZip.loadAsync(bytes);
    const presentation = await zipText(zip, 'ppt/presentation.xml') ?? '';
    const rels = await relationships(zip, 'ppt/_rels/presentation.xml.rels', 'ppt');
    const order = [...presentation.matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => rels.get(attribute(tag, 'r:id') ?? '')).filter((p): p is string => Boolean(p));
    const sections: string[] = [];
    for (const [i, slidePath] of order.entries()) {
        const xml = await zipText(zip, slidePath);
        if (!xml) continue;
        const paragraphs = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>|<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map(m => runs(m[1] ?? m[2] ?? '', 'a').trim()).filter(Boolean);
        const slideRels = await relationships(zip, slidePath.replace(/([^/]+)$/, '_rels/$1.rels'), slidePath.slice(0, slidePath.lastIndexOf('/')));
        const notesPath = [...slideRels.values()].find(target => /notesSlide/.test(target));
        const notesXml = notesPath ? await zipText(zip, notesPath) : null;
        const notes = notesXml ? [...notesXml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map(m => runs(m[1], 'a').trim()).filter(line => line && !/^\d+$/.test(line)) : [];
        sections.push([`## Diapositiva ${i + 1}`, ...paragraphs, ...(notes.length ? [`Notas del orador: ${notes.join(' ')}`] : [])].join('\n'));
    }
    return { text: sections.join('\n\n').slice(0, MAX_DOCUMENT_CHARS), meta: { ...(await officeMeta(zip)), slides: order.length } };
}

export async function extractProjectDocument(format: ProjectDocumentFormat, bytes: Buffer): Promise<ExtractedDocument> {
    if (format === 'pdf') return extractPdf(bytes);
    if (format === 'docx') return extractDocx(bytes);
    if (format === 'xlsx') return extractXlsx(bytes);
    return extractPptx(bytes);
}

/**
 * PDF pages rendered as JPEG, so a model that sees images can read scans, photos of
 * documents, charts and tables. Uses @napi-rs/canvas, which pdf.js installs with itself.
 */
export async function renderPdfPages(bytes: Buffer, pages: number[]): Promise<Array<{ page: number; jpeg: Buffer }>> {
    const { openPdfDocument } = await import('@/lib/referenceTools');
    const pdf = await openPdfDocument(bytes);
    try {
        const factory = pdf.canvasFactory;
        if (!factory) throw new Error('Este servidor no puede convertir páginas de PDF a imagen.');
        const rendered: Array<{ page: number; jpeg: Buffer }> = [];
        for (const number of pages) {
            if (!Number.isInteger(number) || number < 1 || number > pdf.numPages) throw new Error(`La página ${number} no existe; el PDF tiene ${pdf.numPages}.`);
            const page = await pdf.getPage(number);
            const base = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: Math.min(4, PAGE_IMAGE_WIDTH / base.width) });
            const { canvas, context } = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
            // Scans can be transparent where nothing is printed; the sheet is painted white first.
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: context, viewport, canvas }).promise;
            rendered.push({ page: number, jpeg: Buffer.from(await canvas.encode('jpeg', 82)) });
            page.cleanup();
        }
        return rendered;
    } finally {
        await pdf.destroy();
    }
}
