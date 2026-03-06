import { NextResponse } from 'next/server';
import { GeminiCliClient } from '@/lib/gemini-cli';

export async function POST(req: Request) {
    try {
        const { text } = await req.json();

        if (!text) {
            return NextResponse.json({ error: 'Text is required' }, { status: 400 });
        }

        const client = new GeminiCliClient({
            apiModelId: "gemini-3-flash-preview",
            temperature: 0.2,
        });

        const prompt = `Actúa como un editor experto en estilo APA 7ª Edición. Tu tarea es formatear, corregir y pulir el siguiente texto siguiendo estrictamente las normas APA 7.
- Asegúrate de usar gramática correcta y un tono académico formal.
- Asegúrate de que las citas en el texto sigan las reglas APA 7.
- Si hay una lista de referencias al final, dales formato APA 7.
- Devuelve ÚNICAMENTE el texto corregido y formateado. No incluyas frases introductorias, explicaciones, ni bloques de código Markdown (como \`\`\`).
- El texto debe estar listo para ser insertado en un documento Word.

TEXTO A PROCESAR:
${text}`;

        const result = await client.generateContent(
            "Eres un editor experto en normas APA 7ª edición.",
            [{ role: "user", content: prompt }]
        );

        return NextResponse.json({ text: result.text.trim() });
    } catch (error: any) {
        console.error('Error formatting APA:', error);
        return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
    }
}
