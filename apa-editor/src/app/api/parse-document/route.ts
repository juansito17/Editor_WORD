import { NextResponse } from 'next/server';
import mammoth from 'mammoth';
import JSZip from 'jszip';
import { isEmbeddedStateStale, readEmbeddedEditorState } from '@/lib/docxEmbeddedState';
import { parseMammothHtmlToBlocks, repairMojibake, type ParsedBlock } from '@/lib/docxHtmlImport';
import { applyPageSetupToBlocks, applySectionOrientationsToBlocks, readDocxPageSetup, readDocxSectionOrientations } from '@/lib/docxPageSetupImport';
import { applyEquationsToBlocks, extractEquations, replaceEquationPlaceholders } from '@/lib/docxEquations';
import { apiRoute } from '@/lib/auth/apiRoute';

export { repairMojibake };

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

/**
 * The importer may repair a damaged byte sequence, but must not reinterpret
 * visible strings.  In particular, a note prefix belongs to the source
 * document/model JSON and cannot be identified safely from a language list.
 */
export function normalizeMetadataStrings(metadata?: Record<string, unknown>): Record<string, unknown> | undefined {
    if (!metadata) return metadata;

    return Object.fromEntries(
        Object.entries(metadata).map(([key, value]) => {
            if (typeof value !== 'string') return [key, value];
            return [key, repairMojibake(value)];
        })
    );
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
    // Parsing is intentionally loss-preserving. The document's explicit structure
    // (including page breaks) is retained; semantic interpretation belongs to the
    // model/tools after import, where the user can accept or revise it.
    return blocks.map(block => ({
        ...block,
        text: typeof block.text === 'string' ? repairMojibake(block.text) : block.text,
        metadata: normalizeMetadataStrings(block.metadata),
    }));
}

// ── Main handler ──────────────────────────────────────────────────────────────

async function handlePOST(req: Request) {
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
            const detected = await readEmbeddedEditorState(zip);
            return NextResponse.json({
                hasEmbeddedBlocks: detected !== null,
                // true = the text was edited after this app exported the file (the embedded blocks are out of date)
                ...(detected ? { embeddedStale: await isEmbeddedStateStale(zip, detected) ?? false } : {}),
            });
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
                    embeddedStale: await isEmbeddedStateStale(zip, embeddedState) ?? false,
                    // Present only for exports that carry their format (the SRS).
                    ...(embeddedState.documentFormat ? { documentFormat: embeddedState.documentFormat } : {}),
                });
            }
        }

        const originalDocumentXml = zip.file('word/document.xml')
            ? await zip.file('word/document.xml')!.async('string')
            : null;
        // Mammoth drops equations: they travel as placeholders and come back as Equation blocks.
        const { xml: documentXml, equations } = originalDocumentXml
            ? extractEquations(originalDocumentXml)
            : { xml: null, equations: [] };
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
            if (workingDocXml !== originalDocumentXml) {
                workingZip.file('word/document.xml', workingDocXml);
            }
            const workingBuffer = workingDocXml !== originalDocumentXml
                ? await workingZip.generateAsync({ type: 'nodebuffer' })
                : buffer;

            const htmlResult = await mammoth.convertToHtml(
                { buffer: workingBuffer },
                {
                    styleMap: ["br[type='page'] => hr:fresh", 'u => u'],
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

            // ── Step 7: Equations (one block in, one block out: comment indices stay valid) ──
            blocks = applyEquationsToBlocks(blocks, equations);
            for (const comment of finalComments) {
                comment.selection = replaceEquationPlaceholders(comment.selection, equations, eq => eq.text);
            }

            // ── Step 8: Page setup and footer of the file (paper size, orientation, margins) ──
            blocks = applyPageSetupToBlocks(blocks, await readDocxPageSetup(zip));
            // Stretches in another orientation (a landscape table in a portrait document).
            blocks = applySectionOrientationsToBlocks(blocks, await readDocxSectionOrientations(zip));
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

export const POST = apiRoute(handlePOST);
