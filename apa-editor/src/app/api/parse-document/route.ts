import { NextResponse } from 'next/server';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import { hasEmbeddedEditorState, readEmbeddedEditorState } from '@/lib/docxEmbeddedState';

type ParsedBlock = {
    type: string;
    text?: string;
    metadata?: Record<string, unknown>;
};

type ParsedComment = {
    id: string;
    text: string;
    author: string;
    date: string;
    blockIndices: number[];
    selection: string;
    status: 'pending' | 'completed';
};

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Failed to parse DOCX';
}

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

function normalizeApaNote(value: string): string {
    return repairMojibake(value).replace(/^(?:Nota|Note)\.?\s*/i, '').trim();
}

function normalizeMetadataStrings(metadata?: Record<string, unknown>): Record<string, unknown> | undefined {
    if (!metadata) return metadata;

    return Object.fromEntries(
        Object.entries(metadata).map(([key, value]) => {
            if (typeof value !== 'string') return [key, value];
            return [key, key === 'note' ? normalizeApaNote(value) : repairMojibake(value)];
        })
    );
}

function decodeHtmlEntities(text: string): string {
    return repairMojibake(
        text.replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&nbsp;/g, ' ')
    );
}

function cleanContent(htmlContent: string): string {
    let text = htmlContent;

    // Convert bold: <strong> or <b>, with or without attributes, supporting newlines
    text = text.replace(/<(?:strong|b)(?:\s[^>]*)?>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**');

    // Convert italic: <em> or </em>, with or without attributes, supporting newlines
    text = text.replace(/<(?:em|i)(?:\s[^>]*)?>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*');

    // Strip other HTML tags
    text = text.replace(/<[^>]+>/g, '');

    // Decode HTML entities
    text = decodeHtmlEntities(text);

    return text.trim();
}

function isMathEquation(altText: string): boolean {
    if (!altText) return false;
    const trimmed = altText.trim();

    // If it looks like a file name (e.g. image.png, photo.jpg), it's not an equation
    if (/\.(png|jpg|jpeg|gif|svg|webp|bmp|tiff|wmf|emf)$/i.test(trimmed)) {
        return false;
    }

    // If it starts with common image labels, it's probably a figure description, not an equation
    if (/^(figura|figure|fig\.|imagen|image|photo|foto|gráfica|grafica|chart|diagrama|mapa|canvas)/i.test(trimmed)) {
        return false;
    }

    // 1. Check for LaTeX-like math indicators (e.g. \frac, \sqrt, \alpha, \beta, etc.)
    if (/\\(frac|sqrt|alpha|beta|gamma|delta|theta|sigma|mu|pi|lambda|phi|omega|sum|int|times|cdot|approx|leq|geq|mathbf|math)/i.test(trimmed)) {
        return true;
    }

    // 2. Contains subscript/superscript patterns like x^2, x_i, or x_1
    if (/\w[\^_]\{?\d+\}?/i.test(trimmed)) {
        return true;
    }
    if (/\w[\^_]\w/i.test(trimmed)) {
        return true;
    }

    // 3. Contains standard math operators and numbers/variables (e.g. "CPTP = 250 * 3.000 USD = 750.000 USD")
    // Check if there is an equal sign and mathematical operators/numbers
    const hasEqual = trimmed.includes('=');
    const hasDigits = /\d/.test(trimmed);
    const hasMathChars = /[\+\-\*\/÷±×•\^]/.test(trimmed);

    // If it has '=', some numbers, and is short/typical equation structure
    if (hasEqual && (hasDigits || hasMathChars) && trimmed.length < 150) {
        return true;
    }

    // 4. Case where there is no '=' but it's a clear mathematical expression (e.g., "2 + 2" or "a^2 + b^2")
    if (hasMathChars && hasDigits && trimmed.length < 50) {
        return true;
    }

    return false;
}

function createBlock(tag: string, content: string): ParsedBlock {
    // Headings don't need markdown bold/italic markers — their type implies formatting
    const isHeading = tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6';
    const text = repairMojibake(isHeading ? content.replace(/\*\*/g, '').replace(/\*/g, '').trim() : content);
    if (tag === 'h1') return { type: 'Heading1', text };
    if (tag === 'h2') return { type: 'Heading2', text };
    if (tag === 'h3') return { type: 'Heading3', text };
    if (tag === 'h4') return { type: 'Heading4', text };
    if (tag === 'h5' || tag === 'h6') return { type: 'Heading5', text };

    const bulletRegex = /^[•\-–—*▪◦■∙°]\s*/;
    if (tag === 'li') {
        return { type: 'ListItem', text: text.replace(bulletRegex, '').trim() };
    }
    if (tag === 'p' && bulletRegex.test(text)) {
        return { type: 'ListItem', text: text.replace(bulletRegex, '').trim() };
    }

    return { type: 'Paragraph', text };
}

function parseMammothHtmlToBlocks(html: string): ParsedBlock[] {
    const blocks: ParsedBlock[] = [];
    const regex = /<hr\s*\/?>|<(h[1-6]|p|li|table)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
    let match;

    while ((match = regex.exec(html)) !== null) {
        if (match[0].toLowerCase().startsWith('<hr')) {
            blocks.push({ type: 'PageBreak' });
            continue;
        }

        const tag = match[1].toLowerCase();
        let content = match[2] || '';

        if (tag === 'table') {
            const trRegex = /<tr(?:[^>]*)>([\s\S]*?)<\/tr>/gi;
            const cellRegex = /<(td|th)(?:[^>]*)>([\s\S]*?)<\/\1>/gi;
            let trMatch;
            const rows: string[] = [];
            while ((trMatch = trRegex.exec(content)) !== null) {
                const rowContent = trMatch[1];
                let cellMatch;
                const cells: string[] = [];
                while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
                    let cellText = cellMatch[2].replace(/<[^>]+>/g, '').trim();
                    cellText = decodeHtmlEntities(cellText).replace(/\|/g, '\\|').replace(/\n/g, ' ');
                    cells.push(cellText);
                }
                if (cells.length > 0) {
                    rows.push(`| ${cells.join(' | ')} |`);
                }
            }
            if (rows.length > 0) {
                const headerRow = rows[0];
                const colCount = headerRow.split('|').length - 2;
                const separatorRow = `| ${Array(colCount > 0 ? colCount : 1).fill('---').join(' | ')} |`;
                rows.splice(1, 0, separatorRow);
                blocks.push({ type: 'Table', text: rows.join('\n') });
            }
            continue;
        }

        const hrRegex = /<hr\s*\/?>/i;
        if (hrRegex.test(content)) {
            const parts = content.split(hrRegex);
            for (let i = 0; i < parts.length; i++) {
                const partText = cleanContent(parts[i]);
                if (partText) blocks.push(createBlock(tag, partText));
                if (i < parts.length - 1) blocks.push({ type: 'PageBreak' });
            }
            continue;
        }

        // Detect embedded images before stripping HTML
        const imgTagMatch = content.match(/<img\s[^>]*src="([^"]+)"[^>]*\/?>/i);
        if (imgTagMatch?.[1]) {
            const altMatch = content.match(/alt="([^"]*)"/i);
            const altText = altMatch?.[1] ? decodeHtmlEntities(altMatch[1]).trim() : '';

            if (altText && isMathEquation(altText)) {
                // Extract optional equation number like (1) or (1.2) at the end
                const numMatch = altText.match(/\s*\((\d+(?:\.\d+)?)\)\s*$/);
                let equationText = altText;
                let number: string | undefined = undefined;
                if (numMatch) {
                    number = numMatch[1];
                    equationText = altText.slice(0, numMatch.index).trim();
                }
                blocks.push({
                    type: 'Equation',
                    text: equationText,
                    metadata: number ? { number } : undefined,
                });
            } else {
                let captionText = cleanContent(content.replace(/<img\s[^>]*\/?>/gi, ''));
                if (!captionText && altText) {
                    captionText = altText;
                }
                blocks.push({ type: 'Figure', text: '', metadata: { src: imgTagMatch[1], title: captionText } });
            }
            continue;
        }

        const cleanedText = cleanContent(content);
        if (!cleanedText) continue;
        blocks.push(createBlock(tag, cleanedText));
    }

    return blocks;
}

// ── Structural normalization ──────────────────────────────────────────────────

function normalizeCoverPage(blocks: ParsedBlock[]): ParsedBlock[] {
    const firstPageBreakIdx = blocks.findIndex(b => b.type === 'PageBreak');
    if (firstPageBreakIdx === -1 || firstPageBreakIdx >= 20) return blocks;
    const cover = blocks.slice(0, firstPageBreakIdx).filter(b => b.text && b.text.trim());
    if (cover.length === 0 || cover.length > 10) return blocks;
    const stripMd = (s: string) => s.replace(/\*\*/g, '').replace(/\*/g, '').trim();
    const getT = (idx: number) => stripMd(cover[idx]?.text || '');
    const titleMetadata = {
        title: getT(0),
        author: getT(1),
        affiliation: getT(2),
        course: getT(3),
        instructor: getT(4),
        date: getT(5),
    };
    return [{ type: 'TitlePage', metadata: titleMetadata }, ...blocks.slice(firstPageBreakIdx)];
}

function mergeTableTitles(blocks: ParsedBlock[]): ParsedBlock[] {
    const result = [...blocks];
    for (let i = 0; i < result.length; i++) {
        if (result[i].type === 'Table' && i >= 1) {
            const p1 = result[i - 1];
            const p2 = i >= 2 ? result[i - 2] : null;
            let title = '', count = 0;
            if (p2 && /^\**_*(Tabla|Table)\**_*\s*\d+/i.test(p2.text?.trim() || '')) {
                title = p1.text || '';
                count = 2;
            } else if (/^\**_*(Tabla|Table)\**_*\s*\d+/i.test(p1.text?.trim() || '')) {
                title = (p1.text || '').replace(/^\**_*(Tabla|Table)\**_*\s*\d+\s*[.:\-]?\s*/i, '').trim();
                count = 1;
            }
            if (count > 0) {
                result[i] = { ...result[i], metadata: { ...result[i].metadata, title } };
                result.splice(i - count, count);
                i -= count;
            }
        }
    }
    return result;
}

// ── Reference metadata parsing ────────────────────────────────────────────────

function parseReferenceMetadata(text: string): Record<string, string> {
    const meta: Record<string, string> = {};
    const clean = text.replace(/\*\*/g, '').replace(/\*/g, '').trim();

    // Year
    const yearMatch = clean.match(/\((\d{4}[a-z]?(?:,\s*[A-Za-z]+\.?\s*\d+)?)\)/);
    if (yearMatch) meta.year = yearMatch[1].match(/\d{4}/)?.[0] ?? yearMatch[1];

    // DOI
    const doiMatch = clean.match(/https?:\/\/doi\.org\/(10\.[^\s,;]+)/i) ||
                     clean.match(/\bdoi[:\s]+(10\.[^\s,;]+)/i);
    if (doiMatch) meta.doi = doiMatch[1].replace(/[.,;)]$/, '');

    // URL (non-DOI)
    if (!meta.doi) {
        const urlMatch = clean.match(/(https?:\/\/|www\.)(?!doi\.org)[^\s,;]+/i);
        if (urlMatch) meta.url = urlMatch[0].replace(/[.,;)]$/, '');
    }

    // Author — everything before the year parenthesis
    if (yearMatch) {
        const yearPos = clean.indexOf(yearMatch[0]);
        const beforeYear = clean.slice(0, yearPos).replace(/\.$/, '').trim();
        if (beforeYear) meta.author = beforeYear;
    }

    // Title — text between closing year paren and next period+space or end
    if (yearMatch) {
        const yearEnd = clean.indexOf(yearMatch[0]) + yearMatch[0].length;
        const afterYear = clean.slice(yearEnd).replace(/^\.\s*/, '').trim();
        // Title ends at first '. ' (start of journal/publisher info) or italic marker
        const titleEndMatch = afterYear.match(/^(.+?)\.\s+(?=[A-ZÁÉÍÓÚÑ*])/);
        if (titleEndMatch) {
            meta.title = titleEndMatch[1].trim();
        } else if (afterYear) {
            meta.title = afterYear.split('\n')[0].trim();
        }
    }

    // Volume(Issue), pages — pattern like 12(3), 45-67
    const volIssueMatch = clean.match(/\b(\d+)\((\d+)\),?\s*([\d\u2013\-]+)/);
    if (volIssueMatch) {
        meta.volume = volIssueMatch[1];
        meta.issue = volIssueMatch[2];
        meta.pages = volIssueMatch[3];
    } else {
        // Pages without volume/issue
        const pagesMatch = clean.match(/,\s*(pp?\.\s*)?([\d\u2013\-]+)\./);
        if (pagesMatch) meta.pages = pagesMatch[2];
    }

    // Type heuristics
    if (meta.doi || volIssueMatch) {
        meta.type = 'journal';
    } else if (meta.url) {
        meta.type = 'website';
    } else {
        meta.type = 'book';
    }

    return meta;
}

// ── Section classification ────────────────────────────────────────────────────

const HEADING_TYPES = new Set(['Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5']);

function classifySections(blocks: ParsedBlock[]): ParsedBlock[] {
    const result = [...blocks];
    let inReferences = false;
    let inAbstract = false;

    for (let i = 0; i < result.length; i++) {
        const block = result[i];
        if (!block) continue;

        const rawText = (block.text || '').replace(/\*\*/g, '').replace(/\*/g, '').trim();

        if (HEADING_TYPES.has(block.type)) {
            const isRef = /^(referencias?|references?|bibliograf[ií]a|bibliography)$/i.test(rawText);
            const isAbs = /^(resumen|abstract|keywords?|palabras\s+clave)$/i.test(rawText);
            inReferences = isRef;
            inAbstract = isAbs && !isRef;
            continue;
        }

        if (!block.text?.trim()) continue;

        if (inReferences && (block.type === 'Paragraph' || block.type === 'ListItem')) {
            // Only classify as Reference if it looks like a reference (has year-like pattern or DOI/URL)
            const looksLikeRef = /\(\d{4}[a-z]?\)/.test(rawText) ||
                                 /(https?:\/\/|www\.)/.test(rawText) ||
                                 /\bdoi[:\s]/i.test(rawText) ||
                                 (rawText.length > 30 && /(https?:\/\/|www\.)/.test(rawText)) ||
                                 rawText.length > 50;
            if (looksLikeRef) {
                result[i] = {
                    type: 'Reference',
                    text: block.text,
                    metadata: parseReferenceMetadata(block.text),
                };
                continue;
            }
        }

        if (inAbstract && block.type === 'Paragraph') {
            result[i] = { type: 'Abstract', text: block.text };
            inAbstract = false; // Only first paragraph is the abstract body
        }
    }

    return result;
}

// ── Comment marker cleanup ────────────────────────────────────────────────────

function cleanCommentMarkers(blocks: ParsedBlock[]): ParsedBlock[] {
    return blocks.map(b => {
        const newB = { ...b };
        if (newB.text) {
            newB.text = newB.text.replace(/\[\[C(START|END)_.*?\]\]/g, '').trim();
        }
        if (newB.metadata) {
            const newMeta = { ...newB.metadata };
            for (const key in newMeta) {
                if (typeof newMeta[key] === 'string') {
                    newMeta[key] = newMeta[key]
                        .replace(/\[\[C(START|END)_.*?\]\]/g, '')
                        .replace(/\*\*/g, '')
                        .replace(/\*/g, '')
                        .trim();
                }
            }
            newB.metadata = newMeta;
        }
        return newB;
    });
}

// ── Full post-processing pipeline ─────────────────────────────────────────────

function postProcessBlocks(blocks: ParsedBlock[]): ParsedBlock[] {
    let result = blocks;
    result = normalizeCoverPage(result);
    result = mergeTableTitles(result);
    result = classifySections(result);
    // Strip all PageBreak blocks: normalizeCoverPage already used them to detect the cover page,
    // and Word's embedded auto-page-breaks (lastRenderedPageBreak) create half-full pages in the
    // canvas. The canvas re-paginates the content via its own height-based algorithm.
    result = result.filter(b => b.type !== 'PageBreak');
    result = result.map(block => ({
        ...block,
        text: typeof block.text === 'string' ? repairMojibake(block.text) : block.text,
        metadata: normalizeMetadataStrings(block.metadata),
    }));
    return result;
}

// ── Main handler ──────────────────────────────────────────────────────────────

export async function POST(req: Request) {
    try {
        const MAX_DOCX_BYTES = 25 * 1024 * 1024;
        const MAX_ZIP_ENTRIES = 2_000;
        const MAX_UNCOMPRESSED_BYTES = 75 * 1024 * 1024;
        const declaredLength = Number(req.headers.get('content-length') ?? 0);
        if (declaredLength > MAX_DOCX_BYTES + 1024 * 1024) {
            return NextResponse.json({ error: 'Document too large' }, { status: 413 });
        }
        const url = new URL(req.url);
        const mode = url.searchParams.get('mode'); // 'detect' | 'embedded' | 'plain' | null

        const formData = await req.formData();
        const file = formData.get('file') as File;
        if (!file) {
            return NextResponse.json({ error: 'No file provided' }, { status: 400 });
        }
        if (file.size > MAX_DOCX_BYTES) {
            return NextResponse.json({ error: 'Document too large' }, { status: 413 });
        }
        if (!file.name.toLowerCase().endsWith('.docx')
            && file.type !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
            return NextResponse.json({ error: 'Only DOCX files are supported' }, { status: 415 });
        }
        const bytes = await file.arrayBuffer();
        const buffer = Buffer.from(bytes);

        const zip = await JSZip.loadAsync(buffer);
        const zipEntries = Object.values((zip as any).files ?? {});
        if (zipEntries.length > MAX_ZIP_ENTRIES) {
            return NextResponse.json({ error: 'DOCX has too many ZIP entries' }, { status: 413 });
        }
        const uncompressedBytes = zipEntries.reduce((total: number, entry: any) => (
            total + Number(entry?._data?.uncompressedSize ?? 0)
        ), 0);
        if (uncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
            return NextResponse.json({ error: 'DOCX expands beyond the allowed size' }, { status: 413 });
        }


        // mode=detect: just check if embedded APA blocks exist, return early without full parse.
        if (mode === 'detect') {
            return NextResponse.json({ hasEmbeddedBlocks: await hasEmbeddedEditorState(zip) });
        }

        // Fast-path: docx exported by this app contains original canvas blocks in customXml/item2.xml.
        // Restore them directly for a lossless round-trip, skipping heuristic Mammoth parsing.
        // Skipped when mode=plain (user explicitly chose plain text).
        if (mode !== 'plain') {
            const embeddedState = await readEmbeddedEditorState(zip);
            if (embeddedState) {
                const rawText = (await mammoth.extractRawText({ buffer })).value;
                return NextResponse.json({
                    text: rawText,
                    blocks: embeddedState.blocks,
                    comments: embeddedState.comments,
                });
            }
        }

        const documentXml = zip.file('word/document.xml')
            ? await zip.file('word/document.xml')!.async('string')
            : null;
        const commentsXml = zip.file('word/comments.xml')
            ? await zip.file('word/comments.xml')!.async('string')
            : null;

        const finalComments: ParsedComment[] = [];
        let blocks: ParsedBlock[] = [];

        if (documentXml) {
            // ── Step 1: Extract comments (if any) ────────────────────────────
            const commentMap = new Map<string, { id: string; text: string; author: string; date: string }>();

            if (commentsXml) {
                const commentRegex = /<w:comment[^>]+w:id\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/w:comment>/gi;
                let cMatch;
                while ((cMatch = commentRegex.exec(commentsXml)) !== null) {
                    const id = cMatch[1];
                    const commentContent = cMatch[2];
                    const tParts: string[] = [];
                    const tRegex = /<w:t[^>]*>([^<]*)<\/w:t>/gi;
                    let tMatch;
                    while ((tMatch = tRegex.exec(commentContent)) !== null) tParts.push(tMatch[1]);
                    const authorMatch = cMatch[0].match(/w:author\s*=\s*["']([^"']+)["']/);
                    const dateMatch = cMatch[0].match(/w:date\s*=\s*["']([^"']+)["']/);
                    commentMap.set(id, {
                        id,
                        text: tParts.join(' '),
                        author: authorMatch?.[1] ?? '',
                        date: dateMatch?.[1] ?? '',
                    });
                }
            }

            // ── Step 2: Inject comment markers into XML (only when needed) ───
            let workingDocXml = documentXml;

            if (commentMap.size > 0) {
                const pRegex = /(<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>)/gi;
                let pMatch;
                const segments: { type: string; content: string }[] = [];
                let lastIndex = 0;
                while ((pMatch = pRegex.exec(documentXml)) !== null) {
                    segments.push({ type: 'outer', content: documentXml.slice(lastIndex, pMatch.index) });
                    segments.push({ type: 'paragraph', content: pMatch[1] });
                    lastIndex = pRegex.lastIndex;
                }
                segments.push({ type: 'outer', content: documentXml.slice(lastIndex) });

                for (const [id] of commentMap.entries()) {
                    const startTag = `w:id="${id}"`;
                    const sMarker = `[[CSTART_${id}]]`;
                    const eMarker = `[[CEND_${id}]]`;
                    const startSearch = `w:commentRangeStart ${startTag}`;
                    const endSearch = `w:commentRangeEnd ${startTag}`;

                    for (const seg of segments) {
                        if (seg.type === 'paragraph') {
                            if (seg.content.includes(startSearch)) {
                                seg.content = seg.content.replace(
                                    new RegExp(`(<w:commentRangeStart[^>]+w:id\\s*=\\s*["']${id}["'][^>]*>)`, 'g'),
                                    `$1<w:r><w:t>${sMarker}</w:t></w:r>`
                                );
                            }
                            if (seg.content.includes(endSearch)) {
                                seg.content = seg.content.replace(
                                    new RegExp(`(<w:commentRangeEnd[^>]+w:id\\s*=\\s*["']${id}["'][^>]*>)`, 'g'),
                                    `<w:r><w:t>${eMarker}</w:t></w:r>$1`
                                );
                            }
                        } else {
                            if (seg.content.includes(startSearch)) {
                                seg.content = seg.content.replace(
                                    new RegExp(`(<w:commentRangeStart[^>]+w:id\\s*=\\s*["']${id}["'][^>]*>)`, 'g'),
                                    `<w:p><w:r><w:t>${sMarker}</w:t></w:r></w:p>$1`
                                );
                            }
                            if (seg.content.includes(endSearch)) {
                                seg.content = seg.content.replace(
                                    new RegExp(`(<w:commentRangeEnd[^>]+w:id\\s*=\\s*["']${id}["'][^>]*>)`, 'g'),
                                    `$1<w:p><w:r><w:t>${eMarker}</w:t></w:r></w:p>`
                                );
                            }
                        }
                    }
                }
                workingDocXml = segments.map(s => s.content).join('');
            }

            // ── Step 3: Convert to blocks via Mammoth ─────────────────────────
            const workingZip = await JSZip.loadAsync(buffer);
            if (workingDocXml !== documentXml) {
                workingZip.file('word/document.xml', workingDocXml);
            }
            const workingBuffer = workingDocXml !== documentXml
                ? await workingZip.generateAsync({ type: 'nodebuffer' })
                : buffer;

            const htmlResult = await mammoth.convertToHtml(
                { buffer: workingBuffer },
                {
                    styleMap: ["br[type='page'] => hr:fresh"],
                    convertImage: mammoth.images.imgElement((image: { contentType: string; altText?: string; read(format: 'base64'): Promise<string> }) =>
                        image.read('base64').then((data: string) => ({
                            src: `data:${image.contentType};base64,${data}`,
                            alt: image.altText || '',
                        }))
                    ),
                }
            );
            if (htmlResult.value) {
                blocks = parseMammothHtmlToBlocks(htmlResult.value);
            }

            // ── Step 4: Structural post-processing ────────────────────────────
            blocks = postProcessBlocks(blocks);

            // ── Step 5: Map comment markers to block indices ──────────────────
            if (commentMap.size > 0) {
                for (const [id, commentData] of commentMap.entries()) {
                    const sMarker = `[[CSTART_${id}]]`;
                    const eMarker = `[[CEND_${id}]]`;

                    let sIdx = -1;
                    let eIdx = -1;

                    for (let i = 0; i < blocks.length; i++) {
                        const searchStr = (blocks[i].text || '') + JSON.stringify(blocks[i].metadata || '');
                        if (searchStr.includes(sMarker) && sIdx === -1) sIdx = i;
                        if (searchStr.includes(eMarker)) {
                            eIdx = i;
                            if (sIdx === -1) sIdx = i;
                            break;
                        }
                    }

                    if (sIdx !== -1) {
                        const end = eIdx !== -1 ? eIdx : sIdx;
                        const blockIndices = Array.from({ length: end - sIdx + 1 }, (_, k) => sIdx + k);
                        const selectionRaw = blockIndices.map(idx => {
                            let t = blocks[idx].text || '';
                            if (blocks[idx].metadata?.title) t += ' ' + blocks[idx].metadata.title;
                            return t;
                        }).join(' ');
                        const cleanSelection = selectionRaw
                            .replace(/\[\[C(START|END)_.*?\]\]/g, '')
                            .replace(/\*\*/g, '')
                            .replace(/\*/g, '')
                            .trim();
                        finalComments.push({
                            ...commentData,
                            blockIndices,
                            selection: cleanSelection || 'Texto seleccionado',
                            status: 'pending',
                        });
                    }
                }

                // ── Step 6: Clean comment markers from all blocks ─────────────
                blocks = cleanCommentMarkers(blocks);
            }
        }
        const rawText = repairMojibake((await mammoth.extractRawText({ buffer })).value)
            .replace(/\r\n/g, '\n')
            .trim();
        return NextResponse.json({ text: rawText, blocks, comments: finalComments });

    } catch (error: unknown) {
        console.error('Error parsing document:', error);
        return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
    }
}
