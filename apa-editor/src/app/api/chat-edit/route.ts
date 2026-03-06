import { GeminiCliClient } from '@/lib/gemini-cli';

// ── Utilidades ────────────────────────────────────────────────────────────────

function sse(data: object): string {
    return `data: ${JSON.stringify(data)}\n\n`;
}

function classifyError(err: any): 'rate_limit' | 'auth' | 'timeout' | 'unknown' {
    const msg = String(err?.message ?? '');
    const status = err?.status ?? 0;
    if (status === 429 || msg.includes('429') || /quota|rate.?limit/i.test(msg)) return 'rate_limit';
    if (status === 401 || status === 403 || /invalid.?api.?key|permission/i.test(msg)) return 'auth';
    if (status === 408 || /timeout|aborted/i.test(msg)) return 'timeout';
    return 'unknown';
}

async function callWithRetry(fn: () => Promise<any>, maxAttempts = 3): Promise<any> {
    let lastErr: any;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            return await fn();
        } catch (err: any) {
            lastErr = err;
            const kind = classifyError(err);
            // No reintentar errores permanentes
            if (kind === 'auth') throw err;
            if (attempt < maxAttempts) {
                // Backoff exponencial: 1s, 2s con ±10% jitter
                const base = Math.min(1000 * Math.pow(2, attempt - 1), 30_000);
                const jitter = base * 0.1 * (Math.random() * 2 - 1);
                await new Promise(r => setTimeout(r, base + jitter));
            }
        }
    }
    throw lastErr;
}

// ── Handler principal ─────────────────────────────────────────────────────────

export async function POST(req: Request) {
    const { blocks, message, history } = await req.json();

    if (!message) {
        return new Response(sse({ error: 'Message is required' }), {
            status: 400,
            headers: { 'Content-Type': 'text/event-stream' },
        });
    }

    const encoder = new TextEncoder();
    const stream = new TransformStream();
    const writer = stream.writable.getWriter();

    const send = async (data: object) => {
        await writer.write(encoder.encode(sse(data)));
    };

    // Ejecutar en background para poder devolver el stream inmediatamente
    (async () => {
        try {
            const client = new GeminiCliClient({
                apiModelId: "gemini-3-flash-preview",
                temperature: 0.3,
            });

            const recentHistory: { role: string; content: string }[] = Array.isArray(history) ? history.slice(-4) : [];
            const historyText = recentHistory.length > 0
                ? '\n\nCONVERSACIÓN RECIENTE:\n' + recentHistory.map(m => `${m.role === 'user' ? 'Usuario' : 'IA'}: ${m.content.slice(0, 300)}`).join('\n')
                : '';

            const hasDocument = Array.isArray(blocks) && blocks.length > 0;
            let blocksPayload = blocks;
            if (hasDocument && blocks.length > 60) {
                blocksPayload = [...blocks.slice(0, 40), ...blocks.slice(-10)];
            }
            const blocksJson = hasDocument ? JSON.stringify(blocksPayload) : null;

            const prompt = `Actúa como un editor experto de documentos APA 7.${historyText}

INSTRUCCIÓN DEL USUARIO:
"${message}"

${hasDocument
    ? `DOCUMENTO ACTUAL (JSON compacto):\n${blocksJson}`
    : `No hay documento cargado aún. Si el usuario pide crear uno, genera los bloques desde cero.`}

TAREAS:
1. Clasifica el mensaje en uno de tres tipos:

   A) CONSULTA SOBRE EL DOCUMENTO: el usuario quiere información, análisis o un resumen del contenido actual, pero NO pide modificarlo.
      Ejemplos: "resumen del documento", "¿de qué trata?", "¿cuántas secciones tiene?", "explícame el abstract", "¿está bien redactado?".
      → Responde en el chat con la respuesta. Devuelve "blocks": null (no toques el documento).

   B) ACCIÓN EDITORIAL: el usuario quiere modificar, agregar o eliminar contenido del documento.
      Ejemplos: "agrega un resumen", "añade abstract", "crea una introducción", "elimina la conclusión", "mejora el tono", "reescribe el párrafo 2", "más formal".
      → Ejecuta la modificación y devuelve los bloques actualizados.

   C) AMBIGUO / FUERA DE CONTEXTO: saludos, confirmaciones sueltas, mensajes sin relación.
      Ejemplos: "hola", "ok", "sí", "¿?".
      → Pregunta qué quiere hacer. Devuelve "blocks": null.

2. Si NO hay documento y el mensaje es tipo B: genera los bloques desde cero.
3. Mantén estrictamente las normas APA 7.

RESPONDE EN DOS PARTES:
1. Primero escribe tu respuesta en español de forma natural y conversacional (puede ser larga si la consulta lo requiere).
2. Luego escribe en una línea nueva exactamente: ---JSON---
3. Luego el JSON puro sin texto extra ni markdown.
   - Si modificaste el documento (tipo B): {"blocks":[...],"explanation":"resumen de 1-2 oraciones de lo que hiciste"}
   - Si NO modificaste el documento (tipo A o C): {"blocks":null,"explanation":"mismo texto de tu respuesta"}

Reglas de bloques APA 7:
- Heading1: centrado, negrita.
- Heading2: izquierda, negrita.
- Heading3: izquierda, negrita cursiva.
- Heading4/5: inline con el párrafo, empieza con "Nombre del Título. Texto continúa..."
- Paragraph: sangría primera línea 0.5in.
- BlockQuote: citas ≥40 palabras, sangría izquierda 0.5in, sin comillas.
- Reference: sangría francesa 0.5in, formato: Apellido, A. (Año). Título. Editorial.
- ListItem: solo el texto del ítem, sin viñeta.`;

            // Emitir estado inicial para mantener la conexión viva
            await send({ status: 'thinking' });

            // Streaming real: los tokens llegan conforme el modelo los genera
            const messageStream = client.createMessage(
                "Eres un editor asistente experto en APA 7. Sigue el formato de respuesta exactamente.",
                [{ role: "user", content: prompt }],
            );

            const SEP = '\n---JSON---\n';
            let buffer = '';
            let expStreamed = 0;   // chars ya enviados como delta
            let expDone = false;   // se encontró el separador

            for await (const chunk of messageStream) {
                if (chunk.type !== 'text') continue;
                buffer += (chunk as any).text ?? '';

                if (!expDone) {
                    const sepIdx = buffer.indexOf(SEP);
                    if (sepIdx !== -1) {
                        // Enviar el resto de la explicación hasta el separador
                        const tail = buffer.slice(expStreamed, sepIdx);
                        if (tail) await send({ delta: tail });
                        expDone = true;
                    } else {
                        // Zona segura: evitar enviar un separador partido
                        const safeEnd = Math.max(expStreamed, buffer.length - SEP.length);
                        if (safeEnd > expStreamed) {
                            await send({ delta: buffer.slice(expStreamed, safeEnd) });
                            expStreamed = safeEnd;
                        }
                    }
                }
            }

            // Parsear JSON después del separador
            const sepIdx = buffer.indexOf(SEP);
            let jsonRaw = (sepIdx !== -1 ? buffer.slice(sepIdx + SEP.length) : buffer).trim();
            jsonRaw = jsonRaw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
            const jStart = jsonRaw.indexOf('{');
            const jEnd = jsonRaw.lastIndexOf('}');
            if (jStart === -1 || jEnd === -1) throw new Error('La IA no devolvió un JSON válido.');
            const parsed = JSON.parse(jsonRaw.slice(jStart, jEnd + 1));
            const explanation = (sepIdx !== -1 ? buffer.slice(0, sepIdx) : parsed.explanation ?? 'Hecho.').trim();
            // blocks puede ser null (consulta sin modificar el documento) o un array
            await send({ blocks: parsed.blocks ?? null, explanation });

        } catch (err: any) {
            console.error('Error in chat-edit:', err);
            const kind = classifyError(err);
            if (kind === 'rate_limit') {
                const waitMatch = err.message?.match(/(\d+)s/);
                const waitSec = waitMatch ? parseInt(waitMatch[1]) + 2 : 15;
                await send({ error: 'rate_limit', waitSeconds: waitSec });
            } else {
                await send({ error: err.message ?? 'Error interno del servidor.' });
            }
        } finally {
            await writer.close();
        }
    })();

    return new Response(stream.readable, {
        headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
        },
    });
}
