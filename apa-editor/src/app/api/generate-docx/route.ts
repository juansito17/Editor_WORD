import { NextResponse } from 'next/server';
import { generateDocxBuffer } from '@/lib/docxGenerator';
import { normalizeApaPaperType } from '@/lib/citationStyle';
import { getDocumentFormatProfile, resolveFormatSelection } from '@/lib/documentFormat';
import { validateFormatting } from '@/lib/formatValidation';
import { readJsonBodyWithLimit, RequestBodyTooLargeError } from '@/lib/requestLimits';
import { apiRoute } from '@/lib/auth/apiRoute';
import { currentOwnerId } from '@/lib/auth/owner';
import { recordFirstExport } from '@/lib/marketing/conversions';

const MAX_DOCX_REQUEST_BYTES = 15 * 1024 * 1024;
const MAX_BLOCKS = 5_000;
const MAX_TEXT_CHARS = 5_000_000;
const MAX_COMMENTS = 2_000;

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function handlePOST(req: Request) {
    try {
        const {
            blocks = [],
            comments,
            citationStyle: rawCitationStyle,
            documentFormat: rawDocumentFormat,
            apaPaperType: rawApaPaperType,
        } = await readJsonBodyWithLimit<any>(req, MAX_DOCX_REQUEST_BYTES);
        const { documentFormat, citationStyle } = resolveFormatSelection({
            documentFormat: rawDocumentFormat,
            citationStyle: rawCitationStyle,
        });
        const apaPaperType = normalizeApaPaperType(rawApaPaperType);
        const formatProfile = getDocumentFormatProfile(documentFormat);

        if (!Array.isArray(blocks) || blocks.length === 0) {
            return NextResponse.json({ error: 'Blocks array is required' }, { status: 400 });
        }
        if (blocks.length > MAX_BLOCKS
            || blocks.reduce((total: number, block: any) => total + String(block?.text ?? '').length, 0) > MAX_TEXT_CHARS
            || (Array.isArray(comments) && comments.length > MAX_COMMENTS)) {
            return NextResponse.json({ error: 'Document exceeds generation limits' }, { status: 413 });
        }

        const validation = validateFormatting(blocks, { citationStyle, documentFormat, apaPaperType });
        if (validation.status === 'invalid') {
            return NextResponse.json({
                error: 'Document has invalid structured formatting data',
                citationStyle,
                documentFormat,
                issues: validation.issues,
            }, { status: 422 });
        }
        const options = { citationStyle, documentFormat, apaPaperType };
        const buffer = Array.isArray(comments)
            ? await generateDocxBuffer(blocks, comments, options)
            : await generateDocxBuffer(blocks, undefined, options);
        // Commercial edition: the funnel's activation step (a no-op in the personal edition).
        await recordFirstExport(req, currentOwnerId());

        return new Response(new Uint8Array(buffer), {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'Content-Disposition': `attachment; filename="Documento_${formatProfile.fileSuffix}.docx"`,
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

export const POST = apiRoute(handlePOST);
