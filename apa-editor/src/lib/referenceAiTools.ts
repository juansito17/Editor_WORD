import fs from 'node:fs';
import { jsonrepair } from 'jsonrepair';
import type { GeminiRestModelId, ZaiModelId } from '@/lib/llm/types';
import { findSkill } from './skills';
import { auditInTextCitations } from './citationCorrection';
import { requiresReferenceReview } from './referenceReview';
import { createProvider } from '@/lib/llm/factory';

export const GEMINI_MODEL_OPTIONS: GeminiRestModelId[] = [
    'gemini-3-flash-preview',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-3-pro-preview',
    'gemini-3.1-pro-preview',
    'gemini-3.1-flash-lite-preview',
];


type InvokeReferenceAiInput = {
    blocks: any[];
    provider?: string;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    copilotReasoningEffort?: string;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    userMessage?: string;
    lookupContext?: string;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    zaiModels?: ZaiModelId[];
    codexToken?: string;
    codexModel?: string;
    codexReasoningEffort?: string;
    codexTextVerbosity?: string;
    codexNativeWebSearchEnabled?: boolean;
    codexNativeWebSearchMode?: 'cached' | 'live';
    codexNativeWebSearchAllowedDomains?: string[];
    codexNativeWebSearchContextSize?: 'low' | 'medium' | 'high';
    ollamaBaseUrl?: string;
    ollamaModelId?: string;
    deepseekModel?: string;
    disableEnrichment?: boolean;
    signal?: AbortSignal;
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

function getOriginalBlockIndex(block: any, fallbackIndex: number): number {
    return typeof block?.originalIndex === 'number' ? block.originalIndex : fallbackIndex;
}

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

function normalizeReferenceTextOutput(text?: string): string | undefined {
    if (!text) return text;

    const yearMatch = text.match(/\(\s*(?:n\.d\.|\d{4}[a-z]?)\s*\)/i);
    if (!yearMatch || yearMatch.index === undefined) {
        return text.replace(/\s+/g, ' ').trim();
    }

    const authorSegment = text.slice(0, yearMatch.index)
        .replace(/,\s*y\s+/gi, ', & ')
        .replace(/,\s*and\s+/gi, ', & ')
        .replace(/\s*&\s*/g, ' & ')
        .replace(/\s+/g, ' ')
        .trimEnd();
    const remainder = text.slice(yearMatch.index).replace(/\s+/g, ' ').trimStart();

    return `${authorSegment} ${remainder}`.trim();
}

function buildReferenceContext(blocks: any[]) {
    const title = blocks.find(block => ['TitlePage', 'Title', 'Heading1'].includes(block?.type));
    const introParagraphs = blocks
        .filter(block => block?.type === 'Paragraph' && typeof block?.text === 'string')
        .slice(0, 3)
        .map((block, index) => ({ blockIndex: getOriginalBlockIndex(block, index), text: block.text }));
    // Incluir TODAS las referencias (no solo las que tienen flags de revisión)
    // para que la IA pueda verificar formato APA 7 en cada una.
    const references = blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => block?.type === 'Reference')
        .map(({ block, index }) => ({
            blockIndex: getOriginalBlockIndex(block, index),
            text: String(block.text ?? ''),
            needsReview: requiresReferenceReview({ ...(block?.metadata ?? {}), text: block.text }),
            // Solo campos necesarios para la corrección — omitir metadata voluminosa
            metadata: block?.metadata && typeof block.metadata === 'object' ? {
                type: block.metadata.type,
                author: block.metadata.author,
                year: block.metadata.year,
                title: block.metadata.title,
                publisher: block.metadata.publisher,
                journal: block.metadata.journal,
                url: block.metadata.url,
                doi: block.metadata.doi,
                volume: block.metadata.volume,
            } : undefined,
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

function buildReferenceCorrectionPrompt(blocks: any[], userMessage?: string, lookupContext?: string, disableEnrichment: boolean = false): string {
    const context = buildReferenceContext(blocks);
    const skill = findSkill('internal_reference_corrector');
    const semanticValidationInstructions = [
        'Cuando el contexto externo incluya contenido recuperado de URLs o resultados web, úsalo para validar semánticamente la referencia: comprueba si el enlace realmente corresponde al autor, título, año, tema o documento que se cita.',
        'REGLA CRÍTICA DE VALIDACIÓN SEMÁNTICA: que una URL abra o responda NO significa que la referencia sea correcta. Solo considera validado el destino si el contenido leído coincide con la obra citada.',
        'Si el destino es una portada genérica, categoría, índice, archivo, home, página comercial agregadora o un documento distinto del citado, trátalo como desajuste semántico y no como referencia correcta.',
        'No afirmes coincidencia entre referencia y URL si el contexto externo no aporta contenido suficiente para sostenerla.',
        'Fix #5 — VALIDACIÓN DE DATOS ESPECÍFICOS: Si una referencia cita una cifra concreta (ej. ticket promedio de $212.373 COP, "67.9% de las empresas"), y el contenido recuperado de la URL NO menciona esa cifra, NO des la referencia por validada. Reporta la discrepancia en la explicación. Solo considera el dato verificado si aparece explícitamente en el contenido leído.',
        'Fix #5 — Si el contenido recuperado es genérico (home, categoría, listado) y no contiene los datos citados, indica en la explicación que la fuente no pudo ser validada semánticamente.',
    ].join('\n');

    const fallbackInstructions = [
        'Eres un editor experto en referencias APA 7.',
        'REGLA MÁS IMPORTANTE: Debes revisar TODAS las referencias proporcionadas en el contexto. Para cada una, verifica formato APA 7 completo: puntuación, cursivas, sentence case, orden de elementos, metadatos, conectores entre autores, y consistencia texto/metadata. Si una referencia ya está correcta, no generes update para ella, pero DEBES haberla revisado. Las referencias marcadas needsReview=true son prioritarias.',
        'Debes corregir la lista final de referencias del documento usando APA 7.',
        'Corrige puntuación, orden de elementos, uso de cursivas, capitalización, metadatos y consistencia entre texto y metadata.',
        'Regla crítica: si metadata.author contiene varios autores personales, devuélvelo en forma canónica para procesamiento interno, por ejemplo "Laudon, K. C., Traver, C. G."; no uses "y" ni "&" dentro de metadata.author.',
        'No toques bloques que no sean Reference.',
        'No elimines ni vacíes referencias que todavía estén citadas en el texto del documento.',
        'No inventes URLs, DOIs, autores ni años que no estén sustentados por el propio bloque o sus metadatos.',
        'Si un bloque ya contiene una URL o DOI visible/válido, consérvalo por defecto. Solo sustitúyelo si el usuario pidió explícitamente cambiarlo o si el contexto externo verificado aporta una URL/DOI exacto para esa misma fuente.',
        'Fix #6 — URL DUPLICADA EN MISMA REFERENCIA: Si una referencia contiene la misma URL apareciendo dos veces (con o sin variaciones menores de espaciado, guiones o capitalización), elimina la segunda ocurrencia y conserva solo la URL canónica correcta al final de la referencia. Ejemplo de error: "...El Colombiano. https://elcolombiano.com/nota-DD 18441130. https://elcolombiano.com/nota-DD18441130" → Corrección: "...El Colombiano. https://elcolombiano.com/nota-DD18441130". Además, corrige cualquier espacio interno dentro de una URL que la rompa (ej. "nota-DD 18441130" → "nota-DD18441130").',
        'Fix #5 — CITAS CON AÑO AMBIGUO: Si una misma fuente (misma organización/autor) aparece en dos referencias con distinto año (ej. CCCE 2024 y CCCE 2025), y el contenido leído de las URLs NO permite determinar a qué año corresponde un dato específico, conserva el año de cada referencia pero indica la ambigüedad en la explicación. No unifiques ni cambies el año sin evidencia del contenido.',
        'EXCEPCIÓN CRÍTICA PARA URLs SOLITARIAS: Si el texto del bloque es casi exclusivamente una URL (ej. https://who.int/news/...) DEBES construir una cita APA 7 de página web. Para ello, APLICA INFERENCIA LÓGICA LOCAL: extrae el nombre de la organización a partir del dominio (ej. who.int -> World Health Organization) y extrae el título a partir del final de la ruta de la URL. Pon el año como (s.f.) si no es evidente. ¡ESTO ES OBLIGATORIO Y NO SE CONSIDERA "INVENTAR DATOS"! Jamás devuelvas la URL cruda sin intentar esta inferencia.',
        'Títulos de artículos, capítulos y libros en sentence case (solo primera palabra y nombres propios en mayúscula). Los nombres de revistas sí van en Title Case.',
        'DOIs siempre como URL completa: https://doi.org/10.xxxx/xxxxx. Nunca como "doi: 10.xxx" ni otro formato abreviado.',
        'Ordena la lista de referencias alfabéticamente por apellido del primer autor. Si coincide autor, ordena por año (más antiguo primero). Si coinciden autor y año, ordena por título.',
    ].join('\n');

    let instructions = [skill?.body ?? fallbackInstructions, semanticValidationInstructions].filter(Boolean).join('\n');

    if (disableEnrichment) {
        instructions = `🚫 AVISO CRÍTICO MODO OFFLINE: El enriquecimiento externo (búsqueda web/DOI) está totalmente DESHABILITADO.
Tu deber OBLIGATORIO es reconstruir CUALQUIER URL SOLITARIA (bare URLs) al formato APA 7 usando deducción lógica.

REGLAS DE MODO OFFLINE:
1. Si el texto del bloque es casi exclusivamente una URL (ej. "https://aws.amazon.com/es/s3/" o "Fuente: https://..."), NO LO IGNORES y NO digas que ya está bien.
2. Infiere el nombre de la organización (ej. aws.amazon.com -> Amazon Web Services).
3. Infiere el título de la página (ej. final de la ruta -> S3).
4. Aplica el año (s.f.) si no es evidente.
5. DEBES generar una actualización (en 'updates') transformando la URL en algo como: "Amazon Web Services. (s.f.). *S3*. https://aws.amazon.com/es/s3/".
¡SI DEJAS LAS URLs CRUDAS INTACTAS O DEVUELVES UPDATES VACÍOS, ESTARÁS FALLANDO TU INSTRUCCIÓN PRINCIPAL!

${instructions}`;
    }

    return [
        instructions,
        userMessage ? `Solicitud del usuario: ${userMessage}` : '',
        lookupContext ? `Contexto externo verificado y contenido recuperado:\n${lookupContext}` : '',
        'Contexto del documento:',
        JSON.stringify(context),
    ].filter(Boolean).join('\n\n');
}

const REFERENCE_SYSTEM_PROMPT = 'Eres un asistente experto en APA 7. Debes devolver exclusivamente JSON válido.';

async function invokeReferenceAi(input: InvokeReferenceAiInput): Promise<string> {
    const prompt = buildReferenceCorrectionPrompt(input.blocks, input.userMessage, input.lookupContext, input.disableEnrichment);
    const llm = createProvider({ type: input.provider, apiKey: input.apiKey, githubToken: input.githubToken, copilotModel: input.copilotModel, copilotReasoningEffort: input.copilotReasoningEffort, fallbackModels: input.fallbackModels, cliFallbackToApiEnabled: input.cliFallbackToApiEnabled, claudeCodePath: input.claudeCodePath, claudeCodeModel: input.claudeCodeModel, zaiModels: input.zaiModels, codexToken: input.codexToken, codexModel: input.codexModel, codexReasoningEffort: input.codexReasoningEffort, codexTextVerbosity: input.codexTextVerbosity, codexNativeWebSearchEnabled: input.codexNativeWebSearchEnabled, codexNativeWebSearchMode: input.codexNativeWebSearchMode, codexNativeWebSearchAllowedDomains: input.codexNativeWebSearchAllowedDomains, codexNativeWebSearchContextSize: input.codexNativeWebSearchContextSize, ollamaBaseUrl: input.ollamaBaseUrl, ollamaModelId: input.ollamaModelId, deepseekModel: input.deepseekModel });
    return llm.complete(REFERENCE_SYSTEM_PROMPT, [{ role: 'user', content: prompt }], { signal: input.signal });
}

async function parseReferenceAiResponse<T>(raw: string, input: InvokeReferenceAiInput): Promise<T> {
    try {
        return parseAiJson<T>(raw);
    } catch (parseError) {
        const repairPrompt = buildRepairPrompt(raw);
        try {
            const llm = createProvider({ type: input.provider, apiKey: input.apiKey, githubToken: input.githubToken, copilotModel: input.copilotModel, copilotReasoningEffort: input.copilotReasoningEffort, fallbackModels: input.fallbackModels, cliFallbackToApiEnabled: input.cliFallbackToApiEnabled, claudeCodePath: input.claudeCodePath, claudeCodeModel: input.claudeCodeModel, zaiModels: input.zaiModels, codexToken: input.codexToken, codexModel: input.codexModel, codexReasoningEffort: input.codexReasoningEffort, codexTextVerbosity: input.codexTextVerbosity, codexNativeWebSearchEnabled: input.codexNativeWebSearchEnabled, codexNativeWebSearchMode: input.codexNativeWebSearchMode, codexNativeWebSearchAllowedDomains: input.codexNativeWebSearchAllowedDomains, codexNativeWebSearchContextSize: input.codexNativeWebSearchContextSize, ollamaBaseUrl: input.ollamaBaseUrl, ollamaModelId: input.ollamaModelId, deepseekModel: input.deepseekModel });
            const repairedRaw = await llm.complete(REFERENCE_SYSTEM_PROMPT, [{ role: 'user', content: repairPrompt }], { signal: input.signal });
            return parseAiJson<T>(repairedRaw);
        } catch {
            throw parseError;
        }
    }
}

/** Returns true if a block looks like a bare reference entry (just a URL or reference-like text). */
function isBareReferenceCandidate(block: any): boolean {
    const text = String(block?.text ?? '').trim();
    if (!text || text.length < 5) return false;

    // contains a URL
    const hasUrl = /(https?:\/\/|www\.)\S+/i.test(text);
    if (!hasUrl) return false;

    // If it's short and has a URL, it's likely a candidate unless it already looks like a full reference
    const isShort = text.length < 300;
    const hasYearPattern = /\(\d{4}[a-z]?\)/.test(text);

    // Bare URL (exactly)
    if (/^https?:\/\/\S+$/.test(text)) return true;

    // Starts with URL or phrases like "Fuente:" or "Source:" and is short
    const isReferenceLikePrompt = /^(fuente|source|enlace|url|link|recuperado|disponible)[:\s]/i.test(text);
    if (isShort && (isReferenceLikePrompt || !hasYearPattern)) return true;

    return false;
}

function buildCompactReferenceReviewBlocks(blocks: any[]): any[] {
    const compacted: any[] = [];
    const seenIndices = new Set<number>();

    const pushBlock = (block: any, index: number) => {
        const originalIndex = getOriginalBlockIndex(block, index);
        if (seenIndices.has(originalIndex)) return;
        seenIndices.add(originalIndex);
        compacted.push({ ...block, originalIndex });
    };

    const titleIndex = blocks.findIndex(block => ['TitlePage', 'Title', 'Heading1'].includes(block?.type));
    if (titleIndex !== -1) {
        pushBlock(blocks[titleIndex], titleIndex);
    }

    let introCount = 0;
    blocks.forEach((block, index) => {
        if (introCount >= 3) return;
        if (block?.type !== 'Paragraph' || typeof block?.text !== 'string') return;
        pushBlock(block, index);
        introCount += 1;
    });

    blocks.forEach((block, index) => {
        if (block?.type === 'Reference' || isBareReferenceCandidate(block)) {
            pushBlock(block, index);
        }
    });

    return compacted;
}

export async function runReferenceCorrectionWithAi(input: InvokeReferenceAiInput): Promise<ReferenceAiCorrectionResult> {
    // Include ALL Reference-type blocks (not just flagged ones) so the AI reviews format APA 7
    // on every reference, plus Paragraph/ListItem blocks that look like bare URL references.
    const referencesNeedingReview = input.blocks.filter(b => {
        if (b?.type === 'Reference') return true;
        if ((b?.type === 'Paragraph' || b?.type === 'ListItem') && isBareReferenceCandidate(b)) return true;
        return false;
    });

    try {
        fs.writeFileSync('c:\\Users\\juanu\\Downloads\\Editor_WORD\\apa-editor\\DEBUG_BLOCKS.json', JSON.stringify({ inputBlocks: input.blocks, referencesNeedingReview }, null, 2));
    } catch { /* ignore */ }

    if (referencesNeedingReview.length === 0) {
        return { blocks: input.blocks, explanation: 'No se encontraron bloques de tipo Reference en el documento. Las referencias pueden estar guardadas como párrafos. Intenta reescribir o resubir el documento para que el parser las detecte.', modifiedBlocks: 0, updates: [] };
    }

    const compactBlocks = buildCompactReferenceReviewBlocks(input.blocks);

    // Temporarily promote bare URL Paragraph and ListItem blocks to Reference type so the AI processes them.
    // This keeps the model context small while preserving original block indices for updates.
    const blocksForAi = compactBlocks.map((b, index) => {
        if ((b?.type === 'Paragraph' || b?.type === 'ListItem') && isBareReferenceCandidate(b)) {
            return { ...b, originalIndex: getOriginalBlockIndex(b, index), type: 'Reference', metadata: b.metadata ?? {} };
        }
        return { ...b, originalIndex: getOriginalBlockIndex(b, index) };
    });
    const augmentedInput = { ...input, blocks: blocksForAi };

    const raw = await invokeReferenceAi(augmentedInput);
    const parsed = await parseReferenceAiResponse<{ explanation?: string; updates?: ReferenceAiUpdate[] }>(raw, augmentedInput);
    let skippedDestructiveUpdates = 0;
    const rawUpdates = Array.isArray(parsed.updates)
        ? parsed.updates.filter(update => {
            if (!Number.isInteger(update?.blockIndex) || typeof update?.newText !== 'string') return false;
            const original = input.blocks[update.blockIndex];
            if (String(original?.text ?? '').trim() && !update.newText.trim()) {
                skippedDestructiveUpdates += 1;
                return false;
            }
            return true;
        })
        : [];

    // Fallback automatizado: Si el modelo falló en retornar un update para una URL solitaria (muy común en modelos conservadores como Codex), forzar la corrección en servidor.
    const updates = [...rawUpdates];
    if (input.disableEnrichment) {
        for (const block of blocksForAi) {
            const index = getOriginalBlockIndex(block, -1);
            if (!updates.some(u => u.blockIndex === index) && isBareReferenceCandidate(block)) {
                const text = String(block.text ?? '').trim();
                const urlMatch = text.match(/(https?:\/\/|www\.)[^\s,;]+/i);
                if (urlMatch) {
                    const url = urlMatch[0];
                    let siteName = 'Sitio Web';
                    let title = 'Documento en línea';
                    try {
                        const parsedUrl = new URL(url.startsWith('www.') ? `https://${url}` : url);
                        siteName = parsedUrl.hostname.replace(/^www\./, '').split('.')[0];
                        siteName = siteName.charAt(0).toUpperCase() + siteName.slice(1);
                        const pathParts = parsedUrl.pathname.split('/').filter(Boolean);
                        if (pathParts.length > 0) {
                            title = pathParts[pathParts.length - 1].replace(/[-_]/g, ' ');
                            title = title.charAt(0).toUpperCase() + title.slice(1);
                        }
                    } catch { /* ignorar fail de URL nativo */ }
                    updates.push({
                        blockIndex: index,
                        newText: `${siteName}. (s.f.). *${title}*. ${url}`,
                        metadata: { type: 'website', author: siteName, year: 's.f.', title, url },
                        reason: 'Reconstrucción local automática (fallback) aplicada por el motor interno.'
                    });
                }
            }
        }
    }

    let modifiedBlocks = 0;
    const updatedBlocks = input.blocks.map((block, index) => {
        const update = updates.find(item => item.blockIndex === index);
        const requiresTextRender = block?.type === 'Reference' && (!block.text || block.text.trim().length === 0);

        if (!update && !requiresTextRender) return block;
        if (!update && block?.type !== 'Reference' && !isBareReferenceCandidate(block)) return block;

        let nextText = update ? (normalizeReferenceTextOutput(update.newText) ?? update.newText) : block.text;
        const nextMetadata = update && update.metadata && typeof update.metadata === 'object'
            ? {
                ...(block.metadata ?? {}),
                ...update.metadata,
                author: normalizeReferenceAuthorMetadata(String((update.metadata as Record<string, unknown>).author ?? (block.metadata ?? {}).author ?? '')),
            }
            : block.metadata;

        // Auto-rebuild valid APA 7 text from metadata if missing (e.g. lost in previous session)
        if ((!nextText || nextText.trim().length === 0) && nextMetadata) {
            const m = nextMetadata as any;
            if (m.author || m.title || m.year) {
                const authorStr = m.author ? `${m.author}. ` : '';
                const yearStr = m.year ? `(${m.year}). ` : '(s.f.). ';
                const titleStr = m.title ? `${m.type === 'Book' || m.type === 'book' ? `*${m.title}*` : m.title}. ` : '';
                const urlStr = m.url ? `${m.url}` : '';
                nextText = `${authorStr}${yearStr}${titleStr}${urlStr}`.trim();
            }
        }

        const changed = nextText !== block.text || JSON.stringify(nextMetadata ?? {}) !== JSON.stringify(block.metadata ?? {}) || block.type !== 'Reference';
        if (!changed) return block;


        modifiedBlocks += 1;
        // Promote to Reference if it wasn't already
        return { ...block, type: 'Reference', text: nextText, metadata: nextMetadata };
    });


    if (modifiedBlocks > 0) {
        const beforeAudit = auditInTextCitations(input.blocks);
        const afterAudit = auditInTextCitations(updatedBlocks);

        const orphanedCitationsIncreased = afterAudit.unmatchedCitations > beforeAudit.unmatchedCitations;
        if (orphanedCitationsIncreased) {
            // En lugar de rollback total, aplicamos los cambios con advertencia.
            // El rollback descartaba correcciones legítimas (ej. renombrar autor, corregir año)
            // que por naturaleza desajustan el match exacto con citas en el texto.
            const newOrphans = afterAudit.unmatchedCitations - beforeAudit.unmatchedCitations;
            const warningNote = `⚠️ Aviso: ${newOrphans} cita${newOrphans === 1 ? '' : 's'} en el texto quedaron sin correspondencia exacta. Puede requerir actualizar las citas intratextuales.`;
            return {
                blocks: updatedBlocks,
                explanation: `${parsed.explanation?.trim() || `La IA corrigió ${modifiedBlocks} referencia${modifiedBlocks === 1 ? '' : 's'} según APA 7.`} ${warningNote}`,
                modifiedBlocks,
                updates,
            };
        }
    }


    return {
        blocks: updatedBlocks,
        explanation: skippedDestructiveUpdates > 0 && modifiedBlocks === 0
            ? `rollback conservador: se ignoraron ${skippedDestructiveUpdates} actualizacion${skippedDestructiveUpdates === 1 ? '' : 'es'} de referencias porque habrian dejado bloques vacios o destruido evidencia bibliografica.`
            : parsed.explanation?.trim() || (modifiedBlocks > 0
                ? `La IA corrigió ${modifiedBlocks} referencia${modifiedBlocks === 1 ? '' : 's'} según APA 7.`
                : 'La IA revisó las referencias y no detectó cambios seguros para aplicar.'),
        modifiedBlocks,
        updates,
    };
}
