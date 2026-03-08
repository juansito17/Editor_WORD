import { NextResponse } from 'next/server';
import { jsonrepair } from 'jsonrepair';
import { GeminiCliClient } from '@/lib/gemini-cli';
import { enrichReference } from '@/lib/crossrefAgent';
import { generateHash, getFromCache, setToCache } from '@/lib/cacheManager';
import { runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import { invokeCopilotTextCompletion } from '@/lib/githubCopilot';
import type { GeminiCliModelId } from '@/lib/gemini-cli/types';

type AiProvider = 'gemini-api' | 'gemini-cli' | 'github-copilot';

type GeminiRestModelId = 'gemini-3-flash-preview' | 'gemini-2.5-flash-lite' | 'gemini-2.5-pro';

const DEFAULT_GEMINI_REST_FALLBACK_MODELS: GeminiRestModelId[] = [
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
];

function normalizeGeminiRestFallbackModels(input?: unknown): GeminiRestModelId[] {
    if (!Array.isArray(input)) return [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
    const allowed = new Set<string>(DEFAULT_GEMINI_REST_FALLBACK_MODELS);
    const filtered = input
        .map(value => String(value).trim())
        .filter((value): value is GeminiRestModelId => allowed.has(value));
    const deduped = Array.from(new Set(filtered));
    return deduped.length > 0 ? deduped : [...DEFAULT_GEMINI_REST_FALLBACK_MODELS];
}

function buildGeminiCliOptions(fallbackModels: GeminiRestModelId[]): {
    apiModelId: GeminiCliModelId;
    fallbackModelIds: GeminiCliModelId[];
} {
    const normalized = fallbackModels.length > 0 ? fallbackModels : DEFAULT_GEMINI_REST_FALLBACK_MODELS;
    return {
        apiModelId: normalized[0],
        fallbackModelIds: normalized.slice(1),
    };
}

function canFallbackFromCliToApi(error: unknown, enabled: boolean, apiKey?: string): boolean {
    if (!enabled) return false;
    if (!(apiKey?.trim() || process.env.GEMINI_API_KEY)) return false;

    const status = (error as any)?.status ?? (error as any)?.response?.status;
    const message = String((error as any)?.message ?? '');
    return status === 429 || status === 503 || /rate.?limit|resource_exhausted|unavailable|cooling down|enfriamiento/i.test(message);
}

async function invokeGeminiRest(
    systemPrompt: string,
    prompt: string,
    userApiKey?: string,
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
): Promise<string> {
    const apiKey = userApiKey?.trim() || process.env.GEMINI_API_KEY;
    if (!apiKey) {
        throw new Error('GEMINI_API_KEY no configurada. Añade una API key en Configuración.');
    }

    let lastError: Error | null = null;

    for (const model of fallbackModels) {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: {
                    temperature: 0.2,
                    maxOutputTokens: 8192,
                    responseMimeType: 'application/json',
                },
            }),
            signal: AbortSignal.timeout(120_000),
        });

        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            const error = new Error(`Gemini REST error ${response.status} (${model}): ${detail || 'sin detalle'}`);
            if (response.status === 429 || response.status === 503) {
                lastError = error;
                continue;
            }
            throw error;
        }

        const json = await response.json();
        const text = json.candidates?.[0]?.content?.parts?.map((part: any) => part?.text ?? '').join('') ?? '';
        if (text.trim()) {
            return text;
        }
        lastError = new Error(`Gemini REST no devolvió contenido (${model}).`);
    }

    throw lastError ?? new Error('Todos los modelos de Gemini están no disponibles ahora mismo.');
}

async function invokeModel(
    systemPrompt: string,
    prompt: string,
    provider: AiProvider,
    apiKey?: string,
    githubToken?: string,
    copilotModel?: string,
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    cliFallbackToApiEnabled = false,
): Promise<string> {
    if (provider === 'github-copilot') {
        return invokeCopilotTextCompletion({
            githubToken: githubToken ?? '',
            model: copilotModel,
            systemPrompt,
            prompt,
            temperature: 0.2,
            maxTokens: 8192,
            signal: AbortSignal.timeout(120_000),
        });
    }

    if (provider === 'gemini-cli') {
        const cliModels = buildGeminiCliOptions(fallbackModels);
        const client = new GeminiCliClient({
            apiModelId: cliModels.apiModelId,
            fallbackModelIds: cliModels.fallbackModelIds,
            temperature: 0.2,
        });

        try {
            const result = await client.generateContent(systemPrompt, [{ role: 'user', content: prompt }]);
            return result.text;
        } catch (error) {
            if (!canFallbackFromCliToApi(error, cliFallbackToApiEnabled, apiKey)) {
                throw error;
            }

            console.warn('Gemini CLI exhausted during format-apa. Falling back to Gemini API.');
            return invokeGeminiRest(systemPrompt, prompt, apiKey, fallbackModels);
        }
    }

    return invokeGeminiRest(systemPrompt, prompt, apiKey, fallbackModels);
}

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

function stripCodeFences(value: string): string {
    return value
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
}

function extractJsonObject(raw: string): string {
    const cleaned = stripCodeFences(raw);
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start === -1 || end === -1 || end < start) {
        throw new Error('La respuesta del modelo no contiene un objeto JSON completo.');
    }
    return cleaned.slice(start, end + 1);
}

function parseBlocksJson(raw: string): any[] {
    const parsed = JSON.parse(jsonrepair(extractJsonObject(raw))) as { blocks?: unknown };
    if (!Array.isArray(parsed.blocks)) {
        throw new Error('El JSON del modelo no contiene un arreglo blocks válido.');
    }
    return parsed.blocks;
}

export async function POST(req: Request) {
    const {
        text,
        provider = 'gemini-cli',
        apiKey,
        githubToken,
        copilotModel,
        fallbackModels: rawFallbackModels,
        cliFallbackToApiEnabled = false,
    } = await req.json() as {
        text?: string;
        provider?: AiProvider;
        apiKey?: string;
        githubToken?: string;
        copilotModel?: string;
        fallbackModels?: GeminiRestModelId[];
        cliFallbackToApiEnabled?: boolean;
    };
    const fallbackModels = normalizeGeminiRestFallbackModels(rawFallbackModels);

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
      "type": "TitlePage" | "Abstract" | "Title" | "Heading1" | "Heading2" | "Heading3" | "Heading4" | "Heading5" | "Paragraph" | "BlockQuote" | "Reference" | "ListItem" | "Table" | "Figure",
      "text": "El texto corregido del bloque",
      "metadata": { // Solo para bloques tipo "Reference", "TitlePage", "Table" O "Figure"
        // Si es Reference:
        "type": "Book" | "ArticleInAPeriodical" | "JournalArticle" | "Report" | "WebSite",
        "author": "Apellidos, A. B.",
        "title": "Título de la obra",
        "year": "2023",
        "publisher": "Nombre de la editorial",
                "journal": "Nombre de la revista o sitio",
                "volume": "12",
                "issue": "3",
                "pages": "45-67",
                "doi": "10.1234/abcd",
        "city": "Ciudad",
        "url": "https://...",
        
        // Si el bloque de arriba es "TitlePage" (Portada), llenar estos metadatos extraídos del texto:
        "title": "Title of the paper",
        "author": "Author Name",
        "affiliation": "University / Department",
        "course": "Course Name",
        "instructor": "Instructor Name",
        "date": "Due Date",

        // Si es Table o Figure:
        "title": "Título descriptivo (ej: Características de la muestra)",
        "note": "Nota explicativa debajo (opcional)",
        "src": "Base64 de la imagen (solo si es Figure y tienes acceso a la imagen)"
      }
    }
  ]
}

Reglas APA 7 estrictas para tu análisis:

PORTADA (TitlePage):
- Si detectas información de portada (título, autor, universidad, materia, fecha) al inicio, devuelve un ÚNICO bloque "TitlePage" con TODOS esos datos en \`metadata\`.
- El título de la portada va en negrita y centrado. El resto (autor, afiliación, curso, instructor, fecha) centrado SIN negrita.

RESUMEN / ABSTRACT:
- Si el texto contiene una sección de Resumen o Abstract, devuelve el contenido como un bloque "Abstract" (solo el texto del resumen, sin incluir la palabra "Abstract" o "Resumen" — esa la pone el código).
- El abstract no lleva sangría de primera línea.

ENCABEZADOS (APA 7 Niveles 1-5):
- Nivel 1 ("Heading1"): Centrado, Negrita, Title Case.
- Nivel 2 ("Heading2"): Alineado a la izquierda, Negrita, Title Case.
- Nivel 3 ("Heading3"): Alineado a la izquierda, Negrita Cursiva, Title Case.
- Nivel 4 ("Heading4"): Con sangría de 0.5 pulgadas, Negrita, Title Case, termina con punto (.). El texto del párrafo continúa en la MISMA línea después del punto.
- Nivel 5 ("Heading5"): Con sangría de 0.5 pulgadas, Negrita Cursiva, Title Case, termina con punto (.). El párrafo continúa en la MISMA línea.
- IMPORTANTE para Heading 4 y 5: si es posible, fusiona el encabezado con el párrafo que le sigue en un SOLO bloque, usando el formato: "Título del Encabezado. Texto del párrafo que continúa..."

CITAS:
- Cita intratextual narrativa: Pérez (2023) afirma que...
- Cita intratextual parentética: ... resultado obtenido (Pérez, 2023).
- Cita textual de menos de 40 palabras: entre comillas dobles dentro del párrafo.
- Cita textual de 40 palabras o más: bloque "BlockQuote" con sangría izquierda de 0.5 pulgadas, SIN comillas, SIN sangría de primera línea. Debe incluir la cita parentética (Autor, año, p. X) al final.

LISTAS:
- Si detectas ítems de lista (viñetas •, guiones -, numeración) dentro de un párrafo o como líneas separadas, DEBES dividirlos en bloques "ListItem" individuales, uno por ítem. El "text" debe contener SOLO el texto del ítem, SIN el carácter de viñeta.

TABLAS:
- Si detectas datos organizados en columnas/filas o texto estructurado tabulado, devuelve un bloque "Table".
- El "text" debe contener el código Markdown de la estructura de la tabla generada.
- Añade "metadata" con "title" (título descriptivo) y "note" (nota al pie de la tabla, si aplica). NO incluyas "Tabla X" en el texto ni en el metadata.title.

FIGURAS:
- Si es una solicitud explícita de extraer figura a partir de una imagen o se menciona una ilustración gráfica presente, devuelve un bloque "Figure".
- En "metadata", introduce "title" (el título descriptivo de la figura), "note" (explicación de leyenda), y "src" (cadena Base64 de la imagen original si se proporciona inlineData).

REFERENCIAS:
- Cada entrada de la lista de referencias es un bloque "Reference" con sangría francesa (hanging indent) de 0.5 pulgadas.
- El formato depende del tipo de fuente. Ejemplos válidos:
    Libro: Apellido, A. A. (2023). *Título del libro*. Editorial.
    Artículo: Apellido, A. A. (2023). Título del artículo. *Revista Académica, 12*(3), 45-67. https://doi.org/...
    Web: Autor u organización. (2023). Título de la página. Sitio web. URL
- Rellena los metadatos del bloque Reference correctamente y usa journal, volume, issue, pages y doi cuando existan.

ESPACIADO: Doble espacio en TODO el documento, sin espacio adicional entre párrafos.
FUENTE: Times New Roman, 12 pt.
MÁRGENES: 1 pulgada en todos los lados.
SANGRÍA: Primera línea de cada párrafo con sangría de 0.5 pulgadas.

TEXTO A PROCESAR (PARTE ${i + 1} DE ${chunks.length}):
${currentTextChunk}`;

                    const rawActorResult = await invokeModel(
                        'Eres un editor experto en normas APA 7ª edición. Responde estrictamente y solamente con un objeto JSON.',
                        prompt,
                        provider,
                        apiKey,
                        githubToken,
                        copilotModel,
                        fallbackModels,
                        cliFallbackToApiEnabled,
                    );

                    let actorBlocks = null;
                    try {
                        actorBlocks = parseBlocksJson(rawActorResult);
                    } catch (e) {
                        console.error("Failed to parse Actor JSON at chunk " + i, {
                            error: e instanceof Error ? e.message : String(e),
                            preview: rawActorResult.slice(0, 400),
                        });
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

                            const verificationResult = await invokeModel(
                                'Eres un Agente Verificador estricto. Responde solamente con el objeto JSON auditado.',
                                verificationPrompt,
                                provider,
                                apiKey,
                                githubToken,
                                copilotModel,
                                fallbackModels,
                                cliFallbackToApiEnabled,
                            );

                            verifiedBlocksForChunk = parseBlocksJson(verificationResult);
                        } catch (e) {
                            // Fallback to actor blocks if verification fails
                            console.warn('Failed to parse Evaluator JSON during format-apa, using actor blocks:', e);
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
                let finalBlocks = allBlocks;

                if (referencesCount > 0) {
                    sendEvent({ status: `Enriqueciendo ${referencesCount} citas con CrossRef...` });
                    finalBlocks = await Promise.all(allBlocks.map(async (block) => {
                        if (block.type === 'Reference' && block.metadata) {
                            return { ...block, metadata: await enrichReference(block.metadata) };
                        }
                        return block;
                    }));

                    sendEvent({ status: 'Revisando referencias con IA especializada...' });
                    try {
                        const referenceReview = await runReferenceCorrectionWithAi({
                            blocks: finalBlocks,
                            provider,
                            apiKey,
                            githubToken,
                            copilotModel,
                            fallbackModels,
                            cliFallbackToApiEnabled,
                            userMessage: 'Revisa y corrige la lista final de referencias del documento para que quede consistente con APA 7 y con metadatos internos confiables.',
                        });
                        finalBlocks = referenceReview.blocks;
                    } catch (referenceError) {
                        console.warn('Reference AI review failed during format-apa, keeping enriched blocks:', referenceError);
                    }

                    sendEvent({ status: 'Revisando citas con IA especializada...' });
                    try {
                        const citationReview = await runCitationCorrectionWithAi({
                            blocks: finalBlocks,
                            provider,
                            apiKey,
                            githubToken,
                            copilotModel,
                            fallbackModels,
                            cliFallbackToApiEnabled,
                            userMessage: 'Revisa y corrige todas las citas intratextuales del documento usando las referencias finales como fuente de verdad.',
                        });
                        finalBlocks = citationReview.blocks;
                    } catch (citationError) {
                        console.warn('Citation AI review failed during format-apa, keeping enriched blocks:', citationError);
                    }
                }

                sendEvent({ status: 'Completado', blocks: finalBlocks });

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
