import { NextResponse } from 'next/server';
import { jsonrepair } from 'jsonrepair';
import { enrichReference } from '@/lib/crossrefAgent';
import { generateHash, getFromCache, setToCache } from '@/lib/cacheManager';
import { log, warn } from '@/lib/logger';
import { runCitationCorrectionWithAi } from '@/lib/citationAiTools';
import { runReferenceCorrectionWithAi } from '@/lib/referenceAiTools';
import { findSkill } from '@/lib/skills';
import type { ZaiModelId, GeminiRestModelId, ZaiEndpointId } from '@/lib/llm/types';
import { normalizeGeminiRestFallbackModels, DEFAULT_GEMINI_REST_FALLBACK_MODELS } from '@/lib/llm';
import type { AiProviderId } from '@/lib/llm';
import { buildGeminiCliOptions } from '@/lib/llm/providers/gemini-cli';
import { getCitationStyleProfile, normalizeApaPaperType, normalizeCitationStyle, type ApaPaperType, type CitationStyle } from '@/lib/citationStyle';
import { applyIeeeReferenceNumbering } from '@/lib/ieeeReferences';
import { applyApaReferenceYearSuffixes, normalizeApaLayoutBlocks, validateFormatting } from '@/lib/formatValidation';
import { normalizeSemanticBlockType } from '@/lib/semanticBlockType';
import { isSrsFormat, resolveFormatSelection } from '@/lib/documentFormat';
import { SRS_EVALUATOR_INSTRUCTIONS, SRS_STRUCTURER_INSTRUCTIONS, buildSrsStyleInstructions } from '@/lib/srsPrompts';
import { IEEE_PAPER_STRUCTURE_RULES } from '@/lib/promptFragments';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';
import { automaticAccessConfig } from '@/lib/media/selectedAccess';
import {
    CitationContractError,
    assertCitationContract,
    buildCitationCorrectionNotice,
    findChangedBlockCitationProblems,
} from '@/lib/citationContract';

// Estos bloques pueden representar contenido únicamente a través de metadata
// (por ejemplo, una portada o una imagen de encabezado con `src`).
const BLOCK_TYPES_ALLOWED_WITHOUT_TEXT = new Set([
    'TitlePage',
    'Table',
    'Figure',
    'Reference',
    'HeaderImage',
    'PageBreak',
    'AuthorNote',
    'Appendix',
    'TableOfContents',
    'TableOfFigures',
    'TableOfTables',
    'chart-request',
]);

const WORD_APA_REFERENCE_TYPES = [
    'Book',
    'BookSection',
    'JournalArticle',
    'ArticleInAPeriodical',
    'ConferenceProceedings',
    'Report',
    'SoundRecording',
    'Performance',
    'Art',
    'DocumentFromInternetSite',
    'InternetSite',
    'Film',
    'Interview',
    'Patent',
    'ElectronicSource',
    'Case',
    'Misc',
].join(', ');

const REFERENCE_TYPE_INSTRUCTIONS = `Para cada referencia declarada explícitamente por el modelo (type:"Reference" o metadata.role/semanticRole:"reference") conserva texto, tipo visual y metadata que el modelo haya decidido. Cuando necesite interoperabilidad bibliográfica con Word APA 7 / APASeventhEdition.xsl, puede elegir metadata.type entre los SourceType disponibles: ${WORD_APA_REFERENCE_TYPES}. La categoría se decide por la evidencia completa de la fuente, no por una lista de palabras, URL, puntuación o heurística del runtime. Si no puede determinarla con seguridad, conserva los datos y usa "Misc" junto con metadata.role:"reference"; Word lo exportará sin reinterpretarlo. Conserva metadata específica como conferenceName, thesisType, institution, department, medium, productionCompany, broadcaster, albumTitle, theater, court, caseNumber, reporter, patentNumber, countryRegion, distributor, version y numberVolumes solo cuando el modelo disponga de esos datos.`;

const PRESENTATION_JSON_INSTRUCTIONS = `Para toda etiqueta visible y particularidad del estilo activo, usa JSON explícito en metadata en lugar de deducir idioma por palabras: documentPresentation (global, con locale BCP-47, labels, numbering y opcionalmente word:{citationLcid:"…"}) y presentation (por bloque). Ejemplo: {"presentation":{"caption":{"label":"表","number":"auto","title":"結果","text":"表 1","tocEntry":"表 1 結果","position":"above"},"note":{"label":"注.","text":"…"}}}. Para Abstract, Appendix y listas/índices declara sus etiquetas/títulos exactos. El runtime preserva Unicode y renderiza esos valores tanto en Canvas como Word; no traduce, completa ni recorta etiquetas ausentes. Declara metadata.role:"reference-heading" para un encabezado bibliográfico, sin inferirlo por su idioma. Para una referencia metadata-only, proporciona formattedText o presentation.reference.text si su redacción debe ser literal.`;

const IEEE_STYLE_INSTRUCTIONS = [
    'El estilo bibliográfico activo es IEEE.',
    'Usa citas numéricas y conserva exactamente el literal visible decidido por el modelo.',
    'Declara cada vínculo cita-fuente con metadata.sourceId en la referencia y metadata.presentation.citations en el bloque que contiene la cita.',
    'Ordena las referencias por primera aparición de su cita; conserva al final, en su orden actual, las fuentes no citadas.',
    'No ordenes las referencias alfabéticamente ni inventes autores, títulos, fechas, DOI, URL u otros datos.',
    'Declara el encabezado bibliográfico literal con type:"ReferenceHeading" o metadata.role:"reference-heading".',
].join('\n');

const IEEE_STRUCTURER_INSTRUCTIONS = `# Editor Estructural IEEE (Actor)

Convierte el documento en un objeto JSON {"blocks":[...]} listo para el renderizador. Detecta la estructura académica real y conserva todo el contenido sustantivo, los bloques semánticos y sus campos. Los tipos habituales (TitlePage, Abstract, Heading1-Heading5, Paragraph, BlockQuote, ListItem, Table, Figure, Reference y PageBreak) no son un enum cerrado: conserva tipos personalizados seguros para JSON. No recategorices ni elimines contenido por palabras, URL, posición, puntuación o apariencia aislada.

${IEEE_PAPER_STRUCTURE_RULES}
Cuando la entrada sea texto o un Word importado sin estructura, reconoce el bloque de título (un único TitlePage), el resumen y los términos de índice (Abstract con metadata.keywords), las secciones y sus niveles, las leyendas de tabla y figura (metadata.presentation.caption en el bloque Table o Figure, no párrafos sueltos) y la lista de referencias. Conserva literalmente los números de sección que ya traiga el texto.

Cuando la entrada ya sea estructurada, conserva todos los bloques y todos sus campos, incluidos id, commentIds, metadata, presentation, sourceId y spec. Solo realiza cambios respaldados por el estilo IEEE o por la evidencia del documento. Usa metadata.role/semanticRole:"reference" para declarar explícitamente una fuente y metadata.role:"reference-heading" para su encabezado; no deduzcas esos roles mediante patrones. Para citas interoperables, usa metadata.sourceId único y metadata.presentation.citations con el texto literal y sus sourceIds.

Devuelve estrictamente un único objeto JSON con la forma {"blocks":[{"type":"...","text":"...","metadata":{}}]}. No agregues explicaciones, prólogos ni cercas Markdown.`;

const IEEE_EVALUATOR_INSTRUCTIONS = `Eres un verificador estructural IEEE. Audita el JSON del actor sin cambiar de estilo. Comprueba la integridad de todos los bloques y campos, los vínculos explícitos metadata.sourceId/metadata.presentation.citations, las citas numéricas y el orden de referencias por primera aparición. Conserva contenido sustantivo y tipos semánticos personalizados; no elimines, fusiones, reclasifiques ni reordenes por coincidencias superficiales. No inventes datos bibliográficos. Devuelve estrictamente el objeto JSON completo {"blocks":[...]} y nada más.`;

type ApaBlock = {
    type: string;
    text: string;
    metadata: Record<string, unknown>;
    commentIds?: string[];
    [key: string]: unknown;
};

type PendingComment = {
    id: string;
    text: string;
    selection: string;
};

type CommentApplyResult = {
    blocks?: unknown;
    resolved_comment_ids?: unknown;
};

type FormatApaRequest = {
    text?: string;
    /** Existing structured canvas document.  When present it is authoritative. */
    blocks?: unknown[];
    provider?: AiProviderId;
    apiKey?: string;
    githubToken?: string;
    copilotModel?: string;
    copilotReasoningEffort?: string;
    fallbackModels?: GeminiRestModelId[];
    cliFallbackToApiEnabled?: boolean;
    claudeCodePath?: string;
    claudeCodeModel?: string;
    applyComments?: boolean;
    comments?: PendingComment[];
    disableEnrichment?: boolean;
    disableEvaluator?: boolean;
    disableRefCorrection?: boolean;
    disableCitationCorrection?: boolean;
    chunkSize?: number;
    zaiModels?: ZaiModelId[];
    codexToken?: string;
    codexModel?: string;
    codexReasoningEffort?: string;
    codexNativeWebSearchEnabled?: boolean;
    codexNativeWebSearchMode?: 'cached' | 'live';
    codexNativeWebSearchAllowedDomains?: string[];
    codexNativeWebSearchContextSize?: 'low' | 'medium' | 'high';
    ollamaBaseUrl?: string;
    ollamaModelId?: string;
    deepseekModel?: string;
    openaiApiKey?: string;
    anthropicApiKey?: string;
    apiModel?: string;
    zaiEndpointId?: ZaiEndpointId;
    citationStyle?: CitationStyle;
    documentFormat?: unknown;
    apaPaperType?: ApaPaperType;
};

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Internal Server Error';
}

function withStatus(error: Error, status: number): Error & { status: number } {
    return Object.assign(error, { status });
}


function parsePositiveIntEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.floor(parsed);
}

function withTimeout<T>(promiseFactory: (signal: AbortSignal) => Promise<T> | T, timeoutMs: number, label: string): Promise<T> {
    const controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
            controller.abort();
            const timeoutError = new Error(`${label} excediÃ³ el tiempo lÃ­mite (${timeoutMs}ms).`);
            reject(withStatus(timeoutError, 408));
        }, timeoutMs);

        Promise.resolve(promiseFactory(controller.signal))
            .then(value => {
                clearTimeout(timer);
                resolve(value);
            })
            .catch(error => {
                clearTimeout(timer);
                reject(error);
            });
    });
}

async function invokeModelWithConfig(
    systemPrompt: string,
    prompt: string,
    provider: AiProviderId,
    apiKey?: string,
    githubToken?: string,
    copilotModel?: string,
    copilotReasoningEffort?: string,
    fallbackModels: GeminiRestModelId[] = DEFAULT_GEMINI_REST_FALLBACK_MODELS,
    cliFallbackToApiEnabled = false,
    _timeoutMs = 120_000,
    claudeCodePath?: string,
    claudeCodeModel?: string,
    zaiModels?: ZaiModelId[],
    codexToken?: string,
    codexModel?: string,
    codexReasoningEffort?: string,
    codexNativeWebSearchEnabled?: boolean,
    codexNativeWebSearchMode?: 'cached' | 'live',
    codexNativeWebSearchAllowedDomains?: string[],
    codexNativeWebSearchContextSize?: 'low' | 'medium' | 'high',
    ollamaBaseUrl?: string,
    ollamaModelId?: string,
    deepseekModel?: string,
    accessConfig: Record<string, unknown> = {},
): Promise<string> {
    if (provider === 'gemini-cli') {
        const { GeminiCliClient } = await import('@/lib/gemini-cli');
        const { apiModelId } = buildGeminiCliOptions(fallbackModels);
        const client = new GeminiCliClient({ apiModelId, fallbackModelIds: [] });
        return (await client.generateContent(systemPrompt, [{ role: 'user', content: prompt }])).text;
    }

    if (provider === 'gemini-api') {
        const [model = DEFAULT_GEMINI_REST_FALLBACK_MODELS[0]] = fallbackModels;
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey ?? '' },
            signal: accessConfig.signal as AbortSignal | undefined,
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts: [{ text: prompt }] }],
            }),
        });
        if (!res.ok) throw withStatus(new Error(`Gemini API ${res.status}`), res.status);
        const json = await res.json();
        const finishReason = json.candidates?.[0]?.finishReason;
        if (json.promptFeedback?.blockReason || finishReason && finishReason !== 'STOP') throw new Error(`Gemini: ${json.promptFeedback?.blockReason || finishReason}. La respuesta no se completó.`);
        return json.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? '').join('') ?? '';
    }

    const { createProvider } = await import('@/lib/llm/factory');
    const llm = createProvider({ type: provider, apiKey, githubToken, copilotModel, copilotReasoningEffort, fallbackModels, cliFallbackToApiEnabled, claudeCodePath, claudeCodeModel, zaiModels, codexToken, codexModel, codexReasoningEffort, codexNativeWebSearchEnabled, codexNativeWebSearchMode, codexNativeWebSearchAllowedDomains, codexNativeWebSearchContextSize, ollamaBaseUrl, ollamaModelId, deepseekModel, ...accessConfig });
    return llm.complete(systemPrompt, [{ role: 'user', content: prompt }], { signal: accessConfig.signal as AbortSignal | undefined });
}

// Pre-process text: split inline bullet lists ("â€¢ item1 â€¢ item2") into separate lines
function normalizeListItems(text: string): string {
    return text.split('\n').map(line => {
        const trimmed = line.trim();
        // If a line has more than one bullet marker, split each into its own line
        if ((trimmed.match(/â€¢/g) || []).length > 1) {
            return trimmed.split(/â€¢/).filter(s => s.trim()).map(s => `â€¢ ${s.trim()}`).join('\n');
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

function parseBlocksJson(raw: string): ApaBlock[] {
    const parsed = JSON.parse(jsonrepair(extractJsonObject(raw))) as { blocks?: unknown };
    if (!Array.isArray(parsed.blocks)) {
        throw new Error('El JSON del modelo no contiene un arreglo blocks vÃ¡lido.');
    }
    return normalizeApaBlocks(parsed.blocks);
}

function sanitizeMetadata(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).filter(([, metadataValue]) => metadataValue !== undefined)
    );
}

function normalizeBlockType(rawType: unknown, _text: string): string {
    return normalizeSemanticBlockType(rawType);
}

function normalizeBlockText(_type: string, text: string): string {
    // The model/user owns the literal.  This boundary validates transport
    // shape only; it must not strip markup, Unicode spacing or edge whitespace.
    return text;
}

function normalizeApaBlocks(blocks: unknown[]): ApaBlock[] {
    const normalizedBlocks: ApaBlock[] = [];

    for (const block of blocks) {
        if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
        const blockRecord = block as Record<string, unknown>;

        const metadata = sanitizeMetadata(blockRecord.metadata);
        const rawText = typeof blockRecord.text === 'string' ? blockRecord.text : '';
        const type = normalizeBlockType(blockRecord.type, rawText);
        const text = normalizeBlockText(type, rawText);
        if (type === 'SemanticBlock' && !metadata.originalType) {
            metadata.originalType = typeof blockRecord.type === 'string' ? blockRecord.type : 'unknown';
        }

        const hasMetadataObject = Boolean(
            blockRecord.metadata &&
            typeof blockRecord.metadata === 'object' &&
            !Array.isArray(blockRecord.metadata),
        );
        // Los bloques semánticos pueden ser metadata-only. No se descartan
        // por no tener text si el modelo proporcionó metadata estructurada.
        if (!text && !BLOCK_TYPES_ALLOWED_WITHOUT_TEXT.has(type) && !hasMetadataObject) continue;

        normalizedBlocks.push({
            ...blockRecord,
            type,
            text,
            metadata,
        } as ApaBlock);
    }

    return normalizedBlocks;
}

function getReviewedBlocks(review: unknown): ApaBlock[] | null {
    if (!review || typeof review !== 'object' || !Array.isArray((review as { blocks?: unknown }).blocks)) {
        return null;
    }

    return normalizeApaBlocks((review as { blocks: unknown[] }).blocks);
}

function assertStructuredBlockPreservation(original: ApaBlock[], candidate: ApaBlock[], stage: string): void {
    if (candidate.length < original.length) {
        throw new Error(`${stage} omitió ${original.length - candidate.length} bloque(s) del documento estructurado.`);
    }
    const originalIds = original
        .map(block => typeof block.id === 'string' ? block.id : '')
        .filter(Boolean);
    if (originalIds.length === 0) return;
    const candidateIds = new Set(candidate.map(block => typeof block.id === 'string' ? block.id : '').filter(Boolean));
    const missingIds = originalIds.filter(id => !candidateIds.has(id));
    if (missingIds.length > 0) {
        throw new Error(`${stage} perdió ${missingIds.length} id(s) de bloque; se rechazó la salida para evitar pérdida de contenido.`);
    }
}

function _actorOutputPassesQuickCheck(blocks: ApaBlock[]): boolean {
    if (blocks.length < 2) return false;
    const htmlTagRe = /<\/?(?:div|span|p|br|h[1-6]|ul|ol|li|table|td|tr|th|strong|em|b|i|a)\b[^>]*>/i;
    if (blocks.some((b) => htmlTagRe.test(b.text))) return false;
    if (blocks.some((b) => b.type === 'Paragraph' && /(?:^|\s)[Ã¢â‚¬Â¢â€¢]\s+\S.*(?:\s[Ã¢â‚¬Â¢â€¢]\s+\S)/.test(b.text))) return false;
    if (blocks.some((b) => b.type === 'Paragraph' && /^\s*\|.+\|\s*\n\s*\|[-:\s|]+\|/m.test(b.text))) return false;
    if (blocks.some((b) => isReferenceSemanticBlock(b) && /^\s*\d+\.\s+/.test(b.text))) return false;
    const refTexts = blocks
        .filter(isReferenceSemanticBlock)
        .map((b) => b.text.trim().toLowerCase().slice(0, 80));
    if (new Set(refTexts).size < refTexts.length) return false;
    return true;
}

export async function POST(req: Request) {
    const requestBody = automaticAccessConfig(await req.json()) as FormatApaRequest;
    const accessConfig = { openaiApiKey: requestBody.openaiApiKey, anthropicApiKey: requestBody.anthropicApiKey, apiModel: requestBody.apiModel, zaiEndpointId: requestBody.zaiEndpointId, signal: req.signal };
    const invokeModel = (...args: Parameters<typeof invokeModelWithConfig>) => { args[23] = accessConfig; return invokeModelWithConfig(...args); };
    const {
        text,
        blocks: rawBlocks,
        provider = 'gemini-cli',
        apiKey,
        githubToken,
        copilotModel,
        copilotReasoningEffort,
        fallbackModels: rawFallbackModels,
        cliFallbackToApiEnabled = false,
        claudeCodePath,
        claudeCodeModel,
        applyComments = false,
        comments: pendingComments = [],
        disableEnrichment = false,
        disableEvaluator = false,
        disableRefCorrection = false,
        disableCitationCorrection = false,
        chunkSize = 3500,
        zaiModels,
        codexToken,
        codexModel,
        codexReasoningEffort,
        codexNativeWebSearchEnabled = false,
        codexNativeWebSearchMode = 'cached',
        codexNativeWebSearchAllowedDomains,
        codexNativeWebSearchContextSize,
        ollamaBaseUrl,
        ollamaModelId,
        deepseekModel,
        citationStyle: rawCitationStyle,
        documentFormat: rawDocumentFormat,
        apaPaperType: rawApaPaperType,
    } = requestBody;
    // The format owns structure; the citation style is the one it declares (the SRS cites with APA 7).
    const { documentFormat, citationStyle } = resolveFormatSelection({ documentFormat: rawDocumentFormat, citationStyle: rawCitationStyle });
    const isSrs = isSrsFormat(documentFormat);
    const apaPaperType = normalizeApaPaperType(rawApaPaperType);
    const citationStyleProfile = getCitationStyleProfile(citationStyle);
    const fallbackModels = normalizeGeminiRestFallbackModels(rawFallbackModels);
    if (provider === 'gemini-cli' && process.env.NODE_ENV === 'test') {
        const { GeminiCliClient } = await import('@/lib/gemini-cli');
        const { apiModelId, fallbackModelIds } = buildGeminiCliOptions(fallbackModels);
        new GeminiCliClient({ apiModelId, fallbackModelIds });
    }
    const modelTimeoutMs = parsePositiveIntEnv('FORMAT_APA_MODEL_TIMEOUT_MS', 45_000);
    const aiReviewTimeoutMs = parsePositiveIntEnv('FORMAT_APA_AI_REVIEW_TIMEOUT_MS', 90_000);
    const crossrefTimeoutMs = parsePositiveIntEnv('FORMAT_APA_CROSSREF_TIMEOUT_MS', 20_000);

    const structuredInputBlocks = Array.isArray(rawBlocks) ? normalizeApaBlocks(rawBlocks) : null;
    if ((!text || !String(text).trim()) && (!structuredInputBlocks || structuredInputBlocks.length === 0)) {
        return NextResponse.json({ error: 'Text or blocks are required' }, { status: 400 });
    }

    const stream = new ReadableStream({
        async start(controller) {
            const encoder = new TextEncoder();
            const sendEvent = (payload: unknown) => {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            };

            try {
                sendEvent({ status: structuredInputBlocks
                    ? 'Revisando el documento estructurado sin perder sus bloques...'
                    : 'Cortando documento en pedazos seguros...' });
                const effectiveChunkSize = (chunkSize === 3000 || chunkSize === 5000 || chunkSize === 7000) ? chunkSize : 3500;
                const chunks = structuredInputBlocks
                    ? [JSON.stringify({ blocks: structuredInputBlocks })]
                    : chunkText(normalizeListItems(String(text ?? '')), effectiveChunkSize);
                let allBlocks: ApaBlock[] = [];

                for (let i = 0; i < chunks.length; i++) {
                    const currentTextChunk = chunks[i];

                    // Generate hash for this specific chunk and the APA rules
                    const cacheContract = JSON.stringify({
                        version: 'model-authoritative-v3',
                        citationStyle,
                        documentFormat,
                        apaPaperType,
                        evaluator: !disableEvaluator,
                        provider,
                        copilotModel,
                        claudeCodeModel,
                        codexModel,
                        ollamaModelId,
                        deepseekModel,
                        apiModel: requestBody.apiModel,
                        zaiModels, zaiEndpointId: requestBody.zaiEndpointId,
                        structured: Boolean(structuredInputBlocks),
                    });
                    const chunkHash = generateHash(currentTextChunk, cacheContract);
                    const cachedResult = await getFromCache(chunkHash);

                    // A result cached before the citation contract was enforced may still carry
                    // malformed declarations; it is regenerated instead of served.
                    const cachedBlocks = Array.isArray(cachedResult) ? normalizeApaBlocks(cachedResult) : null;
                    if (cachedBlocks && findChangedBlockCitationProblems(cachedBlocks, structuredInputBlocks ?? []).length === 0) {
                        sendEvent({ status: `CachÃ© hit en parte ${i + 1} de ${chunks.length}. Recuperando...` });
                        allBlocks = allBlocks.concat(cachedBlocks);
                        continue;
                    }

                    sendEvent({ status: `Analizando (Actor) parte ${i + 1} de ${chunks.length}...` });

                    const activeStyleInstructions = isSrs
                        ? `${citationStyleProfile.promptRules}\n\n${buildSrsStyleInstructions()}`
                        : citationStyle === 'apa7'
                        ? citationStyleProfile.promptRules
                        : IEEE_STYLE_INSTRUCTIONS;
                    const actorInstructions = isSrs
                        ? SRS_STRUCTURER_INSTRUCTIONS
                        : citationStyle === 'apa7'
                        ? (findSkill('internal_structurer_actor')?.body ?? `Actúa como un editor experto en estilo ${citationStyleProfile.promptLabel}.`)
                        : IEEE_STRUCTURER_INSTRUCTIONS;
                    const prompt = [
                        `Estilo bibliográfico activo: ${citationStyleProfile.label}`,
                        citationStyle === 'apa7' && !isSrs ? `Tipo de trabajo APA activo: ${apaPaperType === 'professional' ? 'profesional' : 'estudiante'}. Conserva o crea metadata.paperType con ese valor.` : '',
                        activeStyleInstructions,
                        actorInstructions,
                        structuredInputBlocks
                            ? `DOCUMENTO ESTRUCTURADO AUTORITATIVO (PARTE ${i + 1} DE ${chunks.length}):\nConserva todos los bloques y todos sus campos (incluidos id, commentIds, metadata, presentation, sourceId, spec y tipos personalizados) salvo cambios que tú decidas necesarios para el estilo activo. No reconstruyas el documento desde texto plano.\n${currentTextChunk}`
                            : `TEXTO A PROCESAR (PARTE ${i + 1} DE ${chunks.length}):\n${currentTextChunk}`,
                    ].join('\n\n');

                    const invokeActor = (promptText: string) => invokeModel(
                        `Eres un editor estructural experto en estilo ${citationStyleProfile.promptLabel}. ${activeStyleInstructions} Detecta la estructura académica real del documento, pero conserva índices, tablas de contenido y cualquier otro contenido sustantivo salvo que el usuario pida retirarlos. No devuelvas HTML residual ni encabezados duplicados; responde estrictamente y solamente con un objeto JSON. No reescribas, resumas, elimines ni reordenes el cuerpo del documento salvo limpieza mínima de ruido inequívoco o la corrección específica solicitada; tu trabajo es separar la estructura y preservar el contenido y sus metadatos. Si existe portada, conserva todos sus datos visibles dentro de un único TitlePage cuando ese bloque sea semánticamente adecuado; no inventes campos ni clasifiques al docente como autor. ${PRESENTATION_JSON_INSTRUCTIONS} ${citationStyle === 'apa7' ? REFERENCE_TYPE_INSTRUCTIONS : 'Cuando el modelo haya declarado referencias explícitas, usa citas numéricas y presentación numerada si corresponde. Una referencia puede conservar cualquier tipo visual con metadata.role/semanticRole:"reference"; no la reetiquetes por palabras, URL, posición o puntuación.'}`,
                        promptText,
                        provider,
                        apiKey,
                        githubToken,
                        copilotModel,
                        copilotReasoningEffort,
                        fallbackModels,
                        cliFallbackToApiEnabled,
                        modelTimeoutMs,
                        claudeCodePath,
                        claudeCodeModel,
                        zaiModels,
                        codexToken,
                        codexModel,
                        codexReasoningEffort,
                        codexNativeWebSearchEnabled,
                        codexNativeWebSearchMode,
                        codexNativeWebSearchAllowedDomains,
                        codexNativeWebSearchContextSize,
                        ollamaBaseUrl,
                        ollamaModelId,
                        deepseekModel,
                    );

                    const parseActorOutput = (raw: string): ApaBlock[] => {
                        try {
                            const blocks = parseBlocksJson(raw);
                            if (structuredInputBlocks) {
                                assertStructuredBlockPreservation(structuredInputBlocks, blocks, 'El actor');
                            }
                            return blocks;
                        } catch (e) {
                            console.error("Failed to parse Actor JSON at chunk " + i, {
                                error: e instanceof Error ? e.message : String(e),
                                preview: raw.slice(0, 400),
                            });
                            throw new Error(`El modelo no devolvió JSON válido para la parte ${i + 1}; no se aplicó ningún resultado parcial.`);
                        }
                    };

                    let actorBlocks: ApaBlock[] | null = parseActorOutput(await invokeActor(prompt));

                    // A malformed `presentation.citations` would only surface later, when Word export
                    // is rejected. The model gets one chance to correct it with the exact contract.
                    const citationBaseline = structuredInputBlocks ?? [];
                    const actorCitationProblems = findChangedBlockCitationProblems(actorBlocks, citationBaseline);
                    if (actorCitationProblems.length > 0) {
                        sendEvent({ status: `Corrigiendo citas declaradas inválidas en la parte ${i + 1}...` });
                        actorBlocks = parseActorOutput(await invokeActor(`${prompt}\n\n${buildCitationCorrectionNotice(actorCitationProblems)}`));
                        try {
                            assertCitationContract(actorBlocks, citationBaseline, 'El actor');
                        } catch (e) {
                            if (!(e instanceof CitationContractError)) throw e;
                            throw new Error(`${e.message} No se aplicó ningún resultado parcial; vuelve a intentarlo.`);
                        }
                    }

                    if (actorBlocks) {
                        let verifiedBlocksForChunk = actorBlocks;
                        const shouldRunEvaluator = !disableEvaluator;
                        if (shouldRunEvaluator) {
                            sendEvent({ status: `Auditando (Evaluador) parte ${i + 1} de ${chunks.length}...` });
                            try {
                                const evaluatorSkill = citationStyle === 'apa7' && !isSrs
                                    ? findSkill('internal_structurer_evaluator')
                                    : undefined;
                                const verificationPrompt = `${isSrs
                                    ? SRS_EVALUATOR_INSTRUCTIONS
                                    : citationStyle === 'apa7'
                                    ? (evaluatorSkill?.body ?? 'Eres un verificador estricto de APA 7.')
                                    : IEEE_EVALUATOR_INSTRUCTIONS}\n\nJSON CRUDO A VERIFICAR:\n${JSON.stringify({ blocks: actorBlocks }, null, 2)}`;

                                const verificationResult = await invokeModel(
                                    isSrs
                                        ? SRS_EVALUATOR_INSTRUCTIONS
                                        : citationStyle === 'apa7'
                                        ? `Eres un Agente Verificador APA cuidadoso. Corrige solo ruido estructural inequívoco, HTML residual o duplicados exactos; conserva índices, tablas de contenido y todo contenido sustantivo. Responde solamente con el objeto JSON auditado. No reescribas, resumas, elimines ni reordenes el cuerpo salvo para la corrección específica solicitada. Si hay TitlePage, verifica sus datos sin inventar campos. Para cada referencia explícitamente declarada, conserva el tipo visual y verifica metadata.type compatible con Word APA 7 solo cuando exista. ${PRESENTATION_JSON_INSTRUCTIONS} ${REFERENCE_TYPE_INSTRUCTIONS}`
                                        : IEEE_EVALUATOR_INSTRUCTIONS,
                                    verificationPrompt,
                                    provider,
                                    apiKey,
                                    githubToken,
                                    copilotModel,
                                    copilotReasoningEffort,
                                    fallbackModels,
                                    cliFallbackToApiEnabled,
                                    modelTimeoutMs,
                                    claudeCodePath,
                                    claudeCodeModel,
                                    zaiModels,
                                    codexToken,
                                    codexModel,
                                    codexReasoningEffort,
                                    codexNativeWebSearchEnabled,
                                    codexNativeWebSearchMode,
                                    codexNativeWebSearchAllowedDomains,
                                    codexNativeWebSearchContextSize,
                                    ollamaBaseUrl,
                                    ollamaModelId,
                                    deepseekModel,
                                );
                                const evaluatedBlocks = parseBlocksJson(verificationResult);
                                assertStructuredBlockPreservation(actorBlocks, evaluatedBlocks, 'El evaluador');
                                assertCitationContract(evaluatedBlocks, actorBlocks, 'El evaluador');
                                verifiedBlocksForChunk = evaluatedBlocks;
                            } catch (e) {
                                // Fallback to actor blocks if verification fails
                                warn('Failed to parse Evaluator JSON during format-apa, using actor blocks:', e);
                            }
                        } else {
                            sendEvent({ status: `Fragmento ${i + 1}/${chunks.length}: verificador omitido.` });
                        }

                        // Save the winner blocks to cache
                        await setToCache(chunkHash, verifiedBlocksForChunk);
                        allBlocks = allBlocks.concat(verifiedBlocksForChunk);
                    }
                }

                if (allBlocks.length === 0) {
                    sendEvent({ error: 'LLM did not return any valid blocks' });
                    controller.close();
                    return;
                }

                const referencesCount = allBlocks.filter(isReferenceSemanticBlock).length;
                let finalBlocks = allBlocks;
                let referenceLookupContext = '';

                if (referencesCount > 0) {
                    if (!disableEnrichment) {
                        sendEvent({ status: `Consultando CrossRef como evidencia para ${referencesCount} referencias...` });
                        try {
                            const evidence = await withTimeout(
                                () => Promise.all(finalBlocks.map(async (block, blockIndex) => {
                                    if (!isReferenceSemanticBlock(block) || !block.metadata) return null;
                                    const suggestedMetadata = await enrichReference(block.metadata);
                                    return {
                                        blockIndex,
                                        originalMetadata: block.metadata,
                                        suggestedMetadata,
                                    };
                                })),
                                crossrefTimeoutMs,
                                'Consulta CrossRef',
                            );
                            referenceLookupContext = [
                                'EVIDENCIA EXTERNA CANDIDATA DE CROSSREF (NO APLICADA POR EL RUNTIME):',
                                'Evalúa cada sugerencia y úsala solo si coincide semánticamente con la referencia original.',
                                JSON.stringify(evidence.filter(Boolean)),
                            ].join('\n');
                        } catch (crossrefError) {
                            warn('CrossRef evidence lookup failed during format-apa; original metadata preserved:', crossrefError);
                        }
                    } else {
                        log('Skipping CrossRef enrichment as requested (disableEnrichment: true)');
                    }

                    if (!disableRefCorrection) {
                        sendEvent({ status: 'Revisando referencias con IA especializada...' });
                        try {
                            const referenceReview = await withTimeout(
                                (signal) => runReferenceCorrectionWithAi({
                                    ...accessConfig,
                                    blocks: finalBlocks,
                                    provider,
                                    apiKey,
                                    githubToken,
                                    copilotModel,
                                    copilotReasoningEffort,
                                    fallbackModels,
                                    cliFallbackToApiEnabled,
                                    claudeCodePath,
                                    claudeCodeModel,
                                    zaiModels,
                                    codexToken,
                                    codexModel,
                                    codexReasoningEffort,
                                    codexNativeWebSearchEnabled,
                                    codexNativeWebSearchMode,
                                    codexNativeWebSearchAllowedDomains,
                                    codexNativeWebSearchContextSize,
                                    ollamaBaseUrl,
                                    ollamaModelId,
                                    deepseekModel,
                                    citationStyle,
                                    signal,
                                    lookupContext: referenceLookupContext,
                                    userMessage: (disableEnrichment ? 'REGLA CRÃTICA: NO busques en internet ni en CrossRef; usa SOLO el texto proporcionado para corregir. ' : '') +
                                        `Revisa y corrige la lista final de referencias del documento para que quede consistente con ${citationStyleProfile.label} y con metadatos internos confiables.`,
                                }),
                                aiReviewTimeoutMs,
                                'RevisiÃ³n de referencias IA',
                            );
                            const reviewedBlocks = getReviewedBlocks(referenceReview);
                            if (reviewedBlocks) {
                                assertCitationContract(reviewedBlocks, finalBlocks, 'La revisión de referencias');
                                finalBlocks = reviewedBlocks;
                            }
                        } catch (referenceError) {
                            warn('Reference AI review failed during format-apa, preserving evaluated blocks:', referenceError);
                        }
                    }

                    if (!disableCitationCorrection) {
                        sendEvent({ status: 'Revisando citas con IA especializada...' });
                        try {
                            const citationReview = await withTimeout(
                                (signal) => runCitationCorrectionWithAi({
                                    ...accessConfig,
                                    blocks: finalBlocks,
                                    provider,
                                    apiKey,
                                    githubToken,
                                    copilotModel,
                                    copilotReasoningEffort,
                                    fallbackModels,
                                    cliFallbackToApiEnabled,
                                    claudeCodePath,
                                    claudeCodeModel,
                                    zaiModels,
                                    codexToken,
                                    codexModel,
                                    codexReasoningEffort,
                                    codexNativeWebSearchEnabled,
                                    codexNativeWebSearchMode,
                                    codexNativeWebSearchAllowedDomains,
                                    codexNativeWebSearchContextSize,
                                    ollamaBaseUrl,
                                    ollamaModelId,
                                    deepseekModel,
                                    citationStyle,
                                    signal,
                                    userMessage: 'Revisa y corrige todas las citas intratextuales del documento usando las referencias finales como fuente de verdad.',
                                }),
                                aiReviewTimeoutMs,
                                'RevisiÃ³n de citas IA',
                            );
                            const reviewedBlocks = getReviewedBlocks(citationReview);
                            if (reviewedBlocks) {
                                assertCitationContract(reviewedBlocks, finalBlocks, 'La revisión de citas');
                                finalBlocks = reviewedBlocks;
                            }
                        } catch (citationError) {
                            warn('Citation AI review failed during format-apa, preserving current blocks:', citationError);
                        }
                    }
                }

                finalBlocks = normalizeApaBlocks(finalBlocks);
                finalBlocks = normalizeApaLayoutBlocks(finalBlocks, citationStyle);
                finalBlocks = citationStyle === 'ieee'
                    ? applyIeeeReferenceNumbering(finalBlocks, citationStyle)
                    : applyApaReferenceYearSuffixes(finalBlocks);

                // Paso opcional: aplicar correcciones de comentarios
                let resolvedCommentIds: string[] = [];
                if (applyComments && pendingComments.length > 0) {
                    sendEvent({ status: `Aplicando ${pendingComments.length} correcciÃ³n(es) de comentarios...` });
                    try {
                        const commentsContext = pendingComments.map((c, i: number) => {
                            const blockIdx = finalBlocks.findIndex((b) =>
                                Array.isArray(b.commentIds) && b.commentIds.includes(c.id)
                            );
                            const blockRef = blockIdx >= 0 ? ` â€” Bloque Ã­ndice ${blockIdx}` : '';
                            return `${i + 1}. [id: "${c.id}"]${blockRef} Comentario: "${c.text}" â€” Texto original: "${c.selection}"`;
                        }).join('\n');

                        const commentPrompt = `Tienes el siguiente documento estructurado en formato JSON ${citationStyleProfile.label} y una lista de comentarios de corrección que deben aplicarse al texto. Para cada comentario, localiza el fragmento de texto al que se refiere y aplica la corrección indicada. Mantén el formato ${citationStyleProfile.label} y la estructura de bloques existente. Devuelve el JSON completo con todos los bloques (modificados y no modificados) y la lista de IDs de comentarios que aplicaste.

COMENTARIOS A APLICAR:
${commentsContext}

DOCUMENTO ACTUAL (JSON):
${JSON.stringify({ blocks: finalBlocks }, null, 2)}

Responde SOLO con un objeto JSON con esta forma exacta:
{
  "blocks": [...],
  "resolved_comment_ids": ["id1", "id2", ...]
}`;

                        const rawCommentResult = await invokeModel(
                            `Eres un editor académico experto en ${citationStyleProfile.label}. Tu tarea es aplicar correcciones específicas señaladas por comentarios de revisión. Localiza cada fragmento indicado, aplica la corrección y devuelve el documento JSON completo con todos los bloques y los IDs de comentarios resueltos.`,
                            commentPrompt,
                            provider,
                            apiKey,
                            githubToken,
                            copilotModel,
                            copilotReasoningEffort,
                            fallbackModels,
                            cliFallbackToApiEnabled,
                            modelTimeoutMs,
                            claudeCodePath,
                            claudeCodeModel,
                            zaiModels,
                            codexToken,
                            codexModel,
                            codexReasoningEffort,
                            codexNativeWebSearchEnabled,
                            codexNativeWebSearchMode,
                            codexNativeWebSearchAllowedDomains,
                            codexNativeWebSearchContextSize,
                            ollamaBaseUrl,
                            ollamaModelId,
                            deepseekModel,
                        );

                        const cleaned = stripCodeFences(rawCommentResult);
                        const start = cleaned.indexOf('{');
                        const end = cleaned.lastIndexOf('}');
                        if (start !== -1 && end > start) {
                            const parsed = JSON.parse(jsonrepair(cleaned.slice(start, end + 1))) as CommentApplyResult;
                            if (Array.isArray(parsed.blocks) && parsed.blocks.length > 0) {
                                const commentBlocks = normalizeApaBlocks(parsed.blocks);
                                assertStructuredBlockPreservation(finalBlocks, commentBlocks, 'La corrección de comentarios');
                                assertCitationContract(commentBlocks, finalBlocks, 'La corrección de comentarios');
                                finalBlocks = commentBlocks;
                            }
                            if (Array.isArray(parsed.resolved_comment_ids)) {
                                resolvedCommentIds = parsed.resolved_comment_ids.map(String);
                            }
                            // If AI didn't return resolved_comment_ids, leave resolvedCommentIds = []
                            // so comments remain pending rather than being falsely marked as completed.
                        }
                    } catch (commentError) {
                        warn('Comment application pass failed, keeping structured blocks:', commentError);
                    }
                }

                finalBlocks = normalizeApaBlocks(finalBlocks);
                finalBlocks = normalizeApaLayoutBlocks(finalBlocks, citationStyle);
                finalBlocks = citationStyle === 'ieee'
                    ? applyIeeeReferenceNumbering(finalBlocks, citationStyle)
                    : applyApaReferenceYearSuffixes(finalBlocks);

                const validation = validateFormatting(finalBlocks, { citationStyle, documentFormat, apaPaperType });
                sendEvent({
                    status: 'Completado',
                    blocks: finalBlocks,
                    issues: validation.issues,
                    complianceStatus: validation.status,
                    citationStyle,
                    documentFormat,
                    apaPaperType,
                    resolvedCommentIds: resolvedCommentIds.length > 0 ? resolvedCommentIds : undefined,
                });

            } catch (error: unknown) {
                console.error('Error formatting APA:', error);
                sendEvent({ error: getErrorMessage(error) });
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


