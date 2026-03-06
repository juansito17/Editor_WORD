import { NextResponse } from 'next/server';
import { generateApaDocxBuffer } from '@/lib/docxGenerator';

export async function POST(req: Request) {
    try {
        const { text, references = [] } = await req.json();

        if (!text) {
            return NextResponse.json({ error: 'Text is required' }, { status: 400 });
        }

        const buffer = await generateApaDocxBuffer(text, references);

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
