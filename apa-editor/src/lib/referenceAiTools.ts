import { jsonrepair } from 'jsonrepair';
import { GeminiCliClient } from '@/lib/gemini-cli';

type InvokeReferenceAiInput = {
    blocks: any[];
    provider?: string;
    apiKey?: string;
    userMessage?: string;
};

type ReferenceAiUpdate = {
    blockIndex: number;
    newText: string;
    metadata?: Record<string, unknown>;
    reason?: string;
};

export type ReferenceAiCorrectionResult = {
    blocks: any[];
    explanation: string;
    modifiedBlocks: number;
    updates: ReferenceAiUpdate[];
};

const GEMINI_MODEL = 'gemini-2.5-pro';

function normalizeReferenceAuthorMetadata(author?: string): string | undefined {
    if (!author) return author;
    return author
        .replace(/\s+&\s+/g, ', ')
        .replace(/\s+y\s+/gi, ', ')
        .replace(/\s+and\s+/gi, ', ')
        .replace(/\s*,\s*,+/g, ', ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/,\s*$/, '');
}

function buildReferenceContext(blocks: any[]) {
    const title = blocks.find(block => ['TitlePage', 'Title', 'Heading1'].includes(block?.type));
    const introParagraphs = blocks
        .filter(block => block?.type === 'Paragraph' && typeof block?.text === 'string')
        .slice(0, 3)
        .map((block, index) => ({ blockIndex: index, text: block.text }));
    const references = blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => block?.type === 'Reference')
        .map(({ block, index }) => ({
            blockIndex: index,
            text: String(block.text ?? ''),
            metadata: block?.metadata && typeof block.metadata === 'object' ? block.metadata : undefined,
        }));

    return {
        title: title?.metadata?.title ?? title?.text ?? '',
        introParagraphs,
        references,
    };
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
        throw new Error('La IA no devolvió un objeto JSON válido para la revisión de referencias.');
    }
    return cleaned.slice(start, end + 1);
}

function parseAiJson<T>(raw: string): T {
    return JSON.parse(jsonrepair(extractJsonObject(raw))) as T;
}

function buildExpectedJsonShape(): string {
    return [
        '{',
        '  "explanation": "resumen breve en español",',
        '  "updates": [',
        '    {',
        '      "blockIndex": 10,',
        '      "newText": "Apellido, A. A. (2023). Título. Editorial.",',
        '      "metadata": { "type": "Book", "author": "Apellido, A. A.", "year": "2023", "title": "Título", "publisher": "Editorial" },',
        '      "reason": "qué corregiste"',
        '    }',
        '  ]',
        '}',
    ].join('\n');
}

function buildRepairPrompt(rawResponse: string): string {
    return [
        'Convierte la siguiente respuesta en un objeto JSON válido y nada más.',
        'No añadas comentarios, explicaciones, markdown ni bloques de código.',
        'Respeta exactamente esta forma esperada:',
        buildExpectedJsonShape(),
        'Respuesta original a reparar:',
        rawResponse,
    ].join('\n\n');
}

function buildReferenceCorrectionPrompt(blocks: any[], userMessage?: string): string {
    const context = buildReferenceContext(blocks);
    return [
        'Eres un editor experto en referencias APA 7.',
        'Debes corregir la lista final de referencias del documento usando APA 7.',
        'Corrige puntuación, orden de elementos, uso de cursivas, capitalización, metadatos y consistencia entre texto y metadata.',
        'Regla crítica: si metadata.author contiene varios autores personales, devuélvelo en forma canónica para procesamiento interno, por ejemplo "Laudon, K. C., Traver, C. G."; no uses "y" ni "&" dentro de metadata.author.',
        'No toques bloques que no sean Reference.',
        'No inventes URLs, DOIs, autores ni años que no estén sustentados por el propio bloque o sus metadatos.',
        'Si una referencia está incompleta y no puedes completarla con confianza, mejora solo lo seguro y explícalo.',
        userMessage ? `Solicitud del usuario: ${userMessage}` : '',
        'Devuelve ESTRICTAMENTE un objeto JSON con esta forma:',
        buildExpectedJsonShape(),
        'Incluye SOLO las referencias que realmente cambian.',
        'Contexto del documento:',
        JSON.stringify(context),
    ].filter(Boolean).join('\n\n');
}

async function invokeGeminiRest(prompt: string, apiKey: string): Promise<string> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.1, maxOutputTokens: 8192, responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(90_000),
    });

    if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Gemini REST error ${response.status}: ${detail || 'sin detalle'}`);
    }

    const json = await response.json();
    const text = json.candidates?.[0]?.content?.parts?.map((part: any) => part?.text ?? '').join('') ?? '';
    if (!text.trim()) {
        throw new Error('La IA no devolvió contenido para la revisión de referencias.');
    }
    return text;
}

async function invokeGeminiCli(prompt: string): Promise<string> {
    const client = new GeminiCliClient({
        apiModelId: 'gemini-3-flash-preview',
        temperature: 0.1,
        maxOutputTokens: 8192,
    });
    const result = await client.generateContent(
        'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido.',
        [{ role: 'user', content: prompt }],
    );
    if (!result.text.trim()) {
        throw new Error('Gemini CLI no devolvió contenido para la revisión de referencias.');
    }
    return result.text;
}

async function invokeReferenceAi(input: InvokeReferenceAiInput): Promise<string> {
    const prompt = buildReferenceCorrectionPrompt(input.blocks, input.userMessage);
    if (input.provider === 'gemini-cli' || !input.apiKey) {
        return invokeGeminiCli(prompt);
    }
    return invokeGeminiRest(prompt, input.apiKey);
}

async function parseReferenceAiResponse<T>(raw: string, input: InvokeReferenceAiInput): Promise<T> {
    try {
        return parseAiJson<T>(raw);
    } catch (parseError) {
        const repairPrompt = buildRepairPrompt(raw);
        try {
            const repairedRaw = input.provider === 'gemini-cli' || !input.apiKey
                ? await invokeGeminiCli(repairPrompt)
                : await invokeGeminiRest(repairPrompt, input.apiKey);
            return parseAiJson<T>(repairedRaw);
        } catch {
            throw parseError;
        }
    }
}

export async function runReferenceCorrectionWithAi(input: InvokeReferenceAiInput): Promise<ReferenceAiCorrectionResult> {
    const raw = await invokeReferenceAi(input);
    const parsed = await parseReferenceAiResponse<{ explanation?: string; updates?: ReferenceAiUpdate[] }>(raw, input);
    const updates = Array.isArray(parsed.updates)
        ? parsed.updates.filter(update => Number.isInteger(update?.blockIndex) && typeof update?.newText === 'string')
        : [];

    let modifiedBlocks = 0;
    const updatedBlocks = input.blocks.map((block, index) => {
        const update = updates.find(item => item.blockIndex === index);
        if (!update) return block;
        if (block?.type !== 'Reference') return block;

        const nextText = update.newText;
        const nextMetadata = update.metadata && typeof update.metadata === 'object'
            ? {
                ...(block.metadata ?? {}),
                ...update.metadata,
                author: normalizeReferenceAuthorMetadata(String((update.metadata as Record<string, unknown>).author ?? (block.metadata ?? {}).author ?? '')),
            }
            : block.metadata;

        const changed = nextText !== block.text || JSON.stringify(nextMetadata ?? {}) !== JSON.stringify(block.metadata ?? {});
        if (!changed) return block;

        modifiedBlocks += 1;
        return { ...block, text: nextText, metadata: nextMetadata };
    });

    return {
        blocks: updatedBlocks,
        explanation: parsed.explanation?.trim() || (modifiedBlocks > 0
            ? `La IA corrigió ${modifiedBlocks} referencia${modifiedBlocks === 1 ? '' : 's'} según APA 7.`
            : 'La IA revisó las referencias y no detectó cambios seguros para aplicar.'),
        modifiedBlocks,
        updates,
    };
}
