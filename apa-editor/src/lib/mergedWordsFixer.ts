/**
 * mergedWordsFixer.ts — Corrige palabras pegadas (merged words) usando OpenAI Codex.
 *
 * El modelo recibe el texto de uno o más bloques y devuelve el texto corregido
 * con los espacios faltantes insertados, sin modificar el resto del contenido.
 */

import { createProvider, type LLMProviderConfig } from '@/lib/llm/factory';
import type { LLMProvider } from '@/lib/llm/types';

const MERGED_WORDS_SYSTEM_PROMPT = [
    'Eres un corrector ortográfico experto en español. Tu ÚNICA tarea es encontrar y corregir',
    'palabras que están PEGADAS (sin espacio entre ellas) por errores de OCR, copy-paste o',
    'formateo automático.',
    '',
    'REGLAS ESTRICTAS:',
    '1. SOLO inserta espacios donde claramente faltan entre palabras separadas.',
    '2. NO cambies el significado, puntuación, mayúsculas, ni formato del texto.',
    '3. NO corrijas ortografía, gramática ni estilo — SOLO palabras pegadas.',
    '4. NO modifiques URLs, DOIs, códigos, ni identificadores técnicos.',
    '5. NUNCA juntas palabras que ya están correctamente separadas.',
    '6. Si el texto ya está correcto, devuélvelo IDÉNTICO.',
    '',
    'Ejemplos de correcciones:',
    '- "enel estudio" → "en el estudio"',
    '- "paraque los" → "para que los"',
    '- "sinembargo el" → "sin embargo el"',
    '- "lacomunicaciónasertiva" → "la comunicación asertiva"',
    '- "comomediador" → "como mediador"',
    '- "deAcuerdo" → "de Acuerdo"',
    '- "delos estudiantes" → "de los estudiantes"',
    '- "enun contexto" → "en un contexto"',
    '',
    'RESPONDE EXCLUSIVAMENTE con un objeto JSON válido con esta estructura:',
    '{',
    '  "blocks": [',
    '    {',
    '      "blockIndex": <número>,',
    '      "originalText": "<primeros 100 chars del texto original>",',
    '      "correctedText": "<texto completo corregido>",',
    '      "changes": [',
    '        { "before": "<palabras pegadas>", "after": "<palabras separadas>" }',
    '      ]',
    '    }',
    '  ]',
    '}',
    '',
    'Si no hay cambios en un bloque, igual inclúyelo con changes: [] y correctedText igual al original.',
    'Si no hay cambios en NINGÚN bloque, devuelve blocks: [].',
].join('\n');

export interface MergedWordsBlockFix {
    blockIndex: number;
    originalText: string;
    correctedText: string;
    changes: Array<{ before: string; after: string }>;
}

export interface MergedWordsFixResult {
    blocks: MergedWordsBlockFix[];
    explanation: string;
}

function buildMergedWordsPrompt(
    blocks: Array<{ index: number; type: string; text: string }>,
): string {
    const blocksJson = blocks.map(b => ({
        blockIndex: b.index,
        type: b.type,
        text: b.text,
    }));

    return [
        'Corrige las PALABRAS PEGADAS (sin espacios) en los siguientes bloques de texto.',
        'SOLO inserta espacios donde claramente faltan. NO hagas otros cambios.',
        '',
        'Bloques a revisar:',
        JSON.stringify(blocksJson, null, 2),
        '',
        'Devuelve el JSON con los bloques corregidos. Si un bloque no necesita cambios,',
        'inclúyelo igual con changes: []. Si ningún bloque necesita cambios, devuelve blocks: [].',
    ].join('\n');
}

function parseMergedWordsResponse(raw: string): MergedWordsFixResult {
    // Extract JSON from the response
    const jsonStart = raw.indexOf('{');
    const jsonEnd = raw.lastIndexOf('}');
    if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
        throw new Error('No se encontró JSON en la respuesta del modelo');
    }

    const jsonStr = raw.slice(jsonStart, jsonEnd + 1);
    let parsed: any;
    try {
        parsed = JSON.parse(jsonStr);
    } catch (err) {
        throw new Error(`JSON inválido en respuesta: ${(err as Error).message}`);
    }

    if (!parsed || !Array.isArray(parsed.blocks)) {
        throw new Error('Respuesta sin array "blocks"');
    }

    const blocks: MergedWordsBlockFix[] = [];
    for (const item of parsed.blocks) {
        if (typeof item.blockIndex !== 'number') continue;
        if (typeof item.correctedText !== 'string') continue;
        blocks.push({
            blockIndex: item.blockIndex,
            originalText: typeof item.originalText === 'string' ? item.originalText : '',
            correctedText: item.correctedText,
            changes: Array.isArray(item.changes) ? item.changes.filter(
                (c: any) => typeof c?.before === 'string' && typeof c?.after === 'string',
            ) : [],
        });
    }

    return {
        blocks,
        explanation: typeof parsed.explanation === 'string' ? parsed.explanation : '',
    };
}

export async function fixMergedWordsWithCodex(params: {
    blocks: Array<{ index: number; type: string; text: string }>;
    providerConfig: LLMProviderConfig;
    signal?: AbortSignal;
}): Promise<MergedWordsFixResult> {
    const { blocks, providerConfig, signal } = params;

    const prompt = buildMergedWordsPrompt(blocks);

    const codexConfig: LLMProviderConfig = {
        ...providerConfig,
        type: 'openai-codex',
        codexTextVerbosity: providerConfig.codexTextVerbosity ?? 'low',
        codexReasoningEffort: providerConfig.codexReasoningEffort ?? 'low',
        codexNativeWebSearchEnabled: false,
    };
    const llm: LLMProvider = createProvider(codexConfig);

    const raw = await llm.complete(
        MERGED_WORDS_SYSTEM_PROMPT,
        [{ role: 'user', content: prompt }],
        { signal: signal ?? AbortSignal.timeout(60_000) },
    );

    return parseMergedWordsResponse(raw);
}
