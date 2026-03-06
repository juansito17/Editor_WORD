import { NextResponse } from 'next/server';
import { GeminiCliClient } from '@/lib/gemini-cli';
import { enrichReference } from '@/lib/crossrefAgent';
import { generateHash, getFromCache, setToCache } from '@/lib/cacheManager';

// Pre-process text: split inline bullet lists ("• item1 • item2") into separate lines
function normalizeListItems(text: string): string {
    return text.split('\n').map(line => {
        const trimmed = line.trim();
        // If a line has more than one bullet marker, split each into its own line
        if ((trimmed.match(/•/g) || []).length > 1) {
            return trimmed.split(/•/).filter(s => s.trim()).map(s => `• ${s.trim()}`).join('\n');
        }
        return line;
    }).join('\n');
}

// Helper to safely split large documents into manageable chunks (~3000 chars)
function chunkText(text: string, maxLength = 3000): string[] {
    const paragraphs = text.split(/\n\n+/);
    const chunks: string[] = [];
    let currentChunk = '';

    for (const p of paragraphs) {
        if (currentChunk.length + p.length > maxLength && currentChunk.length > 0) {
            chunks.push(currentChunk.trim());
            currentChunk = '';
        }
        currentChunk += p + '\n\n';
    }
    if (currentChunk.trim().length > 0) {
        chunks.push(currentChunk.trim());
    }
    return chunks;
}

export async function POST(req: Request) {
    const { text } = await req.json();

    if (!text) {
        return NextResponse.json({ error: 'Text is required' }, { status: 400 });
    }

    const stream = new ReadableStream({
        async start(controller) {
            const encoder = new TextEncoder();
            const sendEvent = (payload: any) => {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            };

            try {
                const client = new GeminiCliClient({
                    apiModelId: "gemini-3-flash-preview",
                    temperature: 0.2,
                });

                sendEvent({ status: "Cortando documento en pedazos seguros..." });
                const chunks = chunkText(normalizeListItems(text), 3500);
                let allBlocks: any[] = [];

                for (let i = 0; i < chunks.length; i++) {
                    const currentTextChunk = chunks[i];

                    // Generate hash for this specific chunk and the APA rules
                    const chunkHash = generateHash(currentTextChunk, "apa7-actor-evaluator-v2");
                    const cachedResult = getFromCache(chunkHash);

                    if (cachedResult) {
                        sendEvent({ status: `Caché hit en parte ${i + 1} de ${chunks.length}. Recuperando...` });
                        allBlocks = allBlocks.concat(cachedResult);
                        continue;
                    }

                    sendEvent({ status: `Analizando (Actor) parte ${i + 1} de ${chunks.length}...` });

                    const prompt = `Actúa como un editor experto en estilo APA 7ª Edición y como un analizador estructural de documentos.
Tu tarea es tomar el texto proporcionado, corregir su gramática, asegurar un tono académico formal, aplicar reglas de citas APA 7 y estructurarlo lógicamente.

IMPORTANTE: DEBES DEVOLVER TU RESPUESTA ESTRICTAMENTE COMO UN OBJETO JSON y NADA MÁS.
La estructura debe definir el documento pieza por pieza (bloque a bloque) para que nuestro renderizador pueda maquetarlo con precisión matemática.

Estructura requerida:
{
  "blocks": [
    {
      "type": "TitlePage" | "Title" | "Heading1" | "Heading2" | "Heading3" | "Heading4" | "Heading5" | "Paragraph" | "BlockQuote" | "Reference" | "ListItem",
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
- Si detectas un subtítulo de Nivel 4 ("Heading4") o Nivel 5 ("Heading5") extraelo como tal. Estos subtítulos llevan obligatoriamente un punto final (.) en el "text".
- Si detectas ítems de lista (con viñetas •, guiones -, o numeración) dentro de un párrafo o como líneas separadas, DEBES dividirlos en bloques "ListItem" individuales, uno por ítem. El campo "text" debe contener SOLO el texto del ítem, SIN el carácter de viñeta ni guión al inicio.
- Proporciona cada entrada en la lista de referencias como un bloque "Reference" y rellena sus metadatos.

TEXTO A PROCESAR (PARTE ${i + 1} DE ${chunks.length}):
${currentTextChunk}`;

                    const result = await client.generateContent(
                        "Eres un editor experto en normas APA 7ª edición. Responde estrictamente y solamente con un objeto JSON.",
                        [{ role: "user", content: prompt }]
                    );

                    let jsonString = result.text.trim();
                    if (jsonString.startsWith(`\`\`\`json`)) jsonString = jsonString.slice(7, -3).trim();
                    else if (jsonString.startsWith(`\`\`\``)) jsonString = jsonString.slice(3, -3).trim();

                    let actorBlocks = null;
                    try {
                        const parsedResponse = JSON.parse(jsonString);
                        if (parsedResponse.blocks && Array.isArray(parsedResponse.blocks)) {
                            actorBlocks = parsedResponse.blocks;
                        }
                    } catch (e) {
                        console.error("Failed to parse Actor JSON at chunk " + i);
                        continue;
                    }

                    if (actorBlocks) {
                        sendEvent({ status: `Auditando (Evaluador) parte ${i + 1} de ${chunks.length}...` });
                        let verifiedBlocksForChunk = actorBlocks;
                        try {
                            const verificationPrompt = `Eres el "Agente Verificador APA 7".
Tu tarea es auditar el siguiente documento JSON crudo generado por otro modelo y arreglar cualquier alucinación, error de cita, o estructura inválida.

JSON CRUDO A VERIFICAR:
${JSON.stringify({ blocks: actorBlocks }, null, 2)}

Reglas de Auditoría Estricta:
1. Revisa que todas las citas intratextuales tengan el formato APA correcto (Ej: (Pérez, 2023) o Pérez (2023)). 
2. Asegúrate de que no se hayan inventado referencias bibliográficas que no existan en el texto o viceversa.
3. El JSON final debe tener la EXACTA misma estructura de { "blocks": [...] } sin perder ningún bloque original, solo corrigiendo el contenido "text" o "metadata" si hallas errores estilísticos APA 7.

DEBES DEVOLVER ESTRICTAMENTE EL OBJETO JSON CORREGIDO Y NADA MÁS.`;

                            const verificationResult = await client.generateContent(
                                "Eres un Agente Verificador estricto. Responde solamente con el objeto JSON auditado.",
                                [{ role: "user", content: verificationPrompt }]
                            );

                            let vJsonString = verificationResult.text.trim();
                            if (vJsonString.startsWith(`\`\`\`json`)) vJsonString = vJsonString.slice(7, -3).trim();
                            else if (vJsonString.startsWith(`\`\`\``)) vJsonString = vJsonString.slice(3, -3).trim();

                            const verifiedResponse = JSON.parse(vJsonString);
                            if (verifiedResponse.blocks && Array.isArray(verifiedResponse.blocks)) {
                                verifiedBlocksForChunk = verifiedResponse.blocks;
                            }
                        } catch (e) {
                            // Fallback to actor blocks if verification fails
                        }

                        // Save the winner blocks to cache
                        setToCache(chunkHash, verifiedBlocksForChunk);
                        allBlocks = allBlocks.concat(verifiedBlocksForChunk);
                    }
                }

                if (allBlocks.length === 0) {
                    sendEvent({ error: 'LLM did not return any valid blocks' });
                    controller.close();
                    return;
                }

                const referencesCount = allBlocks.filter(b => b.type === 'Reference').length;
                if (referencesCount > 0) {
                    sendEvent({ status: `Enriqueciendo ${referencesCount} citas con CrossRef...` });
                    const enrichedBlocks = await Promise.all(allBlocks.map(async (block) => {
                        if (block.type === 'Reference' && block.metadata) {
                            block.metadata = await enrichReference(block.metadata);
                        }
                        return block;
                    }));
                    sendEvent({ status: 'Completado', blocks: enrichedBlocks });
                } else {
                    sendEvent({ status: 'Completado', blocks: allBlocks });
                }

            } catch (error: any) {
                console.error('Error formatting APA:', error);
                sendEvent({ error: error.message || 'Internal Server Error' });
            } finally {
                controller.close();
            }
        }
    });

    return new Response(stream, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
        },
    });
}
