import { NextResponse } from 'next/server';
import * as mammoth from 'mammoth';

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
        const result = await mammoth.extractRawText({ buffer });

        // Mammoth's raw text might have strange carriage returns, we normalize it
        const normalizedText = result.value.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();

        return NextResponse.json({ text: normalizedText });
    } catch (error: any) {
        console.error('Error parsing document:', error);
        return NextResponse.json({ error: 'Failed to parse DOCX' }, { status: 500 });
    }
}
