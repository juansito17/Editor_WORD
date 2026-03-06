import { webSearch, verifyUrls } from '@/lib/referenceTools';
import { GeminiCliClient } from '@/lib/gemini-cli';
import { jsonrepair } from 'jsonrepair';

// ── Utilidades ────────────────────────────────────────────────────────────────

function sse(data: object): string {
    return `data: ${JSON.stringify(data)}\n\n`;
}

function classifyError(err: any): 'rate_limit' | 'auth' | 'timeout' | 'unknown' {
    const msg = String(err?.message ?? '');
    const status = err?.status ?? 0;
    if (status === 429 || msg.includes('429') || /quota|rate.?limit|resource_exhausted/i.test(msg)) return 'rate_limit';
    if (status === 401 || status === 403 || /invalid.?api.?key|permission/i.test(msg)) return 'auth';
    if (status === 408 || /timeout|aborted/i.test(msg)) return 'timeout';
    return 'unknown';
}

// ── Streaming via Gemini CLI (OAuth) ────────────────────────────────────────

async function* streamGeminiCli(prompt: string, systemPrompt: string): AsyncGenerator<string> {
    const client = new GeminiCliClient();
    const messages = [{ role: 'user' as const, content: prompt }];
    for await (const chunk of client.createMessage(systemPrompt, messages)) {
        if (chunk.type === 'text' && chunk.text) yield chunk.text;
    }
}

// ── Streaming directo a Gemini REST API ───────────────────────────────────────

// Ordered fallback list: preview first, stable models as backup
const GEMINI_MODELS = [
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite',
    'gemini-3.1-pro-preview',
];

async function* streamGemini(prompt: string, systemPrompt: string, userApiKey?: string): AsyncGenerator<string> {
    const apiKey = userApiKey?.trim() || process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY no configurada. Añade una API key en Configuración.');

    let lastErr: any;

    for (const model of GEMINI_MODELS) {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?key=${apiKey}&alt=sse`;

        const res = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0.3, maxOutputTokens: 8192 },
            }),
            signal: AbortSignal.timeout(120_000),
        });

        if (!res.ok || !res.body) {
            const detail = await res.text().catch(() => '');
            let errMsg = `Gemini API error ${res.status} (${model})`;
            try {
                const errJson = JSON.parse(detail);
                errMsg = errJson?.error?.message ?? errMsg;
            } catch { /* usar el mensaje genérico */ }
            const err: any = new Error(errMsg);
            err.status = res.status;
            // Only retry on overload errors; propagate auth/quota errors immediately
            if (res.status === 503 || res.status === 429) {
                lastErr = err;
                console.warn(`Model ${model} returned ${res.status}, trying next fallback...`);
                continue;
            }
            throw err;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split('\n');
                buf = lines.pop() ?? '';

                for (const line of lines) {
                    if (!line.startsWith('data: ')) continue;
                    const json = line.slice(6).trim();
                    if (json === '[DONE]') return;
                    try {
                        const chunk = JSON.parse(json);
                        const text: string = chunk.candidates?.[0]?.content?.parts
                            ?.map((p: any) => p.text ?? '')
                            .join('') ?? '';
                        if (text) yield text;
                    } catch { /* skip malformed chunk */ }
                }
            }
        } finally {
            reader.releaseLock();
        }
        return; // success — stop trying fallback models
    }

    // All models failed
    throw lastErr ?? new Error('Todos los modelos de Gemini están no disponibles ahora mismo.');
}

// ── Reparador de JSON malformado ──────────────────────────────────────────────
// Usa jsonrepair para manejar todos los casos: control chars, comas finales,
// comillas no escapadas, JSON truncado, texto extra después del JSON, etc.

// ── Detección de búsqueda web ────────────────────────────────────────────────

const WEB_SEARCH_RE = /\b(busca|buscar|encuentra|encontrar|localiza|localizar|googlea|investiga|investigar|consulta en internet|referencia de|autor de|artículo de|paper de|doi de|libro de|publicación de|fuente sobre|información sobre|qué dice|quién escribió|año de publicación|cuándo se publicó|datos (de|del|sobre|actualizados)|cifras (de|del|sobre)|estadísticas|estadística|fuente(s)? primaria|dato(s)? actualizado|reciente(s)?|último(s)? informe|último(s)? reporte|noticias (de|sobre)|según (el|la|los|las)|informe (de|del|sobre)|reporte (de|del|sobre)|índice (de|del)|porcentaje (de|del)|tasa (de|del)|crecimiento (de|del)|mercado (de|del)|sector (de|del)|fuente(s)? real(es)?|referencia(s)? real(es)?|fuente(s)? de verdad|referencia(s)? de verdad|fuente(s)? verdadera(s)?|fuente(s)? válida(s)?|fuente(s)? verificada(s)?|fuente(s)? existente(s)?|fuente(s)? bibliográfica(s)?|referencia(s)? bibliográfica(s)?)\b|\b(agrega(r)?|añade|añadir|incluye|incluir|inserta(r)?|pon(er)?|coloca(r)?|añade|suma)\b.{0,60}\b(fuentes?|referencias?)\b/i;

function needsWebSearch(message: string): boolean {
    return WEB_SEARCH_RE.test(message);
}

// ── Detección de intención "añadir referencias" ────────────────────────────────

const ADD_REFS_RE = /\b(agrega(r)?|añade|añadir|incluye|incluir|inserta(r)?|pon(er)?|coloca(r)?|suma|dame|sugiere|genera|crea|necesito)\b.{0,60}\b(fuentes?|referencias?)\b|\b(fuentes?|referencias?)\b.{0,40}\b(real(es)?|de verdad|verdadera(s)?|válida(s)?|verificada(s)?|existente(s)?|bibliográfica(s)?|académica(s)?)\b/i;

function isAddingReferences(message: string): boolean {
    return ADD_REFS_RE.test(message);
}

/** Construye un query de búsqueda inteligente a partir del contexto del documento */
function buildSearchQuery(message: string, blocks: any[]): string {
    if (isAddingReferences(message) && Array.isArray(blocks) && blocks.length > 0) {
        const titleBlock = blocks.find((b: any) => ['Heading1', 'Title'].includes(b.type));
        const title = titleBlock?.text?.trim() ?? '';
        const firstParagraph = blocks.find((b: any) => b.type === 'Paragraph')?.text?.trim() ?? '';
        const docContext = `${title} ${firstParagraph}`.slice(0, 200).trim();
        if (docContext) {
            return `referencias bibliográficas académicas ${docContext}`;
        }
    }
    return message.slice(0, 300);
}

// ── Detección de verificación de links ─────────────────────────────────────────

const VERIFY_LINKS_RE = /\b(verifica|verificar|comprueba|comprobar|entra a|visita|checa|revisa|comprueba|confirma|valida|existen|funcionan|están?(\s+activ|\s+viv|\s+roto|\s+muerto|\s+disponible)|links? (rotos?|muertos?|inválidos?|que no existen?|que fallen?)|urls? (rotas?|muertas?|inválidas?)|404|dead links?)\b/i;

function needsLinkVerification(message: string): boolean {
    return VERIFY_LINKS_RE.test(message);
}

/** Extrae todas las URLs http(s) de un array de bloques Reference */
function extractRefUrls(blocks: any[]): string[] {
    if (!Array.isArray(blocks)) return [];
    const urlRe = /https?:\/\/[^\s,;)\]]+/g;
    const urls = new Set<string>();
    for (const b of blocks) {
        if (b.type === 'Reference' && b.text) {
            const matches = String(b.text).matchAll(urlRe);
            for (const m of matches) urls.add(m[0].replace(/[.,;)\]]+$/, ''));
        }
    }
    return [...urls];
}

// ── Handler principal ─────────────────────────────────────────────────────────

export async function POST(req: Request) {
    const { blocks, message, history, provider, apiKey: bodyApiKey, streaming = true } = await req.json();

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

            // Emitir estado inicial para mantener la conexión viva
            await send({ status: 'thinking' });

            // ── Búsqueda web opcional ────────────────────────────────────────────────────────────────────────────
            let webContext = '';
            if (needsWebSearch(message)) {
                try {
                    await send({ status: 'searching' });
                    const searchQuery = buildSearchQuery(message, blocks ?? []);
                    const searchResult = await webSearch(searchQuery, bodyApiKey);
                    if (searchResult.text) {
                        const sourcesList = searchResult.sources
                            .slice(0, 8)
                            .map((s, i) => `[${i + 1}] ${s.title} — ${s.uri}`)
                            .join('\n');
                        webContext = `\n\nRESULTADOS DE BÚSQUEDA WEB (información real verificada por Google Search):\n${searchResult.text.slice(0, 6000)}\n\nFUENTES REALES (URLs exactas obtenidas de la búsqueda — ÚSALAS TAL CUAL en las referencias, sin inventar ni modificar ninguna URL):\n${sourcesList}\n\nREGLA CRÍTICA: Si el usuario pide referencias o fuentes, SOLO usa las URLs que aparecen en la lista de FUENTES REALES de arriba. NUNCA generes URLs que no estén en esa lista. Si una fuente no tiene URL verificada en la lista, omite la URL en la referencia.`;
                    }
                    await send({ status: 'thinking' });
                } catch (searchErr) {
                    // La búsqueda falló — continuar sin contexto web (no es fatal)
                    console.warn('webSearch failed, continuing without:', searchErr);
                }
            }

            // ── Verificación de URLs en referencias ─────────────────────────────────────────────────────────────
            let verifyContext = '';
            if (needsLinkVerification(message) && hasDocument) {
                try {
                    await send({ status: 'verifying' });
                    const urlsToCheck = extractRefUrls(blocks);
                    if (urlsToCheck.length > 0) {
                        const results = await verifyUrls(urlsToCheck);
                        const lines = results.map(r =>
                            r.alive
                                ? `✅ ${r.url} → HTTP ${r.status} (existe)`
                                : `❌ ${r.url} → ${r.error ?? `HTTP ${r.status}`} (no existe o inaccesible)`
                        );
                        verifyContext = `\n\nVERIFICACIÓN REAL DE URLs (comprobadas mediante HTTP — resultados 100% reales, no inferidos):\n${lines.join('\n')}\n\nACCIÓN REQUERIDA: Basándote EXCLUSIVAMENTE en estos resultados, elimina del documento todas las referencias cuya URL esté marcada con ❌. Si la referencia tiene URL con ❌ pero el resto de los datos (autor, año, título) son válidos y conocidos, puedes mantenerla SIN URL. Si tanto la URL como la fuente son inválidas/inventadas, elimina toda la referencia.`;
                    } else {
                        verifyContext = '\n\nNo se encontraron URLs en los bloques de Referencia del documento actual.';
                    }
                    await send({ status: 'thinking' });
                } catch (verifyErr) {
                    console.warn('verifyUrls failed, continuing without:', verifyErr);
                }
            }

            const prompt = `Actúa como un editor experto de documentos APA 7.${historyText}${webContext}${verifyContext}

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
4. NUNCA menciones herramientas, búsquedas, sistemas internos ni capacidades técnicas. No digas frases como "voy a buscar", "el sistema me pide", "mi herramienta de búsqueda", "no pude completar la búsqueda". Si tienes información (incluso del contexto de búsqueda inyectado), úsala directamente. Si no tienes información suficiente, responde con lo que sabes y di que no tienes datos actualizados.
5. NUNCA inventes URLs. Esto es crítico y se aplica SIEMPRE, con o sin búsqueda web. Si el usuario pide "fuentes reales" o "referencias reales", las URLs que incluyas deben provenir EXCLUSIVAMENTE de la sección "FUENTES REALES" del contexto de búsqueda adjunto. Si no hay ninguna URL verificada disponible, incluye la referencia completa SIN URL (autor, año, título, editorial) — una referencia sin URL es correcta en APA 7 y es infinitamente preferible a una URL inventada o genérica. Bajo NINGUNA circunstancia generes URLs como "https://www.ministerio.gov.co", "https://www.entidad.org" u otras que no provengan de la búsqueda real.

RESPONDE EN DOS PARTES:
1. Primero escribe tu respuesta en español de forma natural y conversacional (puede ser larga si la consulta lo requiere).
2. Luego escribe exactamente en su propia línea, sin nada más: ---JSON---
3. Luego el JSON puro sin texto extra ni markdown ni bloques de código.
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

            // Streaming real: los tokens llegan conforme el modelo los genera
            const systemPrompt = "Eres un editor asistente experto en APA 7. Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, búsquedas o capacidades del sistema. Responde siempre con la información disponible.";
            const messageStream = provider === 'gemini-cli'
                ? streamGeminiCli(prompt, systemPrompt)
                : streamGemini(prompt, systemPrompt, bodyApiKey);

            // Regex flexible: detecta ---JSON--- con cualquier whitespace alrededor
            const SEP_RE = /\r?\n?---JSON---\r?\n?/;
            const SEP = '---JSON---'; // texto fijo para búsqueda en buffer
            let buffer = '';
            let expStreamed = 0;   // chars ya enviados como delta
            let expDone = false;   // se encontró el separador
            let sepMatchIdx = -1;  // índice donde empieza el separador
            let sepEndIdx = -1;    // índice donde termina el separador

            for await (const text of messageStream) {
                buffer += text;

                if (!expDone) {
                    const match = SEP_RE.exec(buffer);
                    if (match) {
                        sepMatchIdx = match.index;
                        sepEndIdx = match.index + match[0].length;
                        // Enviar el resto de la explicación hasta el separador
                        if (streaming) {
                            const tail = buffer.slice(expStreamed, sepMatchIdx);
                            if (tail) await send({ delta: tail });
                        }
                        expDone = true;
                    } else if (streaming) {
                        // Zona segura: evitar enviar un separador partido
                        const safeEnd = Math.max(expStreamed, buffer.length - (SEP.length + 4));
                        if (safeEnd > expStreamed) {
                            await send({ delta: buffer.slice(expStreamed, safeEnd) });
                            expStreamed = safeEnd;
                        }
                    }
                }
            }

            // Parsear JSON después del separador
            let jsonRaw = (sepEndIdx !== -1 ? buffer.slice(sepEndIdx) : '').trim();
            jsonRaw = jsonRaw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
            const jStart = jsonRaw.indexOf('{');
            const jEnd = jsonRaw.lastIndexOf('}');

            // Si no hay separador ni JSON, el modelo respondió en texto plano → tipo A (consulta)
            if (sepEndIdx === -1 || jStart === -1 || jEnd === -1) {
                // Enviar los tokens que quedaron sin enviar del buffer
                if (streaming) {
                    const unsent = buffer.slice(expStreamed);
                    if (unsent) await send({ delta: unsent });
                }
                const fullText = buffer.trim();
                await send({ blocks: null, explanation: fullText });
            } else {
                const parsed = JSON.parse(jsonrepair(jsonRaw.slice(jStart, jEnd + 1)));
                const explanation = (sepMatchIdx !== -1 ? buffer.slice(0, sepMatchIdx) : parsed.explanation ?? 'Hecho.').trim();
                // blocks puede ser null (consulta sin modificar el documento) o un array
                await send({ blocks: parsed.blocks ?? null, explanation });
            }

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
            try { await writer.close(); } catch { /* ya cerrado por abort */ }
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
