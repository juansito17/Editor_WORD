import { NextResponse } from 'next/server';
import * as mammoth from 'mammoth';

function decodeHtmlEntities(text: string): string {
    return text.replace(/&amp;/g, '&')
               .replace(/&lt;/g, '<')
               .replace(/&gt;/g, '>')
               .replace(/&quot;/g, '"')
               .replace(/&#39;/g, "'")
               .replace(/&nbsp;/g, ' ');
}

function parseMammothHtmlToBlocks(html: string): any[] {
    const blocks: any[] = [];
    
    // Split by root block elements. We include table and hr for page breaks.
    // Match <hr /> or block elements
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
            // Process basic HTML table to Markdown pipe table
            const trRegex = /<tr(?:[^>]*)>([\s\S]*?)<\/tr>/gi;
            let trMatch;
            const rows: string[] = [];
            while ((trMatch = trRegex.exec(content)) !== null) {
                const rowContent = trMatch[1];
                const cellRegex = /<(td|th)(?:[^>]*)>([\s\S]*?)<\/\1>/gi;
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
                // Add separator explicitly if not present
                const headerRow = rows[0];
                const colCount = headerRow.split('|').length - 2;
                const separatorRow = `| ${Array(colCount > 0 ? colCount : 1).fill('---').join(' | ')} |`;
                rows.splice(1, 0, separatorRow);
                blocks.push({ type: 'Table', text: rows.join('\n') });
            }
            continue;
        }

        // For all other tags, split if they contain <hr /> internally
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

        // Convert basic formatting tags to markdown-like syntax for the canvas
        content = content.replace(/<strong>(.*?)<\/strong>/gi, '**$1**')
                         .replace(/<em>(.*?)<\/em>/gi, '*$1*')
                         // remove links and other tags
                         .replace(/<[^>]+>/g, '') 
                         .trim();

        content = decodeHtmlEntities(content);

        // Ignore empty blocks
        if (!content) continue;

        blocks.push(createBlock(tag, content));
    }

    if (blocks.length === 0 && html.trim().length > 0) {
        const cleanText = decodeHtmlEntities(html.replace(/<[^>]+>/g, '').trim());
        if (cleanText) {
            blocks.push({ type: 'Paragraph', text: cleanText });
        }
    }

    return blocks;
}

function createBlock(tag: string, content: string): any {
    if (tag === 'h1') return { type: 'Heading1', text: content };
    if (tag === 'h2') return { type: 'Heading2', text: content };
    if (tag === 'h3') return { type: 'Heading3', text: content };
    if (tag === 'h4') return { type: 'Heading4', text: content };
    if (tag === 'h5' || tag === 'h6') return { type: 'Heading5', text: content };
    if (tag === 'li') return { type: 'ListItem', text: content };
    return { type: 'Paragraph', text: content };
}

export async function POST(req: Request) {
    try {
        const formData = await req.formData();
        const file = formData.get('file') as File;

        if (!file) {
            return NextResponse.json({ error: 'No file provided' }, { status: 400 });
        }

        // Convert the File out of FormData into a Node Buffer for mammoth
        const bytes = await file.arrayBuffer();
        const buffer = Buffer.from(bytes);

        // Extract raw text from the DOCX using Mammoth
        const rawResult = await mammoth.extractRawText({ buffer });
        
        // Mammoth's raw text might have strange carriage returns, we normalize it
        const normalizedText = rawResult.value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();

        // Extract HTML from the DOCX to parse basic blocks
        const htmlResult = await mammoth.convertToHtml({ buffer }, {
            styleMap: ["br[type='page'] => hr:fresh"]
        });
        let blocks: any[] = [];
        if (htmlResult.value) {
            blocks = parseMammothHtmlToBlocks(htmlResult.value);
        }

        if (blocks.length > 0) {
        // Find the first page break if it exists within the first 20 blocks
        const firstPageBreakIdx = blocks.findIndex(b => b.type === 'PageBreak');
        
        // If there's a page break early on (or the whole document is very short)
        if (firstPageBreakIdx !== -1 && firstPageBreakIdx < 20) {
            const coverBlocks = blocks.slice(0, firstPageBreakIdx).filter(b => b.text && b.text.trim().length > 0);
            
            // If the first page seems like a cover page (has content, but not too much)
            if (coverBlocks.length > 0 && coverBlocks.length <= 10) {
                const getT = (idx: number) => {
                    const txt = coverBlocks[idx] ? coverBlocks[idx].text : '';
                    return txt.replace(/\*\*/g, '').replace(/\*/g, '').trim();
                };
                const titlePageBlock = {
                    type: 'TitlePage',
                    metadata: {
                        title: getT(0),
                        author: getT(1),
                        institution: getT(2),
                        course: getT(3),
                        instructor: getT(4),
                        date: getT(5)
                    }
                };
                
                // Replace all blocks up to the first page break with the TitlePage block
                blocks.splice(0, firstPageBreakIdx, titlePageBlock);
            }
        }
    }

    return NextResponse.json({ text: normalizedText, blocks });
    } catch (error: any) {
        console.error('Error parsing document:', error);
        return NextResponse.json({ error: 'Failed to parse DOCX' }, { status: 500 });
    }
}
