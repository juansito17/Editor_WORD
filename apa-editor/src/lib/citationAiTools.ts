import { jsonrepair } from 'jsonrepair';
import type { GeminiRestModelId, ZaiModelId, ProviderAccessConfig } from '@/lib/llm/types';
import { findSkill } from '@/lib/skills';
import { createProvider } from '@/lib/llm/factory';
import { providerAccessConfig } from '@/lib/llm/modelSelection';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';
import { GEMINI_REST_MODEL_OPTIONS } from '@/lib/llm/modelCatalog';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';
import { resolveCitationPresentation } from '@/lib/modelPresentation';

export const GEMINI_MODEL_OPTIONS: GeminiRestModelId[] = [...GEMINI_REST_MODEL_OPTIONS];

type CitationToolMode = 'correct' | 'audit';

type CitationTextBlock = {
    blockIndex: number;
    type: string;
    text: string;
    editable: boolean;
    supplementalText?: Array<{ path: string; text: string }>;
    citationPresentation: ReturnType<typeof resolveCitationPresentation>;
};

type CitationReferenceBlock = {
    blockIndex: number;
    text: string;
    metadata?: Record<string, unknown>;
};

type CitationAiUpdate = {
    blockIndex: number;
    newText: string;
    reason?: string;
};

export type CitationAiCorrectionResult = {
    blocks: any[];
    explanation: string;
    modifiedBlocks: number;
    updates: CitationAiUpdate[];
};

export type CitationAiIssue = {
    citationText: string;
    reason: string;
    blockIndex: number;
    blockType: string;
    suggestedReference?: string;
};

export type CitationAiAuditResult = {
    explanation: string;
    totalCitationsReviewed: number;
    unmatchedCitations: number;
    issues: CitationAiIssue[];
};

function countNetModifiedBlocks(previousBlocks: any[], nextBlocks: any[]): number {
    return nextBlocks.reduce((count, block, index) => {
        const previous = previousBlocks[index];
        return JSON.stringify(block ?? null) === JSON.stringify(previous ?? null) ? count : count + 1;
    }, 0);
}

type ApaCitationPart = {
    authorKey: string;
    year: string;
    suffix: string;
};

function normalizeApaCitationAuthor(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase();
}

function extractApaCitationParts(text: string): ApaCitationPart[] {
    const parts: ApaCitationPart[] = [];
    const parentheticalRe = /\(([^()]*)\)/g;
    let parenthetical: RegExpExecArray | null;

    while ((parenthetical = parentheticalRe.exec(text)) !== null) {
        for (const rawPart of parenthetical[1].split(';')) {
            const match = rawPart.trim().match(/^(.+?),\s*(\d{4})([a-z])?\b/i);
            if (!match) continue;

            const authorKey = normalizeApaCitationAuthor(match[1]);
            if (!authorKey) continue;
            parts.push({
                authorKey,
                year: match[2],
                suffix: (match[3] ?? '').toLowerCase(),
            });
        }
    }

    return parts;
}

/**
 * AI citation updates are allowed to improve spacing and author formatting,
 * but they must never erase APA's disambiguating year suffixes. Returning
 * true causes the whole unsafe block update to be discarded; the local pass
 * has already produced the safe baseline for that block.
 */
function removesApaYearSuffix(previousText: string, nextText: string): boolean {
    const previousParts = extractApaCitationParts(previousText).filter(part => part.suffix);
    if (previousParts.length === 0) return false;

    const nextParts = extractApaCitationParts(nextText);
    return previousParts.some(previousPart => {
        const sameCitation = nextParts.filter(part =>
            part.authorKey === previousPart.authorKey && part.year === previousPart.year
        );
        return sameCitation.some(part => !part.suffix) && !sameCitation.some(part => part.suffix === previousPart.suffix);
    });
}

/**
 * A declared citation presentation is an explicit model contract. Citation
 * correction only returns a replacement string, so it cannot also repair
 * stale spans. Accept the replacement only when that contract remains valid;
 * an explicit empty array deliberately protects the whole literal block from
 * citation guessing or rewriting.
 */
function preservesDeclaredCitationPresentation(block: any, nextText: string): boolean {
    const presentation = resolveCitationPresentation(block);
    if (!presentation.declared) return true;
    if (presentation.citations.length === 0) return nextText === block.text;

    return presentation.citations.every(citation => {
        if (citation.start !== undefined) {
            return nextText.slice(citation.start, citation.start + citation.text.length) === citation.text;
        }
        return nextText.includes(citation.text);
    });
}

type InvokeCitationAiInput = ProviderAccessConfig & {
    blocks: any[];
    provider?: string;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    copilotReasoningEffort?: string;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    userMessage?: string;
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
    citationStyle?: CitationStyle;
    signal?: AbortSignal;
};

type InternalInvokeCitationAiInput = InvokeCitationAiInput & {
    mode: CitationToolMode;
};

const NON_CITATION_TEXT_BLOCK_TYPES = new Set([
    'TitlePage', 'HeaderImage', 'PageBreak', 'ReferenceHeading',
    'TableOfContents', 'TableOfFigures', 'TableOfTables',
    'Equation', 'chart-request',
]);
const SUPPLEMENTAL_CITATION_TEXT_BLOCK_TYPES = new Set(['Table', 'Figure']);

/**
 * Textual semantic block labels are model-defined and therefore cannot be
 * represented by a closed allow-list. Exclude only structural/generated
 * blocks and bibliography entries; every other literal `text` field is valid
 * citation-review context and can receive a literal model update.
 */
function isCitationTextBlock(block: any): boolean {
    return Boolean(block)
        && typeof block.text === 'string'
        && !isReferenceSemanticBlock(block)
        && !NON_CITATION_TEXT_BLOCK_TYPES.has(block.type);
}

function getSupplementalCitationText(block: any): Array<{ path: string; text: string }> {
    const metadata = block?.metadata && typeof block.metadata === 'object' ? block.metadata : {};
    const presentation = metadata.presentation && typeof metadata.presentation === 'object'
        ? metadata.presentation
        : {};
    const notePresentation = presentation.note && typeof presentation.note === 'object'
        ? presentation.note
        : {};
    const captionPresentation = presentation.caption && typeof presentation.caption === 'object'
        ? presentation.caption
        : {};
    const values: Array<[string, unknown]> = [
        ['metadata.note', metadata.note],
        ['metadata.caption', metadata.caption],
        ['metadata.title', metadata.title],
        ['metadata.presentation.note', typeof presentation.note === 'string' ? presentation.note : notePresentation.text],
        ['metadata.presentation.caption', typeof presentation.caption === 'string' ? presentation.caption : captionPresentation.text],
        ['metadata.presentation.caption.title', captionPresentation.title],
    ];

    if (Array.isArray(metadata.specificNotes)) {
        metadata.specificNotes.forEach((note: any, index: number) => {
            values.push([`metadata.specificNotes[${index}].text`, note?.text]);
        });
    }

    const seen = new Set<string>();
    return values.flatMap(([path, value]) => {
        if (typeof value !== 'string' || value.length === 0 || seen.has(value)) return [];
        seen.add(value);
        return [{ path, text: value }];
    });
}

const PARENTHETICAL_CITATION_RE_LOCAL = /\(([^()]*?(?:s\.f\.|n\.d\.|\d{4}\s*[a-z]?)[^()]*)\)/gi;

export function requiresCitationReview(blocks: any[]): boolean {
    const { textBlocks, references } = buildCitationContext(blocks);
    if (textBlocks.length === 0 || references.length === 0) return false;
    const allText = textBlocks.map(getCitationSearchText).filter(Boolean).join('\n');
    const matches = [...allText.matchAll(PARENTHETICAL_CITATION_RE_LOCAL)];
    if (matches.length === 0) return false;
    const badPatternRe = /\(\s*\d{4}\s*[a-z]?\s*\)|\(\s*,|\s{2,}/;
    return matches.some(m => badPatternRe.test(m[0]));
}

export function requiresCitationAudit(blocks: any[]): boolean {
    const { textBlocks, references } = buildCitationContext(blocks);
    if (textBlocks.length === 0 || references.length === 0) return false;
    const allText = textBlocks.map(getCitationSearchText).filter(Boolean).join('\n');
    return [...allText.matchAll(PARENTHETICAL_CITATION_RE_LOCAL)].length > 0;
}

function getCitationSearchText(block: CitationTextBlock): string {
    if (!block.citationPresentation.declared) {
        return [block.text, ...(block.supplementalText ?? []).map(item => item.text)].filter(Boolean).join('\n');
    }
    return block.citationPresentation.citations.map(citation => citation.text).join('\n');
}

function buildCitationContext(blocks: any[]): { textBlocks: CitationTextBlock[]; references: CitationReferenceBlock[] } {
    const textBlocks = blocks
        .flatMap((block, index) => {
            const editable = isCitationTextBlock(block);
            const supplementalText = SUPPLEMENTAL_CITATION_TEXT_BLOCK_TYPES.has(block?.type)
                ? getSupplementalCitationText(block)
                : [];
            if (!editable && supplementalText.length === 0) return [];
            return [{
                blockIndex: index,
                type: String(block.type),
                text: editable ? String(block.text) : '',
                editable,
                ...(supplementalText.length > 0 ? { supplementalText } : {}),
                citationPresentation: resolveCitationPresentation(block),
            }];
        });

    const references = blocks
        .map((block, index) => ({ block, index }))
        .filter(({ block }) => isReferenceSemanticBlock(block))
        .map(({ block, index }) => ({
            blockIndex: index,
            text: String(block.text ?? ''),
            metadata: block?.metadata && typeof block.metadata === 'object' ? block.metadata : undefined,
        }));

    return { textBlocks, references };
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
        throw new Error('La IA no devolvió un objeto JSON válido para la revisión de citas.');
    }
    return cleaned.slice(start, end + 1);
}

function parseAiJson<T>(raw: string): T {
    return JSON.parse(jsonrepair(extractJsonObject(raw))) as T;
}

function buildExpectedJsonShape(mode: CitationToolMode): string {
    if (mode === 'correct') {
        return [
            '{',
            '  "explanation": "resumen breve en español",',
            '  "updates": [',
            '    { "blockIndex": 3, "newText": "texto corregido", "reason": "qué corregiste" }',
            '  ]',
            '}',
        ].join('\n');
    }

    return [
        '{',
        '  "explanation": "resumen breve en español",',
        '  "totalCitationsReviewed": 12,',
        '  "issues": [',
        '    {',
        '      "blockIndex": 3,',
        '      "blockType": "Paragraph",',
        '      "citationText": "(Pérez, 2024)",',
        '      "reason": "No existe una referencia final compatible",',
        '      "suggestedReference": "opcional"',
        '    }',
        '  ]',
        '}',
    ].join('\n');
}

function buildJsonRepairPrompt(mode: CitationToolMode, rawResponse: string): string {
    return [
        'Convierte la siguiente respuesta en un objeto JSON válido y nada más.',
        'No añadas comentarios, explicaciones, markdown ni bloques de código.',
        'Si faltan campos opcionales, usa arrays vacíos o valores razonables sin inventar contenido no presente.',
        'Respeta exactamente esta forma esperada:',
        buildExpectedJsonShape(mode),
        'Respuesta original a reparar:',
        rawResponse,
    ].join('\n\n');
}

function buildCorrectionPrompt(blocks: any[], userMessage?: string, citationStyle: CitationStyle = 'apa7'): string {
    const context = buildCitationContext(blocks);
    const skill = findSkill('internal_citation_corrector');
    const styleProfile = getCitationStyleProfile(citationStyle);

    const instructions = citationStyle === 'ieee' ? [
        'Eres un revisor experto en citacion IEEE.',
        'Tu tarea es revisar TODAS las citas intratextuales usando como fuente de verdad la lista final de referencias.',
        'Usa citas numericas entre corchetes: [1], [2], [3].',
        'No uses ni generes citas APA autor-fecha como (Autor, año).',
        'No modifiques la bibliografia final. Solo puedes sugerir cambios en bloques de texto.',
    ].join('\n') : (skill?.body ?? [
        'Eres un revisor experto en citación APA 7.',
        'Tu tarea es revisar TODAS las citas intratextuales usando como fuente de verdad la bibliografía final del documento.',
        'Debes contemplar casos complejos: autores corporativos, siglas, autores múltiples, et al., conectores en español e inglés, años con sufijo, citas narrativas, parentéticas y pequeños errores de puntuación.',
        'Regla crítica: para CITAS INTRATEXTUALES, devuelve por defecto formato parentético APA 7: (Autor, Año). Evita citas narrativas salvo instrucción explícita del usuario. Usa "&" para dos autores y usa "et al." desde la primera cita cuando haya tres o más autores. NUNCA apliques esta regla de abreviación de autores a los bloques TitlePage (portada).',
        'REGLA APA 7 — AUTORES CORPORATIVOS CON SIGLA: en la PRIMERA mención en el texto usa el nombre completo seguido de la sigla entre corchetes, p.ej. (Cámara Colombiana de Comercio Electrónico [CCCE], 2025). En las SIGUIENTES menciones usa solo la sigla: (CCCE, 2025). Nunca uses (CCCE [CCCE], 2025) — eso es incorrecto en APA 7.',
        'No cambies significado semántico del párrafo; solo corrige forma de citación y puntuación asociada.',
        'Si existe ambigüedad entre varias referencias posibles, conserva la cita original y reporta la ambigüedad en la explicación.',
        'No modifiques la bibliografía final. Solo puedes sugerir cambios en bloques de texto.',
        'Si una cita es ambigua y no puedes corregirla con suficiente confianza a partir de las referencias finales, déjala intacta y explícalo.',
        'No inventes referencias ni autores.',
    ].join('\n'));

    const apaSuffixProtection = [
        'REGLA INNEGOCIABLE SOBRE SUFIJOS APA: si las referencias finales distinguen obras del mismo autor y año con 2026a, 2026b, etc., las citas intratextuales deben conservar exactamente esos sufijos unidos al año.',
        'Nunca conviertas 2026a o 2026b en 2026. Si una cita sin sufijo es ambigua, déjala intacta y repórtala; no elijas arbitrariamente una de las referencias.',
    ].join('\n');

    return [
        `Estilo activo: ${styleProfile.label}\n${styleProfile.promptRules}`,
        instructions,
        apaSuffixProtection,
        userMessage ? `Solicitud del usuario: ${userMessage}` : '',
        'Contexto del documento para revisar:',
        JSON.stringify(context),
    ].filter(Boolean).join('\n\n');
}

function buildAuditPrompt(blocks: any[], userMessage?: string, citationStyle: CitationStyle = 'apa7'): string {
    const context = buildCitationContext(blocks);
    const skill = findSkill('internal_citation_auditor');
    const styleProfile = getCitationStyleProfile(citationStyle);

    const instructions = citationStyle === 'ieee' ? [
        'Eres un auditor experto en citacion IEEE.',
        'Debes inspeccionar todas las citas numericas [n] del documento y compararlas contra la lista final de referencias.',
        'Reporta citas sin referencia numerada y referencias numeradas no citadas.',
        'No inventes referencias.',
    ].join('\n') : (skill?.body ?? [
        'Eres un auditor experto en citación APA 7.',
        'Debes inspeccionar todas las citas intratextuales del documento y compararlas contra la bibliografía final.',
        'Debes contemplar casos complejos: autores corporativos, siglas, nombres institucionales largos, autores múltiples, et al., conectores en español e inglés y pequeñas variaciones de puntuación.',
        'Verifica además cumplimiento de política de estilo en CITAS INTRATEXTUALES: por defecto deben quedar en formato parentético (Autor, Año), salvo instrucción explícita del usuario para narrativa.',
        'Verifica que para tres o más autores se use "et al." desde la primera cita intratextual. Omite el bloque TitlePage de esta regla.',
        'Marca solo los casos que no tengan respaldo claro en las referencias finales o cuya correspondencia sea demasiado ambigua.',
        'No inventes referencias.',
        '',
        'REGLA CRÍTICA — DOS DIRECCIONES:',
        '1. CITAS SIN REFERENCIA (huérfanas): busca cada cita parentética del texto (Autor, Año) y verifica que exista la referencia correspondiente en la bibliografía final. Si no existe, repórtala como issue.',
        '2. REFERENCIAS SIN CITA (referencias fantasma): verifica que cada referencia de la bibliografía final aparezca citada al menos una vez en el texto. Si no aparece, repórtala como issue.',
    ].join('\n'));

    return [
        `Estilo activo: ${styleProfile.label}\n${styleProfile.promptRules}`,
        instructions,
        userMessage ? `Solicitud del usuario: ${userMessage}` : '',
        'Contexto del documento para auditar:',
        JSON.stringify(context),
    ].filter(Boolean).join('\n\n');
}

function getCitationSystemPrompt(citationStyle: CitationStyle): string {
    const styleProfile = getCitationStyleProfile(citationStyle);
    return [
        `Eres un asistente experto en ${styleProfile.promptLabel}. Debes devolver exclusivamente JSON valido.`,
        styleProfile.promptRules,
        'NOTA: Para portadas (TitlePage), usa siempre nombres en orden natural.',
    ].join('\n');
}

async function invokeCitationAi(input: InternalInvokeCitationAiInput): Promise<string> {
    const { mode, blocks, provider, apiKey, githubToken, copilotModel, copilotReasoningEffort, fallbackModels, cliFallbackToApiEnabled, userMessage, claudeCodePath, claudeCodeModel, zaiModels, codexToken, codexModel, codexReasoningEffort, codexTextVerbosity, codexNativeWebSearchEnabled, codexNativeWebSearchMode, codexNativeWebSearchAllowedDomains, codexNativeWebSearchContextSize, ollamaBaseUrl, ollamaModelId, deepseekModel, citationStyle: rawCitationStyle, signal } = input;
    const citationStyle = normalizeCitationStyle(rawCitationStyle);
    const prompt = mode === 'correct'
        ? buildCorrectionPrompt(blocks, userMessage, citationStyle)
        : buildAuditPrompt(blocks, userMessage, citationStyle);

    const llm = createProvider({ ...providerAccessConfig(input), type: provider, apiKey, githubToken, copilotModel, copilotReasoningEffort, fallbackModels, cliFallbackToApiEnabled, claudeCodePath, claudeCodeModel, zaiModels, codexToken, codexModel, codexReasoningEffort, codexTextVerbosity, codexNativeWebSearchEnabled, codexNativeWebSearchMode, codexNativeWebSearchAllowedDomains, codexNativeWebSearchContextSize, ollamaBaseUrl, ollamaModelId, deepseekModel });
    return llm.complete(getCitationSystemPrompt(citationStyle), [{ role: 'user', content: prompt }], { signal });
}

async function parseCitationAiResponse<T>(raw: string, input: InternalInvokeCitationAiInput): Promise<T> {
    try {
        return parseAiJson<T>(raw);
    } catch (parseError) {
        const repairPrompt = buildJsonRepairPrompt(input.mode, raw);
        try {
            const llm = createProvider({ ...providerAccessConfig(input), type: input.provider, apiKey: input.apiKey, githubToken: input.githubToken, copilotModel: input.copilotModel, copilotReasoningEffort: input.copilotReasoningEffort, fallbackModels: input.fallbackModels, cliFallbackToApiEnabled: input.cliFallbackToApiEnabled, claudeCodePath: input.claudeCodePath, claudeCodeModel: input.claudeCodeModel, zaiModels: input.zaiModels, codexToken: input.codexToken, codexModel: input.codexModel, codexReasoningEffort: input.codexReasoningEffort, codexTextVerbosity: input.codexTextVerbosity, codexNativeWebSearchEnabled: input.codexNativeWebSearchEnabled, codexNativeWebSearchMode: input.codexNativeWebSearchMode, codexNativeWebSearchAllowedDomains: input.codexNativeWebSearchAllowedDomains, codexNativeWebSearchContextSize: input.codexNativeWebSearchContextSize, ollamaBaseUrl: input.ollamaBaseUrl, ollamaModelId: input.ollamaModelId, deepseekModel: input.deepseekModel });
            const repairedRaw = await llm.complete(getCitationSystemPrompt(normalizeCitationStyle(input.citationStyle)), [{ role: 'user', content: repairPrompt }], { signal: input.signal });
            return parseAiJson<T>(repairedRaw);
        } catch {
            throw parseError;
        }
    }
}

export async function runCitationCorrectionWithAi(input: InvokeCitationAiInput): Promise<CitationAiCorrectionResult> {
    const citationStyle = normalizeCitationStyle(input.citationStyle);
    const internalInput: InternalInvokeCitationAiInput = { ...input, blocks: input.blocks, mode: 'correct' };
    let parsed: { explanation?: string; updates?: CitationAiUpdate[] };
    try {
        const raw = await invokeCitationAi(internalInput);
        parsed = await parseCitationAiResponse<{ explanation?: string; updates?: CitationAiUpdate[] }>(raw, internalInput);
    } catch (err: any) {
        const detail = err?.message ? ` Detalle tecnico: ${String(err.message).slice(0, 240)}` : '';
        return {
            blocks: input.blocks,
            explanation: `La revision IA de citas fallo; no se aplicaron cambios y los bloques originales permanecen intactos.${detail}`,
            modifiedBlocks: 0,
            updates: [],
        };
    }

    const candidateUpdates = Array.isArray(parsed.updates) ? parsed.updates : [];
    const safeUpdates: CitationAiUpdate[] = [];
    const seenBlockIndices = new Set<number>();
    let rejectedSuffixUpdates = 0;
    let rejectedStructuralUpdates = 0;
    let rejectedPresentationUpdates = 0;

    for (const update of candidateUpdates) {
        if (
            !Number.isInteger(update?.blockIndex)
            || update.blockIndex < 0
            || update.blockIndex >= input.blocks.length
            || typeof update?.newText !== 'string'
            || seenBlockIndices.has(update.blockIndex)
        ) {
            rejectedStructuralUpdates += 1;
            continue;
        }

        const block = input.blocks[update.blockIndex];
        if (!isCitationTextBlock(block)) {
            rejectedStructuralUpdates += 1;
            continue;
        }

        seenBlockIndices.add(update.blockIndex);
        if (citationStyle === 'apa7' && removesApaYearSuffix(block.text, update.newText)) {
            rejectedSuffixUpdates += 1;
            continue;
        }
        if (!preservesDeclaredCitationPresentation(block, update.newText)) {
            rejectedPresentationUpdates += 1;
            continue;
        }
        if (update.newText === block.text) continue;
        safeUpdates.push(update);
    }

    const updatesByBlockIndex = new Map(safeUpdates.map(update => [update.blockIndex, update]));
    const updatedBlocks = input.blocks.map((block, index) => {
        const update = updatesByBlockIndex.get(index);
        return update ? { ...block, text: update.newText } : block;
    });
    const netModifiedBlocks = countNetModifiedBlocks(input.blocks, updatedBlocks);

    return {
        blocks: updatedBlocks,
        explanation: [
            parsed.explanation?.trim() || (netModifiedBlocks > 0
                ? `La IA revisó las citas intratextuales y aplicó cambios en ${netModifiedBlocks} bloque${netModifiedBlocks === 1 ? '' : 's'}.`
                : 'La IA revisó las citas intratextuales y no detectó cambios seguros para aplicar.'),
            rejectedSuffixUpdates > 0
                ? `Se descartó ${rejectedSuffixUpdates} cambio de IA porque eliminaba un sufijo APA necesario del año.`
                : '',
            rejectedPresentationUpdates > 0
                ? `Se descartó ${rejectedPresentationUpdates} cambio de IA porque invalidaba citas declaradas explícitamente en la presentación del bloque.`
                : '',
            rejectedStructuralUpdates > 0
                ? `Se descartó ${rejectedStructuralUpdates} cambio de IA por tener un índice o bloque de destino no válido.`
                : '',
        ].filter(Boolean).join(' '),
        modifiedBlocks: netModifiedBlocks,
        updates: safeUpdates,
    };
}

export async function runCitationAuditWithAi(input: InvokeCitationAiInput): Promise<CitationAiAuditResult> {
    const internalInput: InternalInvokeCitationAiInput = { ...input, mode: 'audit' };
    const raw = await invokeCitationAi(internalInput);
    const parsed = await parseCitationAiResponse<{ explanation?: string; totalCitationsReviewed?: number; issues?: CitationAiIssue[] }>(raw, internalInput);
    const issues = Array.isArray(parsed.issues)
        ? parsed.issues.filter(issue => Number.isInteger(issue?.blockIndex) && typeof issue?.citationText === 'string' && typeof issue?.reason === 'string')
        : [];

    return {
        explanation: parsed.explanation?.trim() || (issues.length > 0
            ? `La IA detectó ${issues.length} cita${issues.length === 1 ? '' : 's'} con problemas frente a la bibliografía final.`
            : 'La IA revisó las citas intratextuales y no detectó problemas claros frente a la bibliografía final.'),
        totalCitationsReviewed: typeof parsed.totalCitationsReviewed === 'number' ? parsed.totalCitationsReviewed : 0,
        unmatchedCitations: issues.length,
        issues,
    };
}

export const citationAiPromptBuilders = {
    buildCorrectionPrompt,
    buildAuditPrompt,
};

