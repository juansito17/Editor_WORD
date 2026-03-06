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

        const prompt = `Actúa como un editor experto en estilo APA 7ª Edición y como un analizador estructural de documentos.
Tu tarea es tomar el texto proporcionado, corregir su gramática, asegurar un tono académico formal, aplicar reglas de citas APA 7 y estructurarlo lógicamente.

IMPORTANTE: DEBES DEVOLVER TU RESPUESTA ESTRICTAMENTE COMO UN OBJETO JSON y NADA MÁS.
La estructura debe definir el documento pieza por pieza (bloque a bloque) para que nuestro renderizador pueda maquetarlo con precisión matemática.

Estructura requerida:
{
  "blocks": [
    {
      "type": "TitlePage" | "Title" | "Heading1" | "Heading2" | "Heading3" | "Heading4" | "Heading5" | "Paragraph" | "BlockQuote" | "Reference",
      "text": "El texto corregido del bloque",
      "metadata": { // Solo para bloques tipo "Reference" O "TitlePage"
        // Si es Reference:
        "type": "Book" | "ArticleInAPeriodical" | "JournalArticle" | "Report" | "WebSite",
        "author": "Apellidos, A. B.",
        "title": "Título de la obra",
        "year": "2023",
        "publisher": "Nombre de la editorial",
        "city": "Ciudad",
        "url": "https://...",
        
        // Si el bloque de arriba es "TitlePage" (Portada), llenar estos metadatos extraídos del texto:
        "title": "Title of the paper",
        "author": "Author Name",
        "affiliation": "University / Department",
        "course": "Course Name",
        "instructor": "Instructor Name",
        "date": "Due Date"
      }
    }
  ]
}

Reglas APA 7 para tu análisis:
- Si detectas información típica de una "Portada" (Título, autor, universidad, materia, fecha) al principio del texto, debes devolver un ÚNICO bloque de tipo "TitlePage" en el que encapsules TODOS esos datos dentro de \`metadata\`.
- Considera como "BlockQuote" cualquier cita literal que tenga 40 palabras o más.
- Asegúrate de jerarquizar correctamente (Título general = Title, Secciones = Heading1, sub-secciones = Heading2...). 
- Si detectas un subtítulo de Nivel 4 ("Heading4") o Nivel 5 ("Heading5") extraelo como tal. Estos subtítulos llevan obligatoriamente un punto final (.) en the "text".
- Proporciona cada entrada en la lista de referencias como un bloque "Reference" y rellena sus metadatos.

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

        let parsedResponse = { blocks: [] };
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
