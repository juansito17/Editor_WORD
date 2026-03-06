import { NextResponse } from 'next/server';
import { GeminiCliClient } from '@/lib/gemini-cli';

export async function POST(req: Request) {
    try {
        const { blocks, message } = await req.json();

        if (!blocks || !message) {
            return NextResponse.json({ error: 'Blocks and message are required' }, { status: 400 });
        }

        const client = new GeminiCliClient({
            apiModelId: "gemini-3-flash-preview",
            temperature: 0.3,
        });

        const prompt = `Actúa como un editor experto de documentos APA 7. 
Recibes la estructura actual del documento en formato JSON y una instrucción del usuario para modificarlo.

INSTRUCCIÓN DEL USUARIO:
"${message}"

ESTRUCTURA ACTUAL DEL DOCUMENTO (JSON):
${JSON.stringify({ blocks }, null, 2)}

TAREAS:
1. Modifica los bloques según la instrucción del usuario (añadir, quitar, editar texto, cambiar tipos de bloque).
2. Asegúrate de mantener estrictamente las normas APA 7 en el texto modificado.
3. Si la instrucción del usuario es una pregunta o comentario que no requiere cambios en el documento, puedes responder solo con el JSON original, pero lo ideal es que siempre intentes ayudar editando el documento si es pertinente.
4. IMPORTANTE: Devuelve la respuesta ESTRICTAMENTE como un objeto JSON con la clave "blocks" y opcionalmente una clave "explanation" para explicar qué hiciste.

FORMATO DE RESPUESTA REQUERIDO:
{
  "blocks": [...],
  "explanation": "Breve explicación de los cambios realizados"
}

No incluyas texto fuera del JSON.`;

        const result = await client.generateContent(
            "Eres un editor asistente experto. Responde estrictamente con un objeto JSON.",
            [{ role: "user", content: prompt }]
        );

        let jsonString = result.text.trim();
        if (jsonString.startsWith('```json')) {
            jsonString = jsonString.slice(7, -3).trim();
        } else if (jsonString.startsWith('```')) {
            jsonString = jsonString.slice(3, -3).trim();
        }

        try {
            const parsedResponse = JSON.parse(jsonString);
            return NextResponse.json(parsedResponse);
        } catch (e) {
            console.error("Failed to parse AI response as JSON:", jsonString);
            return NextResponse.json({ error: "La IA no devolvió un formato válido. Intenta de nuevo." }, { status: 500 });
        }

    } catch (error: any) {
        console.error('Error in chat-edit:', error);
        return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
    }
}
