import { NextResponse } from 'next/server';
import { generateApaDocxBuffer } from '@/lib/docxGenerator';

export async function POST(req: Request) {
    try {
        const { blocks = [] } = await req.json();

        if (!blocks || blocks.length === 0) {
            return NextResponse.json({ error: 'Blocks array is required' }, { status: 400 });
        }

        const buffer = await generateApaDocxBuffer(blocks);

        return new Response(buffer as any, {
            headers: {
                'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                'Content-Disposition': 'attachment; filename="Documento_APA7.docx"',
            },
            status: 200,
        });
    } catch (error: any) {
        console.error('Error generating document:', error);
        return NextResponse.json({ error: 'Error generating DOCX' }, { status: 500 });
    }
}
