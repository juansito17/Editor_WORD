import { NextResponse } from 'next/server';
import * as mammoth from 'mammoth';
import JSZip from 'jszip';

function decodeHtmlEntities(text: string): string {
    return text.replace(/&amp;/g, '&')
               .replace(/&lt;/g, '<')
               .replace(/&gt;/g, '>')
               .replace(/&quot;/g, '"')
               .replace(/&#39;/g, "'")
               .replace(/&nbsp;/g, ' ');
}

function createBlock(tag: string, content: string): any {
    if (tag === 'h1') return { type: 'Heading1', text: content };
    if (tag === 'h2') return { type: 'Heading2', text: content };
    if (tag === 'h3') return { type: 'Heading3', text: content };
    if (tag === 'h4') return { type: 'Heading4', text: content };
    if (tag === 'h5' || tag === 'h6') return { type: 'Heading5', text: content };
    return { type: 'Paragraph', text: content };
}

function parseMammothHtmlToBlocks(html: string): any[] {
    const blocks: any[] = [];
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
                let partText = parts[i]
                    .replace(/<strong>(.*?)<\/strong>/gi, '**$1**')
                    .replace(/<em>(.*?)<\/em>/gi, '*$1*')
                    .replace(/<[^>]+>/g, '')
                    .trim();
                
                partText = decodeHtmlEntities(partText);
                if (partText) {
                    blocks.push(createBlock(tag, partText));
                }
                if (i < parts.length - 1) {
                    blocks.push({ type: 'PageBreak' });
                }
            }
            continue;
        }

        content = content.replace(/<strong>(.*?)<\/strong>/gi, '**$1**')
                         .replace(/<em>(.*?)<\/em>/gi, '*$1*')
                         .replace(/<[^>]+>/g, '') 
                         .trim();

        content = decodeHtmlEntities(content);
        if (!content) continue;
        blocks.push(createBlock(tag, content));
    }

    return blocks;
}

export async function POST(req: Request) {
    try {
        const formData = await req.formData();
        const file = formData.get('file') as File;
        if (!file) {
            return NextResponse.json({ error: 'No file provided' }, { status: 400 });
        }
        const bytes = await file.arrayBuffer();
        const buffer = Buffer.from(bytes);

        const zip = await JSZip.loadAsync(buffer);
        let documentXml = zip.file('word/document.xml') ? await zip.file('word/document.xml')!.async('string') : null;
        let commentsXml = zip.file('word/comments.xml') ? await zip.file('word/comments.xml')!.async('string') : null;

        let finalComments: any[] = [];
        let blocks: any[] = [];

        if (documentXml && commentsXml) {
            // 1. Extraer comentarios base
            const commentMap = new Map();
            const commentRegex = /<w:comment[^>]+w:id\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/w:comment>/gi;
            let cMatch;
            while ((cMatch = commentRegex.exec(commentsXml)) !== null) {
                const id = cMatch[1];
                const commentContent = cMatch[2];
                const tParts: string[] = [];
                const tRegex = /<w:t[^>]*>([^<]*)<\/w:t>/gi;
                let tMatch;
                while ((tMatch = tRegex.exec(commentContent)) !== null) tParts.push(tMatch[1]);
                commentMap.set(id, { id, text: tParts.join(' ') });
            }

            // 2. Fragmentar documentXml en párrafos para inyección quirúrgica
            const pRegex = /(<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>)/gi;
            let pMatch;
            const segments = [];
            let lastIndex = 0;
            while ((pMatch = pRegex.exec(documentXml!)) !== null) {
                segments.push({ type: 'outer', content: documentXml!.slice(lastIndex, pMatch.index) });
                segments.push({ type: 'paragraph', content: pMatch[1] });
                lastIndex = pRegex.lastIndex;
            }
            segments.push({ type: 'outer', content: documentXml!.slice(lastIndex) });

            // 3. Inyectar marcadores dentro de los párrafos correctos
            for (const [id] of commentMap.entries()) {
                const startTag = `w:id="${id}"`;
                const sMarker = `[[CSTART_${id}]]`;
                const eMarker = `[[CEND_${id}]]`;

                const startSearch = `w:commentRangeStart ${startTag}`;
                const endSearch = `w:commentRangeEnd ${startTag}`;

                for (let seg of segments) {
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

            // Reconstruir Document XML
            documentXml = segments.map(s => s.content).join('');
            zip.file('word/document.xml', documentXml!);
            const modifiedBuffer = await zip.generateAsync({ type: 'nodebuffer' });

            // 4. Mammoth conversion a bloques iniciales
            const htmlResult = await mammoth.convertToHtml({ buffer: modifiedBuffer }, { styleMap: ["br[type='page'] => hr:fresh"] });
            if (htmlResult.value) {
                blocks = parseMammothHtmlToBlocks(htmlResult.value);
            }

            // 5. NORMALIZACIÓN ESTRUCTURAL (Afecta índices)
            // Portada
            const firstPageBreakIdx = blocks.findIndex(b => b.type === 'PageBreak');
            if (firstPageBreakIdx !== -1 && firstPageBreakIdx < 20) {
                const cover = blocks.slice(0, firstPageBreakIdx).filter(b => b.text && b.text.trim());
                if (cover.length > 0 && cover.length <= 10) {
                    const getT = (idx: number) => cover[idx]?.text || '';
                    const titleMetadata = { 
                        title: getT(0), 
                        author: getT(1), 
                        institution: getT(2), 
                        course: getT(3), 
                        instructor: getT(4), 
                        date: getT(5) 
                    };
                    blocks.splice(0, firstPageBreakIdx, { type: 'TitlePage', metadata: titleMetadata });
                }
            }

            // Unir títulos de tablas
            for (let i = 0; i < blocks.length; i++) {
                if (blocks[i].type === 'Table' && i >= 1) {
                    const p1 = blocks[i-1], p2 = i >= 2 ? blocks[i-2] : null;
                    let title = '', count = 0;
                    if (p2 && /^\**_*(Tabla|Table)\**_*\s*\d+/i.test(p2.text?.trim()||'')) { title = p1.text||''; count = 2; }
                    else if (/^\**_*(Tabla|Table)\**_*\s*\d+/i.test(p1.text?.trim()||'')) { title = (p1.text||'').replace(/^\**_*(Tabla|Table)\**_*\s*\d+\s*[.:\-]?\s*/i, '').trim(); count = 1; }
                    if (count > 0) {
                        blocks[i].metadata = { ...blocks[i].metadata, title: title };
                        blocks.splice(i - count, count);
                        i -= count;
                    }
                }
            }

            // 6. MAPEO DIFERIDO (Sobre bloques finalizados)
            for (const [id, commentData] of commentMap.entries()) {
                const sMarker = `[[CSTART_${id}]]`;
                const eMarker = `[[CEND_${id}]]`;
                
                let sIdx = -1;
                let eIdx = -1;

                for (let i = 0; i < blocks.length; i++) {
                    const b = blocks[i];
                    // Buscar en el texto principal o en metadatos (si el marcador cayó ahí por el merge)
                    const searchStr = (b.text || "") + JSON.stringify(b.metadata || "");
                    
                    if (searchStr.includes(sMarker)) {
                        if (sIdx === -1) sIdx = i;
                    }
                    if (searchStr.includes(eMarker)) {
                        eIdx = i;
                        if (sIdx === -1) sIdx = i;
                        break;
                    }
                }

                if (sIdx !== -1) {
                    const end = eIdx !== -1 ? eIdx : sIdx;
                    const blockIndices = Array.from({ length: end - sIdx + 1 }, (_, k) => sIdx + k);
                    
                    // Extraer texto de la selección (limpio)
                    const selectionRaw = blockIndices.map(idx => {
                        let t = blocks[idx].text || "";
                        if (blocks[idx].metadata?.title) t += " " + blocks[idx].metadata.title;
                        return t;
                    }).join(' ');

                    const cleanSelection = selectionRaw.replace(/\[\[C(START|END)_.*?\]\]/g, '').replace(/\*\*/g, '').replace(/\*/g, '').trim();

                    finalComments.push({
                        ...commentData,
                        blockIndices,
                        selection: cleanSelection || "Texto seleccionado",
                        status: 'pending'
                    });
                }
            }

            // 7. LIMPIEZA FINAL DE MARCADORES (En todos los bloques)
            blocks = blocks.map(b => {
                const newB = { ...b };
                if (newB.text) {
                    newB.text = newB.text.replace(/\[\[C(START|END)_.*?\]\]/g, '').trim();
                }
                if (newB.metadata) {
                    const newMeta = { ...newB.metadata };
                    for (let key in newMeta) {
                        if (typeof newMeta[key] === 'string') {
                            newMeta[key] = newMeta[key].replace(/\[\[C(START|END)_.*?\]\]/g, '').trim();
                            // Limpiar también formatos de negrita si quedaron en la metadata
                            newMeta[key] = newMeta[key].replace(/\*\*/g, '').replace(/\*/g, '').trim();
                        }
                    }
                    newB.metadata = newMeta;
                }
                return newB;
            });
        }

        const rawText = (await mammoth.extractRawText({ buffer })).value;
        return NextResponse.json({ text: rawText, blocks, comments: finalComments });

    } catch (error: any) {
        console.error('Error parsing document:', error);
        return NextResponse.json({ error: 'Failed to parse DOCX' }, { status: 500 });
    }
}
