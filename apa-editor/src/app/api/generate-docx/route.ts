import { NextResponse } from 'next/server';
import { generateDocxBuffer } from '@/lib/docxGenerator';
import { getCitationStyleProfile, normalizeCitationStyle } from '@/lib/citationStyle';

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export async function POST(req: Request) {
    try {
        const { blocks = [], comments, citationStyle: rawCitationStyle } = await req.json();
        const citationStyle = normalizeCitationStyle(rawCitationStyle);
        const citationStyleProfile = getCitationStyleProfile(citationStyle);

        if (!blocks || blocks.length === 0) {
            return NextResponse.json({ error: 'Blocks array is required' }, { status: 400 });
        }

        const buffer = Array.isArray(comments)
            ? await generateDocxBuffer(blocks, comments, { citationStyle })
            : await generateDocxBuffer(blocks, undefined, { citationStyle });

        return new Response(new Uint8Array(buffer), {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'Content-Disposition': `attachment; filename="Documento_${citationStyleProfile.fileSuffix}.docx"`,
            },
            status: 200,
        });
    } catch (error: unknown) {
        console.error('Error generating document:', error);
        return NextResponse.json({ error: `Error generating DOCX: ${getErrorMessage(error)}` }, { status: 500 });
    }
}
