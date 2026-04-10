import { NextResponse } from 'next/server';
import { generateApaDocxBuffer } from '@/lib/docxGenerator';

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export async function POST(req: Request) {
    try {
        const { blocks = [], comments } = await req.json();

        if (!blocks || blocks.length === 0) {
            return NextResponse.json({ error: 'Blocks array is required' }, { status: 400 });
        }

        const buffer = await generateApaDocxBuffer(blocks, Array.isArray(comments) ? comments : undefined);

        return new Response(new Uint8Array(buffer), {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'Content-Disposition': 'attachment; filename="Documento_APA7.docx"',
            },
            status: 200,
        });
    } catch (error: unknown) {
        console.error('Error generating document:', error);
        return NextResponse.json({ error: getErrorMessage(error) || 'Error generating DOCX' }, { status: 500 });
    }
}
