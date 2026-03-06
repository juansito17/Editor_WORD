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

IMPORTANTE: DEBES DEVOLVER TU RESPUESTA EXTRICTAMENTE EN FORMATO JSON, con la siguiente estructura y NADA MÁS que el JSON (sin \`\`\`json):
{
  "formattedText": "El texto completo ya formateado con normas APA (sin incluir la sección de referencias al final si hay, la sección de referencias va en el array)",
  "references": [
    {
      "type": "Book", // Puede ser Book, ArticleInAPeriodical, JournalArticle, Report, WebSite
      "author": "Apellidos, A. B.",
      "title": "Título de la obra",
      "year": "2023",
      "publisher": "Nombre de la editorial",
      "city": "Ciudad",
      "url": "https://..."
    }
  ]
}

TEXTO A PROCESAR:
${text}`;

        const result = await client.generateContent(
            "Eres un editor experto en normas APA 7ª edición. Responde estrictamente y solamente con un objeto JSON.",
            [{ role: "user", content: prompt }]
        );

        // It is possible the AI surrounds the json with code blocks. Let's sanitize it.
        let jsonString = result.text.trim();
        if (jsonString.startsWith('\`\`\`json')) {
            jsonString = jsonString.slice(7, -3).trim();
        } else if (jsonString.startsWith('\`\`\`')) {
            jsonString = jsonString.slice(3, -3).trim();
        }

        let parsedResponse = { formattedText: text, references: [] };
        try {
            parsedResponse = JSON.parse(jsonString);
        } catch (e) {
            console.error("Failed to parse JSON form LLM", jsonString);
            return NextResponse.json({ error: 'LLM did not return valid JSON' }, { status: 500 });
        }

        return NextResponse.json(parsedResponse);
    } catch (error: any) {
        console.error('Error formatting APA:', error);
        return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
    }
}
