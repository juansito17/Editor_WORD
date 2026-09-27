import { NextResponse } from 'next/server';
import { generateDocxBuffer } from '@/lib/docxGenerator';
import { getCitationStyleProfile, normalizeApaPaperType, normalizeCitationStyle } from '@/lib/citationStyle';
import { validateFormatting } from '@/lib/formatValidation';
import { readJsonBodyWithLimit, RequestBodyTooLargeError } from '@/lib/requestLimits';

const MAX_DOCX_REQUEST_BYTES = 15 * 1024 * 1024;
const MAX_BLOCKS = 5_000;
const MAX_TEXT_CHARS = 5_000_000;
const MAX_COMMENTS = 2_000;

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export async function POST(req: Request) {
    try {
        const { blocks = [], comments, citationStyle: rawCitationStyle, apaPaperType: rawApaPaperType } = await readJsonBodyWithLimit<any>(req, MAX_DOCX_REQUEST_BYTES);
        const citationStyle = normalizeCitationStyle(rawCitationStyle);
        const apaPaperType = normalizeApaPaperType(rawApaPaperType);
        const citationStyleProfile = getCitationStyleProfile(citationStyle);

        if (!Array.isArray(blocks) || blocks.length === 0) {
            return NextResponse.json({ error: 'Blocks array is required' }, { status: 400 });
        }
        if (blocks.length > MAX_BLOCKS
            || blocks.reduce((total: number, block: any) => total + String(block?.text ?? '').length, 0) > MAX_TEXT_CHARS
            || (Array.isArray(comments) && comments.length > MAX_COMMENTS)) {
            return NextResponse.json({ error: 'Document exceeds generation limits' }, { status: 413 });
        }

        const validation = validateFormatting(blocks, { citationStyle, apaPaperType });
        if (validation.status === 'invalid') {
            return NextResponse.json({
                error: 'Document has invalid structured formatting data',
                citationStyle,
                issues: validation.issues,
            }, { status: 422 });
        }
        const buffer = Array.isArray(comments)
            ? await generateDocxBuffer(blocks, comments, { citationStyle, apaPaperType })
            : await generateDocxBuffer(blocks, undefined, { citationStyle, apaPaperType });

        return new Response(new Uint8Array(buffer), {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'Content-Disposition': `attachment; filename="Documento_${citationStyleProfile.fileSuffix}.docx"`,
                'X-Format-Status': validation.status,
                'X-Format-Issue-Count': String(validation.issues.length),
            },
            status: 200,
        });
    } catch (error: unknown) {
        if (error instanceof RequestBodyTooLargeError) {
            return NextResponse.json({ error: 'Document request too large' }, { status: 413 });
        }
        console.error('Error generating document:', error);
        return NextResponse.json({ error: `Error generating DOCX: ${getErrorMessage(error)}` }, { status: 500 });
    }
}
