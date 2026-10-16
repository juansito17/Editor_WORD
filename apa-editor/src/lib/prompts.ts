import { findSkill, buildSkillRoutingGuide, type Skill } from '@/lib/skills';
import { buildBudgetedPrompt } from '@/lib/promptBudget';
import { getCitationStyleProfile, type CitationStyle } from '@/lib/citationStyle';
import { getDocumentFormatProfile, isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';
import {
    SRS_ACTIVE_VISUAL_SCOPE,
    SRS_AUTONOMY_GUARD,
    SRS_AGENT_BLANK_CANVAS_CONTEXT,
    SRS_BLANK_CANVAS_CONTEXT,
    SRS_NO_DOCUMENT_CONTEXT,
    SRS_PRIORITY_RULES,
    SRS_STRUCTURAL_RULES,
    buildSrsFormatMismatchRules,
    buildSrsOutlineContext,
    buildSrsSystemPrompt,
    buildStaticIeee830EditorSuffix,
} from '@/lib/srsPrompts';
import { estimateDocumentPageMetrics, formatDocumentPageMetrics, resolveDocumentPageGeometry } from '@/lib/documentPageMetrics';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';
import { formatBlockHandle } from '@/lib/blockIds';
import { hideImportedOmml } from '@/lib/chat-edit/blockImageTokens';
import { AGENT_RESPONSE_FRAME, APA_REFERENCE_RULES, DOCUMENT_MODEL_RULES, IEEE_PAPER_STRUCTURE_RULES, JSON_RESPONSE_FRAME, READABLE_BLOCKS_RULE } from '@/lib/promptFragments';

// ── Constantes de compresión de contexto ─────────────────────────────────────

// Presupuesto total del prompt (~50k tokens a 4 chars/token para texto, conservador por costo)
const TOTAL_PROMPT_CHAR_BUDGET = 200_000;
// Mínimo garantizado al documento aunque el resto del contexto sea grande
const DOCUMENT_CHAR_BUDGET_MIN = 30_000;
const FOCAL_RADIUS = 15;
// Umbral de bloques para modo lazy (TOC en lugar de documento completo)
// Docs > este umbral sin selección del usuario → TOC + resultados de herramientas
// Elevado de 40 a 60: documentos medianos (40-60 bloques) son directamente editables sin TOC
const LAZY_DOC_THRESHOLD = 60;
// Umbral intermedio: docs entre SEMI_LAZY y LAZY reciben contexto comprimido con budget reducido
const SEMI_LAZY_DOC_THRESHOLD = 35;
// Budget máximo del documento en modo semi-lazy para forzar compresión en docs medianos
const SEMI_LAZY_CHAR_BUDGET = 40_000;

// ── Tipos compartidos ────────────────────────────────────────────────────────

export type EditScope = 'full' | 'references' | 'abstract' | 'introduction' | 'conclusion';
export interface SectionInfo { section: any[]; start: number; end: number; }
export type AgentRole = 'researcher' | 'writer' | 'formatter' | string | null | undefined;

/** Variante de prompt según el provider/modelo — inspirado en Cline PromptRegistry */
export type PromptVariant = 'gemini' | 'claude' | 'copilot' | 'generic';

export function selectPromptVariant(provider?: string): PromptVariant {
    if (!provider) return 'gemini';
    if (provider === 'claude-code') return 'claude';
    if (provider === 'github-copilot') return 'copilot';
    return 'gemini';
}

// ── Presupuesto adaptativo ────────────────────────────────────────────────────

/**
 * Calcula el presupuesto de chars para el documento de forma adaptativa.
 * Inspirado en el sistema de token budgeting de Claude Code.
 *
 * - Si tool context ya contiene el documento (>20K chars): el editor no necesita
 *   ver el doc completo de nuevo → presupuesto reducido.
 * - Docs pequeños: presupuesto amplio (el doc entero cabe fácilmente).
 * - Docs medianos: presupuesto estándar.
 * - Docs grandes: presupuesto máximo (compresión lazy de todos modos).
 */
export function adaptiveDocumentBudget(blockCount: number, toolContextLength: number): number {
    if (toolContextLength > 20_000) return 60_000;   // tool results ya traen el doc
    if (blockCount < 20) return 80_000;
    if (blockCount < 50) return 150_000;
    return TOTAL_PROMPT_CHAR_BUDGET;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function clampPageCount(value: number): number {
    return Math.min(50, Math.max(1, Math.round(value)));
}

// ── Constructores de prompts ──────────────────────────────────────────────────

export function buildLongFormToolContext(params: {
    pages: number;
    message: string;
    docTitle?: string;
    topic?: string;
    documentFormat?: DocumentFormat;
}): string {
    const pages = clampPageCount(params.pages);
    const isSrs = isSrsFormat(params.documentFormat);
    const formatProfile = getDocumentFormatProfile(params.documentFormat);
    const citationLabel = getCitationStyleProfile(formatProfile.citationStyle).label;
    const wordsPerPage = formatProfile.page.wordsPerBodyPage;
    const targetWords = pages * wordsPerPage;
    const rawTopic = String(params.topic ?? params.docTitle ?? params.message ?? '');
    const topic = rawTopic
        .split(' ')
        .filter(Boolean)
        .join(' ')
        .trim()
        .slice(0, 220);

    return [
        `MODO REDACCIÓN EXTENSA ACTIVADO: ${pages} página(s) solicitadas.`,
        `Objetivo de extensión: ~${targetWords} palabras de cuerpo (calibración ${formatProfile.shortLabel}/canvas/Word: ~${wordsPerPage} palabras por página).`,
        `Tema objetivo: ${topic || 'Tema indicado por el usuario'}.`,
        'GUÍA ADAPTATIVA:',
        '- Diseña la estructura y profundidad de forma autónoma según el tema y la instrucción actual.',
        isSrs
            ? '- Respeta la estructura de la plantilla IEEE 830 (secciones y ids srsSection); amplía el contenido dentro de cada sección con requisitos verificables, sin relleno repetitivo.'
            : `- Usa subtítulos ${formatProfile.shortLabel} cuando mejoren claridad y cobertura; evita relleno repetitivo.`,
        '- Si el documento ya existe, usa get_document_stats despues de editar para comprobar paginas estimadas de cuerpo y ajustar si falta o sobra extension.',
        '- Para cumplir N paginas, prioriza contenido de cuerpo suficiente; portada, indices y referencias cuentan en el total del archivo, pero no sustituyen paginas de desarrollo.',
        `- Si el usuario pide referencias, integra citas y referencias finales coherentes con ${citationLabel}.`,
        '- Prioriza cumplir la extensión pedida sin sacrificar coherencia.',
        '- Si estás editando documento, devuelve bloques válidos para insertar directamente.',
    ].join('\n');
}

/**
 * Reemplaza srcs base64 de bloques Figure/HeaderImage con tokens numerados __EXISTING_IMG_N__
 * para reducir el tamaño del prompt. resolveImageTokens los restaura usando los bloques originales.
 */
function handleOf(block: unknown): string {
    const handle = formatBlockHandle(block);
    return handle ? ` ${handle}` : '';
}

// N es el índice global del bloque, igual que en sanitizeBlockSrcsForAI y en los resolvers.
function stripBase64SrcsForPrompt(blocks: any[]): any[] {
    return blocks.map(hideImportedOmml).map((block, index) => {
        if ((block?.type === 'Figure' || block?.type === 'HeaderImage') &&
            typeof block.metadata?.src === 'string' &&
            block.metadata.src.startsWith('data:')) {
            return { ...block, metadata: { ...block.metadata, src: `__EXISTING_IMG_${index}__` } };
        }
        return block;
    });
}

export function buildCompressedDocumentContext(blocks: any[], focalIndices: Set<number>, charBudget?: number): string {
    const budget = charBudget ?? TOTAL_PROMPT_CHAR_BUDGET;
    const sanitized = stripBase64SrcsForPrompt(blocks);
    const totalChars = sanitized.reduce((s, b) => s + JSON.stringify(b).length, 0);

    if (totalChars <= budget) {
        const lines = sanitized.map((b, i) => `[${i}] ${JSON.stringify(b)}`);
        return `DOCUMENTO COMPLETO (bloques numerados por índice; cada bloque lleva su "id" estable — direcciona por id ("id"/"afterId") o por índice):\n${lines.join('\n')}`;
    }

    const focal = new Set<number>();
    if (focalIndices.size > 0) {
        focalIndices.forEach(idx => {
            for (let i = Math.max(0, idx - FOCAL_RADIUS); i <= Math.min(blocks.length - 1, idx + FOCAL_RADIUS); i++) {
                focal.add(i);
            }
        });
    } else {
        for (let i = 0; i < Math.min(25, blocks.length); i++) focal.add(i);
        for (let i = Math.max(0, blocks.length - 15); i < blocks.length; i++) focal.add(i);
    }

    let refCount = 0;
    const lines = sanitized.map((block, i) => {
        if (focal.has(i)) return `[${i}] ${JSON.stringify(block)}`;
        const text = String(block?.text ?? block?.metadata?.title ?? '').slice(0, 120);
        if (isReferenceSemanticBlock(block)) {
            const currentRefIdx = refCount++;
            const m = block?.metadata ?? {};
            return `[${i}]${handleOf(block)} Reference #${currentRefIdx} | ${m.author ?? ''} (${m.year ?? '?'}) — ${(m.title ?? text).slice(0, 80)}`;
        }
        return `[${i}]${handleOf(block)} ${block?.type ?? 'Block'} | ${text}`;
    });

    return `DOCUMENTO (zona focal en JSON completo, resto comprimido — direcciona los bloques por su id (#...) o por índice):\n${lines.join('\n')}`;
}

export function buildDocumentPromptContext(params: {
    hasDocument: boolean;
    documentCreationRequested?: boolean;
    sectionInfo: SectionInfo | null;
    editScope: EditScope;
    blocksJson: string | null;
    blocks?: any[];
    focalIndices?: Set<number>;
    charBudget?: number;
    citationStyle?: CitationStyle;
    documentFormat?: DocumentFormat;
    /** Agent loop: on a blank canvas the instructions live in the agent block. */
    agentMode?: boolean;
}): string {
    const { hasDocument, documentCreationRequested = false, sectionInfo, editScope, blocksJson, blocks, focalIndices, charBudget, citationStyle = 'apa7' } = params;
    const documentFormat = normalizeDocumentFormat(params.documentFormat, citationStyle);
    const isSrs = isSrsFormat(documentFormat);
    const formatProfile = getDocumentFormatProfile(documentFormat);
    if (hasDocument) {
        const metricsSection = blocks && blocks.length > 0
            ? `\n\nMETRICAS DE EXTENSION ACTUALES (estimacion compartida canvas/Word):\n${formatDocumentPageMetrics(estimateDocumentPageMetrics(blocks, resolveDocumentPageGeometry(blocks, documentFormat)), formatProfile.shortLabel)}\n${isSrs ? buildSrsOutlineContext(blocks) : ''}`
            : '';
        if (sectionInfo) {
            return `SECCIÓN A MODIFICAR — "${editScope}" (el resto del documento se reconstruye automáticamente en el servidor; devuelve SOLO los bloques de esta sección):${metricsSection}\n${blocksJson}\n\nCONTRATO DE SECCIÓN: devuelve preferentemente el array completo "blocks" de esta sección. Si devuelves "ops", sus índices son locales al array de sección mostrado arriba. Por defecto, todos los índices corresponden a ese snapshot y solo son secuenciales cuando declaras "ops_are_sequential":true en la raíz del JSON.`;
        }
        // Modo lazy: doc grande sin selección del usuario → solo TOC
        // El contenido real llega vía resultados de search_document/read_blocks (CONTEXTO DE LECTURA)
        if (blocks && blocks.length > LAZY_DOC_THRESHOLD && !focalIndices?.size) {
            const toc = blocks.map((b: any, i: number) => {
                const preview = String(b.text ?? b?.metadata?.title ?? b?.metadata?.author ?? '').slice(0, 60);
                return `[${i}]${handleOf(b)} ${b.type} | ${preview}`;
            }).join('\n');

            // En modo references, incluir texto completo y URLs de todas las referencias
            // para que el LLM pueda verificar metadata vs. contenido real sin perderlas en el preview de 60 chars.
            let referenceDetailSection = '';
            if (editScope === 'references') {
                const refBlocks = blocks
                    .map((b: any, i: number) => ({ block: b, index: i }))
                    .filter(({ block }: any) => isReferenceSemanticBlock(block));
                if (refBlocks.length > 0) {
                    const detail = refBlocks.map(({ block, index }: any) => {
                        const url = block?.metadata?.url || '';
                        const doi = block?.metadata?.doi || '';
                        const author = block?.metadata?.author || '';
                        const year = block?.metadata?.year || '';
                        const title = block?.metadata?.title || '';
                        const fullText = String(block.text ?? '').trim();
                        return `[${index}] | autor: ${author} | a\u00f1o: ${year} | t\u00edtulo: ${title} | URL: ${url} | DOI: ${doi}\n   Texto completo: ${fullText}`;
                    }).join('\n\n');
                    referenceDetailSection = `\n\nREFERENCIAS COMPLETAS (${refBlocks.length} bloques \u2014 URLs y metadata visibles para verificaci\u00f3n):\n${detail}\n`;
                }
            }
            const lastIdx = blocks.length - 1;
            return [
                `DOCUMENTO (${blocks.length} bloques — modo compacto. El editor principal recibe solo el índice.)`,
                metricsSection.trim(),
                `Para editar un bloque: usa el CONTEXTO DE LECTURA abajo (bloques ya leídos por el planner).`,
                ``,
                `OPERACIONES SEGÚN TAREA:`,
                `  INSERTAR contenido nuevo:`,
                `    - Usa op "insert" con "after": <índice del bloque destino>`,
                `    - Para insertar AL FINAL del documento: {"op":"insert","after":${lastIdx},"block":{...}}`,
                `    - El índice lo encuentras en el ÍNDICE DEL DOCUMENTO abajo o en el CONTEXTO DE LECTURA`,
                `  REEMPLAZAR contenido existente:`,
                `    - Usa op "replace_text" con una frase única del bloque original (≥10 palabras)`,
                `    - O usa op "modify" con el índice exacto del bloque confirmado en el CONTEXTO DE LECTURA`,
                ``,
                `ÍNDICE DEL DOCUMENTO:`,
                toc,
                ``,
                referenceDetailSection,
                `NOTA: Si CONTEXTO DE LECTURA está vacío, para insertar al final usa op "insert" con "after":${lastIdx}. Para modificar usa replace_text con texto visible en el preview del ÍNDICE.`,
            ].join('\n');
        }
        if (blocks && blocks.length > 0) {
            // Docs medianos sin selección focal: limitar budget para forzar compresión
            const effectiveBudget = (!focalIndices?.size && blocks.length > SEMI_LAZY_DOC_THRESHOLD)
                ? Math.min(charBudget ?? TOTAL_PROMPT_CHAR_BUDGET, SEMI_LAZY_CHAR_BUDGET)
                : charBudget;
            return `${metricsSection}\n${buildCompressedDocumentContext(blocks, focalIndices ?? new Set(), effectiveBudget)}`;
        }
        return `DOCUMENTO COMPLETO (JSON compacto):\n${blocksJson}`;
    }

    if (params.agentMode && isSrs) return SRS_AGENT_BLANK_CANVAS_CONTEXT;
    if (params.agentMode) {
        return `LIENZO EN BLANCO: no hay documento cargado. El usuario puede pedir cualquier tarea. Si pide crear un documento, deja que su tipo y la intención actual determinen la estructura; el formato ${formatProfile.label} orienta presentación, citas y referencias, pero no obliga a añadir portada, resumen, secciones o referencias que no correspondan.`;
    }

    if (documentCreationRequested && isSrs) return SRS_BLANK_CANVAS_CONTEXT;

    if (documentCreationRequested) {
        const styleGuide = citationStyle === 'ieee' ? 'IEEE' : 'APA 7';
        return `LIENZO EN BLANCO — el usuario solicitó crear un documento desde cero. No respondas solo en el chat: redacta y devuelve bloques completos en el campo "blocks". El estilo ${styleGuide} orienta citas, referencias y presentación, pero no impone contenido, secciones ni decisiones que el usuario no haya pedido. Si el usuario solicita explícitamente una SRS IEEE 830 o ISO/IEC/IEEE 29148, usa esa guía de requisitos aunque el estilo bibliográfico activo sea APA 7; el estilo activo solo decide citas, referencias y presentación. No añadas una plantilla SRS si no fue solicitada. Decide la estructura adecuada al tipo de documento y al mensaje actual; crea TitlePage, Abstract, headings, tablas, figuras, apéndices o referencias solo cuando correspondan. Conserva la intención y los datos proporcionados, no inventes campos ni reordenes contenido sin una razón semántica o una petición explícita. Usa bloques semánticos que el canvas y Word puedan renderizar, y conserva metadatos útiles. Si existe contexto web y realmente lo utilizas, enlázalo con citas y referencias verificables.`;
    }

    if (isSrs) return SRS_NO_DOCUMENT_CONTEXT;

    return 'No hay documento cargado aún (lienzo en blanco). No hay restricciones temáticas: el usuario puede pedir cualquier tarea. Si hace una consulta general, factual, de actualidad o pide una búsqueda en internet, respóndela normalmente con blocks=null. Solo genera bloques si pide crear o editar un documento. Cuando cree un documento, deja que el tipo de documento y la intención actual determinen su estructura; el formato seleccionado orienta la presentación, citas y referencias, pero no obliga a añadir portada, resumen, secciones o referencias que no correspondan. Usa bloques semánticos compatibles con canvas/Word y no inventes ni descartes contenido.';
}

/**
 * Editing rules of the agent loop. They are the operational rules of the
 * one-shot contract without its answer format: the document changes through
 * edit_document, so nothing here asks for "ops" or "blocks" in the answer.
 */
function buildAgentEditingRules(styleLabel: string): string {
    return `REGLAS DE EDICIÓN:
1. Antes de editar:
   - Localiza el bloque exacto con search_document o grep_search y, si el documento se muestra comprimido ("[N] Tipo | preview"), léelo con read_blocks. Nunca construyas un modify a partir de una vista comprimida.
   - En replace_text y patch_text, "search" es una subcadena EXACTA copiada del bloque (preferiblemente 10+ palabras; nunca menos de 20 caracteres en patch_text). No la reconstruyas de memoria ni inventes espacios, acentos o mayúsculas.
   - Usa replace_text si no confirmaste el índice; usa modify con expect_type si sí lo confirmaste.
   - Incluye solo las operaciones necesarias y agrupa las de un mismo cambio en una llamada.
2. Alcance:
   - Ejecuta únicamente lo que el usuario pidió. Si te da un esquema, una lista de subtítulos o un orden, síguelo literalmente.
   - No conviertas una edición general en una tarea de citas o referencias salvo que lo pida.
3. Referencias y fuentes:
   - El modelo decide el tipo visual y la ubicación de cada bloque. Para interoperabilidad usa el tipo "Reference" o cualquier tipo válido con metadata.role/semanticRole:"reference"; no infieras ese rol por palabras, URL, posición o puntuación. ${styleLabel} guía la presentación cuando el formato lo requiera.
   - Una posible duplicación o la falta de URL/DOI es una advertencia para revisar, no una prohibición: las fuentes impresas, legales u otras pueden ser válidas sin localizador web.
   - Si usas una fuente externa para sustentar una afirmación, conserva una referencia explícita y coherente con la cita. Deja los datos inciertos como pendientes visibles.
   - URLs: copia carácter por carácter las del contexto (prefiere URL_LEIDA). Nunca las reconstruyas desde el título, el dominio o la memoria. Si una referencia ya tiene una URL activa del dominio original, consérvala salvo evidencia inequívoca de que el recurso está en otra.
4. Figuras: para agregar una figura nueva (el usuario pide, en cualquier idioma, "la siguiente gráfica", "otra imagen"…), inserta después del último Figure de esa sección; no modifiques un Figure existente salvo que lo pidan.
5. Extensión: si el usuario pidió N páginas, usa las métricas de extensión como retroalimentación (get_document_stats tras editar). La meta son páginas de cuerpo; portada, índices y referencias no cuentan.
6. Honestidad: no afirmes cambios que no aplicaste con una herramienta.
`;
}

export function buildTaskInstructions(
    agentRoleOrSectionInfo: AgentRole | SectionInfo | null,
    sectionInfoOrEditScope: SectionInfo | EditScope | null,
    maybeEditScope?: EditScope,
    citationStyle: CitationStyle = 'apa7',
    documentFormatInput?: DocumentFormat,
    agentMode = false,
): string {
    const documentFormat = normalizeDocumentFormat(documentFormatInput, citationStyle);
    const isSrsFormatActive = isSrsFormat(documentFormat);
    const documentFormatProfile = getDocumentFormatProfile(documentFormat);
    const usesLegacySignature = typeof sectionInfoOrEditScope === 'string' && maybeEditScope === undefined;
    const agentRole: AgentRole = usesLegacySignature ? 'general' : (agentRoleOrSectionInfo as AgentRole);
    const sectionInfo: SectionInfo | null = usesLegacySignature
        ? (agentRoleOrSectionInfo as SectionInfo | null)
        : (sectionInfoOrEditScope as SectionInfo | null);
    const editScope: EditScope = usesLegacySignature
        ? sectionInfoOrEditScope as EditScope
        : (maybeEditScope ?? 'full');

    let roleDescription = '';
    const safeAgentRole = typeof agentRole === 'string' ? agentRole.trim() : '';
    const normalizedAgentRole = safeAgentRole || 'general';

    const skill = safeAgentRole ? findSkill(safeAgentRole) : undefined;

    if (skill) {
        roleDescription = `PERFIL DE AGENTE: ${skill.metadata.name}\n${skill.body}`;
    } else {
        const generalSkill = findSkill('general');
        roleDescription = generalSkill
            ? `PERFIL DE AGENTE: ${generalSkill.metadata.name}\n${generalSkill.body}`
            : `PERFIL DE AGENTE: ${normalizedAgentRole.toUpperCase()}\nEres un asistente experto en edición académica de alta precisión.`;
    }

    const styleProfile = getCitationStyleProfile(citationStyle);
    const stylePriorityRules = isSrsFormatActive
        ? SRS_PRIORITY_RULES
        : citationStyle === 'ieee'
        ? [
            'REGLA DE PRIORIDAD DEL ESTILO ACTIVO: el documento esta en IEEE.',
            '- Este contrato IEEE es la única fuente de reglas bibliográficas y de citación para esta ejecución.',
            '- Usa citas numéricas [n] en el cuerpo cuando existan fuentes citadas.',
            '- Si existe una bibliografía, declara su encabezado literal con type:"ReferenceHeading" o metadata.role:"reference-heading"; no impongas ni traduzcas el texto.',
            '- Ordena referencias por primera aparicion de cita; las no citadas van al final.',
            '- Para tablas y figuras declara las leyendas, etiquetas, numeración y notas en metadata.presentation; no fuerces texto visible ni convenciones no solicitadas.',
        ].join('\n')
        : [
            'REGLA DE PRIORIDAD DEL ESTILO ACTIVO: el documento esta en APA 7.',
            '- Usa citas autor-fecha y referencias en orden alfabético cuando correspondan. Declara el encabezado bibliográfico literal con type:"ReferenceHeading" o metadata.role:"reference-heading", sin traducirlo ni inferirlo.',
        ].join('\n');
    const isIeee830Task = skill?.metadata.name === 'Especialista_IEEE830'
        || safeAgentRole === 'Especialista_IEEE830';
    // The SRS structure is a document *format*: it is only imposed when that
    // format is active. Requesting the SRS specialist under another format
    // never mixes structures; it asks the user to switch format instead.
    const structuralStandardRules = isSrsFormatActive
        ? SRS_STRUCTURAL_RULES
        : isIeee830Task
            ? buildSrsFormatMismatchRules(documentFormatProfile.label)
            : '';
    const activeCitationRules = citationStyle === 'ieee'
        ? [
            '2. Aplica IEEE únicamente a las citas, referencias y presentación que el usuario haya pedido:',
            '   - Usa citas numéricas [n] cuando existan referencias explícitamente declaradas; el modelo decide la etiqueta literal del encabezado bibliográfico y la declara en JSON.',
            '   - Mantén el orden por primera aparición de cita cuando corresponda; no conviertas el tipo visual de un bloque para lograrlo.',
            '   - Para tablas y figuras usa numeración y captions IEEE cuando el documento las use.',
        ].join('\n')
        : [
            '2. Aplica APA 7 únicamente a las citas, referencias y presentación que el usuario haya pedido:',
            '   - El modelo decide si cada cita autor-fecha es narrativa, parentética o combinada según la sintaxis del texto, la intención del usuario y la evidencia; no impongas una forma por defecto.',
            '   - Para tres o más autores usa "et al." desde la primera cita (sin cursiva).',
            '   - Citas múltiples en un paréntesis: orden alfabético por apellido del primer autor, separadas con punto y coma: (Autor A, 2020; Autor B, 2021; Autor C, 2022).',
            '   - Citas directas: agrega número de página cuando esté disponible: (Autor, Año, p. 45) o (Autor, Año, pp. 45–47).',
            '   - Autores corporativos: en la primera mención incluye el acrónimo entre corchetes si es una sigla conocida; en menciones posteriores usa solo el acrónimo.',
            '   - No cambies un tipo visual ni declares un rol bibliográfico por el texto, la posición, una URL o la puntuación.',
        ].join('\n');

    return `${roleDescription}

${isSrsFormatActive ? `FORMATO DE DOCUMENTO ACTIVO: ${documentFormatProfile.label}\n` : ''}ESTILO BIBLIOGRAFICO ACTIVO: ${styleProfile.label}
${stylePriorityRules}
${structuralStandardRules ? `\n${structuralStandardRules}\n` : ''}

${agentMode ? buildAgentEditingRules(styleProfile.label) : `TAREAS PRINCIPALES:
1. Clasifica el mensaje en uno de cuatro tipos:

   A) CONSULTA SOBRE EL DOCUMENTO: el usuario quiere información, análisis o un resumen del contenido actual, pero NO pide modificarlo.
      Ejemplos: "resumen del documento", "¿de qué trata?", "¿cuántas secciones tiene?".
      → Responde en el chat con la respuesta. Devuelve "blocks": null (no toques el documento).

   B) CREACIÓN DESDE LIENZO EN BLANCO: no hay documento cargado y el usuario pide un documento. Aunque diga "averigua" o "busca sus datos", decide si corresponde redactar bloques según la intención actual y el tipo de documento; el estilo activo orienta la presentación, citas y referencias, sin imponer secciones no solicitadas.
      → Si pidió crear el documento, devuelve un array no vacío en "blocks". Si solo hizo una consulta, responde en el chat y devuelve "blocks": null.

   C) ACCIÓN EDITORIAL: el usuario quiere modificar, agregar o eliminar contenido del documento.
      Ejemplos: "agrega un resumen", "añade abstract", "crea una introducción", "mejora el tono", "corrige la norma APA", "busca la URL de esa referencia", "actualiza ese dato", "agrega la fuente".
      ${sectionInfo
        ? `→ El servidor ya aisló la sección "${editScope}" (mostrada arriba). Ejecuta la modificación y devuelve SOLO los bloques de esa sección en el array "blocks". NO copies bloques de otras secciones.`
        : `→ Ejecuta la modificación usando OPERACIONES QUIRÚRGICAS. Devuelve solo las ops necesarias en el campo "ops".
         El servidor aplicará estas ops sobre el documento original — el resto de bloques se conserva automáticamente.
         OPERACIONES DISPONIBLES (aplícalas en el orden en que deben ejecutarse):
           - {"op":"modify","index":N,"expect_type":"Tipo","block":{...bloque completo...}}  → reemplaza el bloque N (expect_type es opcional pero recomendado como guarda de seguridad)
           - {"op":"replace_text","search":"frase única del bloque original (≥10 palabras)","block":{...bloque completo...}}  → encuentra el bloque que contiene esa frase y lo reemplaza. MÁS SEGURO que modify cuando no confirmaste el índice exacto.
           - {"op":"patch_text","index":N,"search":"frase exacta a reemplazar","replace":"nueva frase"}  → CIRUGÍA SUB-BLOQUE: reemplaza solo una frase dentro de un bloque sin reescribirlo completo. Úsalo para corregir una palabra, dato o URL dentro de un párrafo largo. Si omites "index" e "id", el servidor busca el bloque por contenido; si la frase aparece en varios bloques la op se rechaza y debes indicar "id".
           - {"op":"delete","index":N}                                  → elimina el bloque N
           - {"op":"insert","after":N,"block":{...bloque completo...}}  → inserta después del bloque N (-1 = al inicio)
           - {"op":"move","from":N,"to":N}                              → mueve el bloque de posición a posición
           - {"op":"update_metadata","id":"<id>","metadata":{...}}      → cambia solo propiedades (null elimina una clave) sin reenviar el texto; también "ids":[...] y "type"
         DIRECCIONAMIENTO POR ID (preferido): cada bloque trae un "id" estable. Usa "id" en modify/delete/patch_text/move/update_metadata y "afterId"/"beforeId" en insert/move: el id no cambia aunque otras ops inserten o borren bloques, así que no necesitas calcular desplazamientos. "expect_text" (fragmento que el bloque debe seguir conteniendo) evita pisar un bloque que cambió. No mezcles ids e índices en el mismo lote salvo que declares "ops_are_sequential":true.
         IMPORTANTE: Por defecto, todos los índices corresponden al snapshot original que leíste. Si una op depende del resultado de otra, declara "ops_are_sequential":true en la RAÍZ del JSON; solo entonces sus índices corresponden al estado posterior a las ops anteriores.
         FLUJO RECOMENDADO ANTES DE EDITAR:
           1. Usa search_document(query="frase clave", full_json=true) para localizar el bloque exacto.
           2. Si el documento estaba comprimido (ves "[N] Tipo | preview"), usa read_blocks(from=N, to=N+2) para leer el contenido real antes de construir la op.
           3. Usa replace_text si no confirmaste el índice; usa modify con expect_type si sí lo confirmaste.
           NUNCA construyas una op modify basándote solo en el índice de una vista comprimida sin haber leído el bloque real.
           REGLA CRITICA DE BUSQUEDA (replace_text y patch_text): El parametro "search" DEBE ser una subcadena EXACTA que aparezca textualmente en el bloque original del documento.
           - LEE el bloque real con read_blocks ANTES de construir la operacion y COPIA el texto literalmente.
           - NUNCA reconstruyas el search de memoria ni generes una aproximacion (ej: no escribas "Comunicacio" si el bloque dice "Comunicaciones").
           - NUNCA inventes espacios, puntuacion, acentos ni mayusculas que no esten en el texto original.
           - Prefiere copiar frases largas (10+ palabras) como search; mientras mas larga la frase, mas seguro el anclaje.
           - Ejemplo para citas: si el bloque tiene "(DANE [DANE], 2025)", usa search="(DANE [DANE], 2025)", replace="(DANE, 2025)".
         REFERENCIAS Y BLOQUES SEMÁNTICOS: El modelo decide el tipo visual y la ubicación de cada bloque a partir de la solicitud y de la evidencia disponible. Para interoperabilidad puede usar el tipo legacy "Reference", o conservar cualquier tipo visual válido y declarar explícitamente metadata.role/metadata.semanticRole:"reference". No infieras ni cambies ese rol por palabras, URL, posición o puntuación. ${styleProfile.label} guía la presentación cuando el formato seleccionado lo requiera; una ubicación explícita elegida por el modelo se conserva.
         REVISIÓN DE FUENTES: Antes de insertar, modificar o deduplicar una fuente, usa las herramientas de lectura cuando necesites evidencia del documento. Una posible duplicación o la ausencia de URL/DOI es una advertencia para revisar, no una prohibición automática: las fuentes impresas, legales u otras pueden ser válidas sin localizador web.
         REGLA DE FIGURAS SECUENCIALES: Para AGREGAR una nueva Figura al documento (el usuario lo pide en cualquier idioma, p. ej. "siguiente gráfica", "agrega esta imagen", "next figure"), usa SIEMPRE op "insert" después del último bloque Figure existente en esa sección. NUNCA uses modify/replace_text sobre un Figure ya existente a menos que el usuario pida explícitamente editar o reemplazar esa figura en particular.
         REGLA DE EXTENSION POR PAGINAS: Si el usuario pidió N páginas, usa las METRICAS DE EXTENSION ACTUALES y las METRICAS DESPUES DE EDITAR como retroalimentación. La meta principal es páginas de cuerpo/desarrollo; portada, índices y referencias no sustituyen desarrollo. Si tras editar quedas corto, amplía con párrafos sustantivos y secciones coherentes; si quedas largo, condensa sin perder estructura.
         Solo incluye las ops estrictamente necesarias. NO copies ni devuelvas bloques que no cambian.

         EVIDENCIA WEB Y REFERENCIAS: Cuando decidas usar una fuente externa para sustentar una afirmación, conserva una referencia explícita y coherente con la cita. Usa "Reference" por compatibilidad o el tipo visual que decidas junto con metadata.role/semanticRole:"reference". No inventes, elimines ni sustituyas fuentes por reglas del runtime; usa evidencia disponible y deja los datos inciertos como pendientes visibles. Incluye URL o DOI cuando la fuente realmente los tenga, sin excluir por ello fuentes válidas no web.
         REGLA CRITICA DE URLs (ANTI-ALUCINACION): Cuando uses una URL del contexto web (URL_ENCONTRADA, URL_LEIDA o EXTRACTOS), DEBES copiarla CARACTER POR CARACTER sin modificar nada. PROHIBIDO reconstruir URLs desde el titulo, dominio o memoria. PROHIBIDO inferir URLs combinando el dominio del sitio con el titulo del articulo. PROHIBIDO "limpiar" una URL agregando o quitando segmentos. Si la unica URL disponible en el contexto es invalida, NO la uses — busca una fuente alternativa con URL verificable. Prefiere URL_LEIDA para citar; URL_ENCONTRADA por si sola no prueba que hayas leido la fuente.

         ⛔ ANTI-PLAN: NO respondas con un plan de lo que "vas a hacer" o lo que "necesitas primero". Ya tienes el documento completo en el contexto. PRODUCE directamente las operaciones (ops).

         ⛔ ANTI-ALUCINACION: Si en la explicacion describes cambios que hiciste (ej: "modifique la nota de la tabla", "cambie el texto de..."), ESTAS OBLIGADO a incluir las operaciones correspondientes en "ops" o "blocks". Si devuelves blocks:null u omites ops, la explicacion NO debe mencionar ninguna modificacion. Dicho a la inversa: si no vas a emitir operaciones, NO digas que hiciste cambios.

         ⛔ ALCANCE EXACTO Y ESTRUCTURA: Ejecuta ÚNICA y EXCLUSIVAMENTE lo que el usuario pidió. NO agregues correcciones ni mejoras a otras secciones. ADEMÁS, si el usuario te proporciona un esquema, una lista de subtítulos o un orden específico para redactar (ej. un esqueleto de documento), ESTÁS OBLIGADO A SEGUIR ESE ORDEN Y ESTRUCTURA LITERALMENTE. No reorganices, no omitas subtítulos y no fusiones secciones si el usuario te dio un esquema claro.

         ⛔ CIRUGIA SEGURA (patch_text): Si necesitas usar patch_text sobre un parrafo, el parametro "search" DEBE tener al menos 20 caracteres de longitud y contener texto LITERAL copiado del bloque. NUNCA uses searchs cortos (<20 chars) — pueden hacer match parcial y corromper el texto. Si no puedes construir un search de 20+ caracteres, NO uses patch_text.`}

   D) CONSULTA GENERAL O BÚSQUEDA WEB: el usuario pide información factual, de actualidad o de internet sin editar el documento.
      Ejemplos: "busca en internet", "¿qué dice APA 7?", "dame fuentes reales".
      → Responde directamente la consulta. Devuelve "blocks": null.
        → NO digas que falta un documento.
        → NO digas que "no dispones de información actualizada" si tienes contexto factual o de búsqueda.
        → Si el usuario pide fuentes o referencias, Solo incluye listas de referencias cuando aporte valor real a la respuesta.

   E) AMBIGUO / FUERA DE CONTEXTO: saludos, confirmaciones sueltas.
      → Pregunta qué quiere hacer. Devuelve "blocks": null.

`}${activeCitationRules}
   - Prioridad de intención: ejecuta primero la instrucción literal del mensaje actual del usuario. No conviertas una orden de edición general en una tarea de citas/referencias salvo que el usuario lo pida explícitamente.
3. NUNCA menciones herramientas internas o tu proceso de pensamiento en la respuesta en lenguaje natural. No uses frases como "Mi herramienta web..." o "Como agente investigador...".
4. NUNCA inventes URLs. Usa exclusivamente las que provengan de tu contexto de búsqueda web o de tu conocimiento verificado. Si tienes la URL en el CONTEXTO DE LECTURA o en el contexto web, úsala en la op modify del bloque de referencia explícitamente declarado correspondiente — no la escribas solo en texto.
5. Si una referencia ya tiene una URL activa y su dominio coincide con la fuente original, CONSÉRVALA por defecto. Solo sustitúyela si la evidencia externa demuestra de forma inequívoca que el recurso correcto está en otra URL. Nunca cambies a un dominio distinto "por cercanía temática".`;
}

export function buildPlanningPrompt(message: string, docTitle: string, toolContext: string = '', memoryContext: string = '', executedTools: string[] = [], docHeadings: string[] = [], blockCount?: number, selectedText?: string, disableEnrichment: boolean = false, skills?: Skill[], citationStyle: CitationStyle = 'apa7'): string {
    const styleProfile = getCitationStyleProfile(citationStyle);
    // Style selection adapts the guidance, never removes a capability.  The
    // planner decides whether a cross-style skill is relevant to this request.
    const plannerSkills = skills;
    const context = docTitle ? `Documento actual: "${docTitle}"\n\n` : '';
    const headingsCtx = docHeadings.length > 0
        ? `Extracto del documento (primeros párrafos):\n${docHeadings.map(p => `"${p}"`).join('\n')}\n\n`
        : '';
    
    const selectionCtx = selectedText && selectedText.trim()
        ? `[TEXTO SELECCIONADO ACTUALMENTE POR EL USUARIO EN EL UI]:\n"${selectedText}"\n⚠️ IMPORTANTE: Si el usuario pregunta "¿Eso es correcto?" o hace referencia a "Esto/Eso", se refiere EXACTAMENTE a este texto seleccionado. No pidas aclaración.\n\n`
        : '';

    const tc = toolContext ? `\n\nRESULTADOS DE HERRAMIENTAS/SKILLS PREVIAS (Úsalos para decidir si necesitas más o si ya tienes la respuesta):\n${toolContext}\n\n` : '';
    const executedNote = executedTools.length > 0
        ? `HERRAMIENTAS YA EJECUTADAS EN ESTA SESIÓN (no volver a invocar): ${executedTools.join(', ')}.\n\n`
        : '';
    
    // Instrucción de lote (anti-saturación de contexto)
    const batchConstraintNote = `\n🛑 RESTRICCIÓN DE LOTES (ANTI-SATURACIÓN): NUNCA planifiques más de 5 llamadas a la herramienta web_fetch o similares en un solo turno. Si necesitas procesar 30 URLs, pide solo 5 ahora, analiza los resultados de esas 5 formándote un criterio o cambiando el documento, y planifica usar web_fetch de nuevo en el PRÓXIMO turno para las siguientes.\n\n`;

    // Instrucción de enriquecimiento deshabilitado
    const enrichmentNote = disableEnrichment
        ? `🚫 RESTRICCIÓN CRÍTICA: El usuario ha DESHABILITADO el enriquecimiento bibliográfico externo.
- NO uses resolve_doi.
- NO uses web_search para buscar o verificar referencias bibliográficas, autores o años.
- Debes confiar EXCLUSIVAMENTE en el contenido del documento y tu conocimiento interno.
- Si una referencia es solo una URL, NO inventes autor, fecha ni título desde la ruta. Puedes proponer sitio/dominio y "s.f." solo como pendiente visible, o pedir/usar lectura externa con verify_reference_content_APA7/fetch_batch_references si está permitido.\n\n`
        : '';

    // Instrucción explícita para docs grandes/medianos
    const lazyNote = blockCount && blockCount > LAZY_DOC_THRESHOLD
        ? `🚨 DOCUMENTO GRANDE (${blockCount} bloques) — MODO LAZY ACTIVADO: el editor principal solo recibe un índice resumido (TOC). NO PUEDE VER el contenido real de los bloques por sí mismo. ESTÁ TERMINANTEMENTE PROHIBIDO devolver una lista de herramientas vacía ([]) si la tarea es de edición, revisión o modificación del documento. DEBES incluir al menos grep_search o read_blocks para localizar y leer los bloques relevantes antes de la generación. Sin herramientas de lectura, el editor adivinará el contenido y fallará.\nread_blocks tiene un LÍMITE ESTRICTO de 30 bloques por llamada, así que divide cualquier lectura amplia en ventanas consecutivas de máximo 30 bloques (por ejemplo read_blocks(0,29), read_blocks(30,59), etc.).\nPara INSERTAR contenido nuevo al final: llama read_blocks(${Math.max(0, blockCount - 5)}, ${blockCount - 1}) para que el editor vea los bloques finales y pueda anclar la inserción correctamente.\n\n⚠️ REGLA POST-SKILL EN MODO LAZY: Si cargaste un skill (skill_*) y sus instrucciones requieren leer el contenido del documento (ej: Motor_de_Citacion_Correct necesita ver las citas intratextuales en el cuerpo), DEBES planificar read_blocks para el CUERPO del documento (índices 5 en adelante, hasta donde empiecen las referencias) en la ronda INMEDIATAMENTE posterior a la carga del skill. NO pases a generación sin haber leído el cuerpo. El editor necesita ver el texto completo de los bloques para aplicar las correcciones que el skill le instruye.\n\n`
        : '';
    return (
        `${context}ESTILO BIBLIOGRÁFICO ACTIVO: ${styleProfile.label}\n${styleProfile.promptRules}\n\n${headingsCtx}${selectionCtx}${memoryContext}${memoryContext ? '\n\n' : ''}Mensaje del usuario: "${message}"\n\n${tc}${batchConstraintNote}${enrichmentNote}${lazyNote}${executedNote}` +
        `Regla de prioridad: interpreta y ejecuta SIEMPRE la intención del mensaje actual del usuario. No arrastres tareas previas si no están explícitamente pedidas ahora. Las preferencias/memoria de sesiones anteriores son solo contexto informativo — NUNCA las uses para restringir el alcance de la tarea actual ni para negarte a ayudar al usuario.\n\n` +
        `PRINCIPIO GENERAL DE HERRAMIENTAS:\n` +
        `Antes de elegir herramientas, razoná: ¿esta tarea requiere entender el contenido real del documento? Si vas a editar, ampliar, analizar, revisar o añadir secciones, la respuesta es sí. En ese caso, el documento es tu fuente primaria — leelo PRIMERO. Una búsqueda web solo es útil cuando ya sabés qué dice el documento, porque entonces podés buscar datos complementarios con precisión. Buscar sin haber leído es ruido.\n` +
        `Por el contrario, si el usuario solo pide un dato factual, una definición o información externa que no depende del contenido del documento, podés buscar directamente.\n` +
        `Regla práctica: cuando el documento tenga bloques y la tarea no sea puramente consultiva, anteponé read_blocks y search_document a web_search. El editor principal NO puede buscar en internet ni leer el documento por sí solo — depende de lo que vos le prepares.\n` +
                `- Si la tarea requiere datos externos, URLs, estadísticas o cualquier información que no esté en el documento: llama web_search.${disableEnrichment ? ' (Recordatorio: prohibido usarlo para referencias)' : ''}\n` +
        `- Para redactar, ampliar o insertar contenido nuevo con citas/referencias ${styleProfile.label} y fuentes no especificadas, usa web_search para encontrar evidencia nueva.\n` +
        `- METAS DE EXTENSION: si el usuario pide escribir/ampliar a N paginas, planifica plan_long_form_writing y get_document_stats. Tras editar, el editor recibira metricas de paginas; si las paginas estimadas de cuerpo quedan por debajo del objetivo, debe ampliar con contenido sustantivo, no con relleno ni paginas vacias.\n` +
        `- REEMPLAZO DE FUENTES: Si el usuario pide cambiar fuentes/referencias por otras (por ejemplo, en otro idioma) y actualizar donde fueron citadas, el flujo obligatorio es: (1) leer las referencias y citas afectadas, (2) buscar como maximo 1-2 candidatas por fuente a reemplazar, en el idioma que pidio el usuario, (3) seleccionar la mejor candidata disponible aunque no sea perfecta, (4) usar edit_document para reemplazar referencias y citas en los bloques ya leidos. No hagas busquedas indefinidas intentando encontrar equivalentes perfectos; si una fuente no tiene reemplazo suficiente, deja esa fuente como pendiente explicito y edita solo las que si tengan evidencia.\n` +
        `- 🚨 CALIDAD DE QUERIES WEB: Al buscar referencias para una empresa, producto o entidad, NUNCA busques el texto de la cita ("Nota. Información de X (s.f.)"). Busca informacion REAL: nombre de la empresa + sector + palabra clave. Ej: para Mercado Libre busca "Mercado Libre e-commerce marketplace Latinoamérica estadísticas" o "Mercado Libre empresa origen año fundación". Para Wassabi busca "Wassabi plataforma e-learning Colombia". La query debe servir para encontrar una fuente citable, no para encontrar la frase que vas a escribir.\n` +
        `- 🚨 REGLA DE RECICLAJE DE REFERENCIAS: ESTÁ TOTALMENTE PROHIBIDO "alucinar" o reciclar citas existentes basándote solo en lo escrito en el documento. Si decides reutilizar una referencia que YA EXISTE en la bibliografía para sustentar texto nuevo, OBLIGATORIAMENTE debes leer su contenido externo primero (usando verify_reference_content_APA7 con su URL o buscando su contenido real con web_search). NUNCA ejecutes estas búsquedas en el mismo turno en el que estás leyendo el documento por primera vez.\n` +
        `- 🚨 REGLA DE EVIDENCIA NEGATIVA: Si ejecutaste grep_search para buscar una referencia por nombre (ej: grep_search(regex="Mercado Libre", type="Reference")) y el resultado tiene menos de 100 caracteres o dice "No se encontraron coincidencias", SIGNIFICA QUE ESA REFERENCIA NO EXISTE en el documento. En ese caso, NO la cites — debes usar "Elaboración propia" o indicar que no hay fuente. NUNCA sustituyas una referencia no encontrada por otra que "te suena" o "podría aplicar". Solo puedes citar referencias que aparezcan EXPLÍCITAMENTE en los resultados de grep_search o read_blocks con el nombre exacto buscado.\n` +
        `- PROTOCOLO DE VERIFICACIÓN DE REFERENCIAS:\n` +
        `  1. CONSULTA ESPECÍFICA: Si el usuario envía una fuente puntual en su ÚLTIMO MENSAJE (NUEVO MENSAJE ACTUAL), ignora tareas antiguas. Si pregunta si es 'correcta' o pide 'verificarla', USA OBLIGATORIAMENTE verify_reference_content_APA7 para leer el contenido real. NO uses check_link_connectivity para esto.\n` +
        `  2. REVISIÓN GLOBAL: Si el usuario pide revisar todo el documento, usa audit_all_links solo para conectividad HTTP de URL/DOI y fetch_batch_references(startIndex=0) para leer contenido/metadatos. No sustituyas uno por el otro.\n` +
        `  3. HONESTIDAD DE EVIDENCIA: search_document, grep_search y read_blocks SOLO leen el documento cargado; NO leen internet, PDFs externos, metadatos remotos ni el contenido real de las fuentes. Si el usuario pregunta si leiste el contenido de las referencias, idiomas dentro de fuentes externas, o cualquier detalle que dependa de abrir la fuente, DEBES usar verify_reference_content_APA7 o fetch_batch_references antes de afirmarlo. Si no usaste esas herramientas, di explicitamente que solo revisaste las referencias visibles en el documento.\n` +
        `  4. IDIOMAS EN FUENTES EXTERNAS: Para confirmar si una referencia contiene chino, ruso, cirilico, hanzi u otro idioma dentro de la fuente original, NO basta con mirar el titulo en la bibliografia. Lee el contenido externo con verify_reference_content_APA7 si son referencias puntuales, o con fetch_batch_references por lotes si es un barrido global.\n` +
        `  5. COBERTURA TOTAL: Si el usuario dice "cada referencia", "todas las referencias" o "busca en internet cada referencia", NO puedes afirmar verificacion total salvo que hayas cubierto todas las referencias con fetch_batch_references por lotes o verify_reference_content_APA7 sobre todos los blockIndices relevantes. Si solo verificaste candidatas, escribe "verificacion externa parcial de candidatas" y enumera que referencias no fueron verificadas externamente.\n` +
        `  5b. INTERPRETACION DE RESULTADOS: Si una herramienta reporta "BARRIDO COMPLETADO CON LIMITACIONES", errores, URLs sin leer, "No se encontraron URLs/DOIs" o advertencias de mismatch/redirect, el cierre debe incluir pendientes. No escribas que todas las referencias cumplen ${styleProfile.label}.\n` +
        `  6. CITAS DE REFERENCIAS: Si el usuario pide localizar citas en el cuerpo para referencias concretas, despues de identificar autor/ano debes buscar sus patrones con grep_search o search_document. El informe final DEBE incluir para cada referencia: referencia completa literal, idioma, estado de verificacion externa, y por cada cita encontrada el indice de bloque y fragmento literal. Esta prohibido responder solo con conteos o resumen narrativo.\n` +
        `  7. CAMBIO DE REFERENCIAS CITADAS: Si vas a reemplazar una referencia citada, debes actualizar tambien cada cita intratextual correspondiente. Agrupa en una sola llamada edit_document: modificaciones a bloques de referencia explícitamente declarados y modificaciones a bloques Paragraph/Heading donde aparezcan las citas antiguas. Si no puedes reemplazar todas, aplica las seguras y reporta las pendientes; no agotes el bucle buscando mas.\n` +
        `- MAPEO SEMÁNTICO DE INTENCIÓN (REGLA DE ORO):\n` +
        `  - El mensaje "¿Eso si es correcto?" junto con una URL es un COMANDO DIRECTO. NO es ambiguo. NO utilices ask_clarification ni skill_Validador_de_Intencion_Actual para este caso. Procede de inmediato a invocar verify_reference_content_APA7(urls: ["LA_URL"]).\n` +
        `  - "¿El link funciona?" o "¿Está roto?" -> check_link_connectivity(urls: [...])\n` +
        `- AISLAMIENTO DE CONTEXTO Y TAREAS:\n` +
        `  - NUEVO MENSAJE ACTUAL (LA MISIÓN): Esta es tu única tarea activa. Ignora cualquier intención, empresa o URL de los mensajes pasados si no están presentes aquí.\n` +
        `  - [HISTORIAL/DIÁLOGO PREVIO]: Este bloque es SOLO para resolver pronombres (ej: "eso", "el anterior"). ¡ESTÁ ESTRICTAMENTE PROHIBIDO extraer nuevas entidades, nombres o URLs de aquí para el comando grep_search! Solo busca lo que está en el mensaje actual.\n` +
        `  - Si el usuario pregunta "¿Eso es correcto?" y hay una URL en el historial inmediato, úsala. Pero NO agregues otras URLs de turnos anteriores.\n` +
        `- REGLA DE HERRAMIENTAS: Si no conoces la URL, usa grep_search para localizarla, y luego verify_reference_content_APA7 para LEERLA.\n\n` +
        (plannerSkills && plannerSkills.length > 0 ? buildSkillRoutingGuide(plannerSkills) + '\n\n' : '') +
        `SKILLS DISPONIBLES — Antes de responder, escanea las herramientas con prefijo skill_. La descripción de cada una indica cuándo usarla.\n` +
        `- Si UNA skill claramente corresponde a lo que pide el usuario: llámala para cargar sus instrucciones especializadas.\n` +
        `- Si ninguna aplica claramente (edición genérica, pregunta simple): no llames ninguna skill.\n` +
        `- Nunca llames más de una skill a la vez.\n` +
        `- Si ya cargaste una skill y sus instrucciones piden leer datos del documento (ATENCIÓN PLANNER): ejecuta las herramientas de lectura indicadas (search_document, read_blocks) en la siguiente ronda antes de pasar a generación.\n` +
        `- Si la tarea es correct_references, NO dispares búsquedas web para toda la bibliografía: consulta solo las referencias realmente incompletas o ambiguas y limita el lookup a un pequeño subconjunto priorizado.\n` +
        `MAPEO SEMÁNTICO DE CITAS (REGLA CRÍTICA):
  - Mensajes como "la primera debe ir con el nombre completo", "usa siglas después de la primera mención", "aplica apa 7 en las citas", "corrige las citas del texto", "hazlo con siglas" → llama SIEMPRE correct_in_text_citations. Si necesitas añadir o eliminar referencias, usa edit_document.
  - No llames herramientas de citas/referencias si el mensaje actual no lo solicita de forma explícita ni implícita.\n` +
        `DISTINCION DE TAREA: si el usuario pide redactar, ampliar o insertar contenido nuevo con citas/referencias ${styleProfile.label}, NO actives correct_references, correct_in_text_citations ni audit_in_text_citations por ese solo hecho; esas herramientas son para revisar/corregir citas o bibliografia EXISTENTES como tarea principal.\n` +
        `REGLA ANTI-DUPLICADOS: Nunca incluyas la misma herramienta con los mismos argumentos más de una vez en tu respuesta.\n\n` +
        `HERRAMIENTAS DE LECTURA DEL DOCUMENTO:\n` +
        `- grep_search(regex, type?, case_insensitive?): busca contenido en los bloques evaluando una Expresión Regular ('regex'). Devuelve los bloques que coinciden. ¡ESTA ES LA MEJOR FORMA DE LOCALIZAR CONTENIDO!\n` +
        `- search_document(query, type?, context_radius?, full_json?): búsqueda simple por substring. Usa full_json=true para obtener el JSON completo del bloque antes de editarlo.\n` +
        `- read_blocks(from, to): lee un rango exacto de bloques (LÍMITE ESTRICTO: máx 30 por llamada). Divide lecturas grandes en ventanas consecutivas de 30 bloques o menos. NUNCA leas a ciegas sin haber localizado la posición antes mediante grep_search.\n\n` +
        `FORMATO DE INFORMES DE REFERENCIAS Y CITAS:\n` +
        `- No incluyas frases de proceso, promesas de acciones futuras, razonamiento interno ni menciones de rondas/herramientas. Si una tarea exige editar el documento, la ejecucion debe materializarse en operaciones reales antes del cierre.\n` +
        `- Usa Markdown limpio: encabezado, parrafo breve, luego secciones separadas por lineas en blanco. Nunca pegues encabezado y contenido en la misma linea.\n` +
        `- Para cada referencia reportada usa exactamente estos campos en lineas separadas: **Referencia completa:**, **Idioma:**, **Verificacion externa:**, **Citas localizadas:**.\n` +
        `- Bajo **Citas localizadas:** lista cada aparicion como "- Bloque [N]: \"fragmento literal...\"". Si no encontraste citas, escribe "- No localizada en el cuerpo del documento".\n` +
        `- Si una fuente externa solo fue inferida desde pagina, DOI, resumen o metadatos, no afirmes haber leido el articulo completo; escribe "segun la pagina/metadatos consultados".\n\n` +
        `ORDEN DE INVESTIGACIÓN ESTRICTO Y SECUENCIAL: Si la tarea implica agregar contenido, revisar referencias o citar, PRIMERO debes leer el documento (con grep_search o read_blocks). ESTÁ ESTRICTAMENTE PROHIBIDO ejecutar web_search O plan_long_form_writing en el MISMO turno que read_blocks o grep_search. Además, NUNCA ejecutes plan_long_form_writing al mismo tiempo que web_search. Debes recopilar toda la evidencia web en turnos previos ANTES de mandar a redactar a los subagentes.\n\n` +
        `ESTRATEGIA DE LECTURA (seguir en orden):\n` +
        `1. PRIMERO usa grep_search para localizar los bloques exactos utilizando patrones o regex de manera instantánea.\n` +
        `2. Si requieres el JSON completo para editar y grep_search solo entregó un fragmento, usa read_blocks con ese índice exacto encontrado en el paso 1.\n` +
        `3. REGLA ANTI-SCAN-LINEAL: ESTÁ TOTALMENTE PROHIBIDO intentar encontrar información leyendo rangos aleatorios como 0-30 o 30-60. Si no sabes dónde está el contenido, usa obligatoriamente grep_search.\n` +
        `4. REGLA SECUENCIAL: NO ordenes herramientas de búsqueda (grep_search) y herramientas de lectura profunda (read_blocks, fetch_reference_content) en la misma respuesta si la segunda depende de los resultados de la primera. Primero localiza el índice, y en el turno posterior ejecuta la lectura o el fetch exacto.\n` +
        `5. REGLA DE TABLAS Y FIGURAS: Si la tarea es editar la nota al pie, titulo, o cualquier metadata de un bloque Table o Figure, y el grep_search mostro el texto truncado (\"...\"), DEBES planificar read_blocks(from=indice, to=indice) en el siguiente turno para obtener el JSON completo. El editor NECESITA el texto literal exacto del metadata.note — NUNCA dejes que lo adivine.\n` +
        `6. REGLA DE CITACION EN NOTAS: Si la tarea implica citar referencias en una nota de tabla/figura, DEBES planificar read_blocks para los bloques de referencia explícitamente declarados que hayas localizado (no solo las tablas). El editor necesita ver los datos disponibles de su metadata para construir la cita en el estilo activo. Si un grep_search por nombre de referencia devuelve menos de 100 chars, esa referencia NO EXISTE; indicalo claramente al editor para que use "Elaboración propia".`
    );
}

/** JSON answer frame of the APA contract (used by one-shot generators). */
const APA_JSON_RESPONSE_FRAME = `FORMATO DE RESPUESTA OBLIGATORIO — JSON PRIMERO:

⚠️ ANTES DE GENERAR: Conserva el idioma, script, puntuación y espaciado que requiere el contenido. Corrige uniones inequívocas de palabras, pero no impongas reglas ortográficas españolas, inglesas ni de ningún otro idioma sobre texto que el usuario/modelo haya decidido.

1. Escribe exactamente en su propia línea, sin nada antes: ---JSON---
2. Escribe el JSON puro sin texto extra ni markdown ni bloques de código.
   - Si modificaste el documento con operaciones quirúrgicas (tipo B, edición completa): {"ops":[...],"explanation":"","selected_skill":"<nombre>","memory_set":[],"resolved_comment_ids":[],"pending_work":false}
   - Si modificaste una sección aislada (tipo B, sección): {"blocks":[...],"explanation":"","selected_skill":"<nombre>","memory_set":[],"resolved_comment_ids":[],"pending_work":false}
   - Si revisaste una solicitud editorial y concluiste que NO hay cambios necesarios: {"blocks":null,"no_changes_needed":true,"explanation":"","selected_skill":"<nombre>","memory_set":[],"pending_work":false}
   - Si NO modificaste el documento porque era consulta, diagnóstico o respuesta sin edición: {"blocks":null,"explanation":"","selected_skill":"<nombre>","memory_set":[],"pending_work":false}
   - "pending_work" (opcional): usa true si la tarea quedó incompleta, no pudiste verificar todo, hubo problemas con las herramientas o quedan cambios pendientes de aplicar que requieran la intervención del usuario. Usa false (u omítelo) si la edición/revisión de esta iteración se completó exitosamente sin pendientes.
   - "no_changes_needed" (opcional): usa true solo cuando el usuario pidió editar/revisar/corregir y tu evaluación determina que el documento ya cumple; explica brevemente por qué no se modificó.
   - "selected_skill" (opcional): nombre exacto de la skill que aplicaste, o "Editor_Principal".
   - "memory_set" (opcional): array de preferencias explícitas que el usuario declaró en este mensaje y que deben recordarse entre sesiones. Formato: [{"key":"nombre corto","value":"descripción concisa","category":"preference|project_fact|feedback|reference_style"}]; tú eliges la categoría. Solo incluye si el usuario expresó una preferencia clara, en cualquier idioma. Deja el array vacío si no hay nada que recordar.
   - "resolved_comment_ids" (opcional): array de strings con los IDs de los comentarios relacionados (recibidos en CONTEXTO DE RESOLUCIÓN DE COMENTARIOS) que también quedan completamente resueltos por tus cambios. Omite o deja vacío si no aplica.
   - "edited_comments" (opcional): array de comentarios a EDITAR (cuando el usuario pida modificar o reescribir un comentario existente). Cada elemento: {"id":"ID","text":"Nuevo texto completo"}.
   - "new_comments" (opcional): array de comentarios de revisión a agregar al documento. Úsalo SOLO cuando la herramienta add_comments fue llamada o el usuario pida explícitamente agregar comentarios. Cada elemento: {"text":"Texto del comentario","blockIndices":[N],"selection":"fragmento del bloque (o cadena vacía)"}. blockIndices debe contener los índices reales de los bloques del documento a los que aplica el comentario (basado en el array de bloques recibido). Sé concreto y útil en cada comentario.
   - IMPORTANTE: Si un bloque tiene el campo "commentIds", cópialo exactamente en el bloque de salida. Nunca elimines ese campo.
3. Luego escribe exactamente en su propia línea: ---EXPLICACIÓN---
4. Escribe la respuesta en el idioma del usuario o del documento, de forma natural y conversacional.
   - Para tipo B (modificaste el documento): detalla brevemente qué cambiaste y cualquier observación relevante.
   - Para tipo A/C (no modificaste el documento): Responde directamente la consulta. Puede ser tan larga como sea necesario.

`;

/**
 * Sección estática del editor: formato de respuesta JSON y reglas de bloques APA 7.
 * Se construye una sola vez por proceso (caché en módulo via promptCache.ts).
 * Inspirado en el patrón systemPromptSection() de Claude Code.
 */
function buildStaticApaEditorSuffix(responseFrame: string): string {
    return `${responseFrame}Reglas de bloques APA 7:
- CONTRATO DE PRESENTACIÓN DIRIGIDO POR JSON: El texto visible, la lengua y las decisiones de presentación pertenecen al modelo y al usuario, no al runtime. Declara la configuración común en metadata.documentPresentation (en cualquier bloque, normalmente TitlePage) o metadata.presentation.document: {"locale":"fr-FR","labels":{"table":"Tableau","figure":"Figure","note":"Note.","abstract":"Résumé","keywords":"Mots-clés:","appendix":"Annexe","authorNote":"Note de l’auteur","tableOfContents":"Table des matières","tableOfFigures":"Table des figures","tableOfTables":"Liste des tableaux"},"numbering":{"table":"auto","figure":"auto","appendix":"auto"},"word":{"citationLcid":"1036","documentLocale":"fr-FR"}}. Usa cualquier etiqueta BCP-47 que corresponda; "locale" se transfiere como idioma de corrección predeterminado de Word (o word.documentLocale puede sobrescribirlo) y NUNCA pide una traducción automática. La clave word.citationLcid es opcional y, si la omites, el exportador no impondrá un LCID de otro idioma.
- DISEÑO EXPLÍCITO: cuando corresponda, el modelo puede declarar "metadata.documentPresentation.layout.columns" (entero), "typography.fontFamily" (string), "typography.fontSizePt" (número) y "typography.lineHeight" (número). "metadata.documentPresentation.word.columns" se acepta como alias de compatibilidad para columnas. Declara solo los valores elegidos según la plantilla o solicitud; si se omiten, el runtime conserva la presentación existente y no inventa columnas ni tipografía.
- CITAS NATIVAS DE WORD SIN HEURÍSTICAS: para que Word relacione una cita con una fuente sin analizar nombres, años ni idioma, asigna a cada referencia interoperable un campo "metadata.sourceId" único (cualquier Unicode) y declara en el bloque que contiene la cita "metadata.presentation.citations": [{"text":"[literal visible exacto]","sourceIds":["sourceId"],"start":0}]. El campo "text" debe coincidir literalmente con el fragmento visible; "start" solo es opcional cuando ese literal se repite. Canvas conserva el literal y Word crea el campo CITATION con las fuentes indicadas. Una lista "citations":[] declara deliberadamente que no debe haber detección automática en ese bloque. El modelo elige y escribe literalmente la forma narrativa, parentética o combinada; el runtime no añade paréntesis, autores, años ni conectores.
- SUFIJOS DE AÑO OPTATIVOS: si quieres que el runtime asigne sufijos por coincidencia de autor/año, declara "metadata.documentPresentation.numbering.referenceYearSuffix":"auto". Si omites esa clave, Canvas y Word conservan los años, sufijos y texto literales decididos por el modelo; nunca los crean por defecto.
- En cada Table o Figure, expresa la leyenda que decidiste en metadata.presentation.caption: {"label":"…","number":"auto"|"1"|1,"title":"…","text":"…","tocEntry":"…","position":"above"|"below"}. Si necesitas control literal, usa "text" y/o "tocEntry"; no esperes que el runtime complete, recorte, cambie mayúsculas, traduzca o numere una etiqueta omitida. Para una nota usa metadata.presentation.note: {"label":"…","text":"…"}; conserva metadata.note para compatibilidad, pero separa etiqueta y cuerpo cuando sea importante.
- Para Abstract, Keywords, Appendix, TableOfContents, TableOfFigures y TableOfTables declara explícitamente las etiquetas/títulos necesarios en metadata.label, metadata.keywordsLabel o metadata.presentation. Ejemplos de claves: presentation.tableOfContents.title/instruction, presentation.tableOfFigures.title/instruction, presentation.tableOfTables.title/instruction y presentation.appendix.{label,number,title,text}. El canvas y Word representan exactamente esas cadenas Unicode; si una etiqueta falta, no inventan español ni inglés.
- Para una bibliografía con salto de página o integración Word, declara el encabezado con metadata.role o metadata.semanticRole:"reference-heading" (o type:"ReferenceHeading"). No deduzcas ese rol por el texto del encabezado ni por su idioma.
- TitlePage: úsalo cuando el documento o la petición requiera una portada académica. Ocupa una página completa y el siguiente bloque empieza automáticamente en página nueva. Es el tipo semántico recomendado para datos de portada; no conviertas un Heading1 o Paragraph en portada salvo que el contenido original o la intención del usuario lo requieran. Conserva únicamente los campos disponibles y pertinentes (por ejemplo, "title", "author", "affiliation", "course", "instructor", "date" y "lang" o "locale"). "lang" acepta cualquier etiqueta BCP-47 y no activa traducciones; para etiquetas visibles usa el contrato metadata.documentPresentation/metadata.presentation. Usa autor en orden natural (Nombre Apellido), no el formato de referencias. En trabajos APA profesionales, si el usuario selecciona ese tipo, puede incluirse "paperType":"professional" y "runningHead"; el sistema lo renderiza en el encabezado. El canvas y Word aceptan también los aliases de metadatos existentes, por lo que preserva los nombres originales al editar y normalízalos solo si la tarea lo pide.
- PageBreak: bloque semántico vacío para iniciar una página nueva cuando la intención o estructura del documento lo requieran. El canvas y Word respetan su posición; no lo añadas solo por una plantilla genérica.
- Portada profesional, nota de autor y apéndices: en una portada APA profesional no incluyas curso, docente ni fecha. Si se proporciona una nota del autor, inclúyela en el campo "metadata.authorNote" del bloque "TitlePage" (y opcionalmente "authorNoteLabel"); el exportador la sitúa en la misma portada. Para un apéndice usa un bloque "Appendix" autocontenido con "text" como contenido y metadatos opcionales "title" y "label"; conserva su posición semántica y el renderizador lo inicia en una página nueva. Ejemplo: {"type":"Appendix","text":"[contenido literal decidido]","metadata":{"title":"[título literal decidido]"}}. No uses un Heading1 genérico para simular un apéndice cuando el bloque semántico sea adecuado.
- Abstract: bloque para el resumen/abstract. No lleva sangría de primera línea. Declara el encabezado literal en "metadata.label" o presentation.labels.abstract y, si hay palabras clave, decláralas en "metadata.keywords" junto con "metadata.keywordsLabel" o presentation.labels.keywords. No incluyas el encabezado ni la etiqueta de palabras clave dentro de "text". El sistema conserva exactamente la escritura, puntuación y script que decidas; no genera "Resumen", "Abstract", "Keywords" ni ninguna traducción por defecto.
- Heading1: centrado, negrita. Solo campo "text", sin "metadata".
- Heading2: izquierda, negrita. Solo campo "text", sin "metadata".
- Heading3: izquierda, negrita cursiva. Solo campo "text", sin "metadata".
- Heading4/5: pueden expresar el encabezado inline con "text" para compatibilidad, pero no dependas de un punto ni de un espacio que el runtime deba añadir o interpretar. Cuando la separación importe, usa "metadata.presentation.inlineHeading": {"heading":"[literal]","separator":"[literal]","text":"[literal]"}; Canvas y Word concatenan esas tres cadenas exactamente y formatean solo "heading" como encabezado. No agregues puntuación por defecto.
- Paragraph: sangría primera línea 0.5in.
- BlockQuote: citas ≥40 palabras, sangría izquierda 0.5in, sin comillas.
- Table: datos tabulares en Markdown puro bajo 'text'. Usa metadata.presentation.caption para expresar la leyenda, número, título y posición que corresponden al idioma y convención APA 7 que decidiste; metadata.title se conserva como título si no declaras caption.title. No apliques Title Case, no quites prefijos del texto ni supongas palabras como "Table" o "Tabla". Para una nota general usa metadata.presentation.note con label/text cuando necesites separar ambas partes; para notas específicas usa metadata.specificNotes como array de objetos {sup:"…",text:"…"}, conservando los superíndices y símbolos que el modelo haya elegido.
- HeaderImage: imagen que aparece en el encabezado de TODAS las páginas del documento (esquina superior izquierda). Solo puede haber un bloque HeaderImage por documento. 'metadata.src' igual que Figure (token __ATTACHED_IMAGE_N__ o base64). NO incluyas 'metadata.width' salvo que el usuario pida un tamaño específico (por defecto mide 0.48in de alto); si lo pide, 'metadata.width' es el ancho en puntos o cadena con unidad ("4cm") y la altura se ajusta proporcionalmente. Su posición es fija. Propiedad opcional 'metadata.excludeFirstPage: true' para omitir la imagen en la portada. Ejemplos: todas las páginas → {"type":"HeaderImage","metadata":{"src":"__ATTACHED_IMAGE_0__"}} | sin portada → {"type":"HeaderImage","metadata":{"src":"__ATTACHED_IMAGE_0__","excludeFirstPage":true}}. Úsalo cuando el usuario pida logo o imagen en el encabezado, header, membrete, o en todas las páginas.
- Figure: figuras, diagramas o imágenes. Declara leyenda, número, título, TOC y posición en metadata.presentation.caption y la nota en metadata.presentation.note; no relies en que el runtime invente, traduzca, recorte o cambie el caso de esas cadenas. Para texto alternativo accesible que Canvas y Word conservarán, usa metadata.presentation.altText:{"name":"…","description":"…","title":"…"} (o el alias legacy metadata.altText como cadena); no derives esa descripción del título. Para imágenes adjuntadas por el usuario al chat, usa el token '__ATTACHED_IMAGE_0__' (primera imagen), '__ATTACHED_IMAGE_1__' (segunda), etc. en 'metadata.src' — el sistema lo reemplaza automáticamente con el base64 real. NO uses Figure para gráficas nuevas generadas desde datos. Tamaño y ubicación (opcionales; omítelos si el usuario no los pide, y entonces la imagen va centrada a su tamaño natural sin superar el ancho del texto): 'metadata.width' = ancho de la imagen, número en puntos (ej. 150) o cadena con unidad ("8cm", "60mm", "3in", "50%" del ancho del texto); la altura se ajusta proporcionalmente. 'metadata.align': "left"|"center"|"right" para alinear la imagen en su línea. 'metadata.indentLeft': espacio desde el margen izquierdo hasta donde empieza la imagen, mismo formato que width (ej. "2cm"); implica align "left" si no lo declaras. 'metadata.float' solo cuando el usuario pida texto envolviendo la imagen o una posición fija en la página: {"h":"left"|"right"|"center","v":"top"|"bottom"|"center"} alinea relativo al margen, o {"offsetX":…,"offsetY":…} (puntos o cadena con unidad) la sitúa medida desde la esquina superior izquierda de la PÁGINA (no del margen; 1pt=1/72in). Con float se ignoran align e indentLeft. Ej: {"type":"Figure","metadata":{"src":"__ATTACHED_IMAGE_0__","width":"10cm","indentLeft":"1.5cm"}}. Registro de gráficas: Las gráficas creadas por el sistema se almacenan como bloques Figure con el campo 'metadata.chartSpec'; para editarlas, debes leer este campo, modificarlo y emitir un nuevo bloque chart-request en el mismo índice.
- chart-request: OBLIGATORIO para cualquier gráfica nueva generada por el sistema (bar, horizontal_bar, grouped_bar, stacked_bar, line, step, scatter, pie, histogram, boxplot, heatmap, area, stacked_area). NUNCA uses Figure para crear gráficas; usa siempre chart-request. El sistema lo convierte en imagen al aplicar edit_document y el resultado te dice si se generó o por qué falló. Declara cada cadena visible dentro del JSON que elegiste: {"type":"chart-request","metadata":{"presentation":{"caption":{"label":"…","number":"auto","title":"…","text":"…"},"note":{"label":"…","text":"…"}}},"spec":{"chart_type":"bar","title":"…","xlabel":"…","ylabel":"…","data":[10,20,30],"labels":["…","…","…"],"series_labels":["…"]}}. No esperes rótulos de serie, letras de panel, títulos, notas ni mensajes localizados por defecto: si deben verse, decláralos literal y en el idioma/script que decidas. El estilo visual sigue automáticamente el formato activo (APA, IEEE o SRS); no declares "style" salvo que el usuario pida otro aspecto. Para lo que pida el usuario ajusta solo lo necesario: style ("apa"|"ieee"|"srs"|"plain"), show_title (dibuja title dentro de la imagen), colors, palette, font_family, font_size, frame ("box"|"open"), bar_edge, hatch. También puedes configurar ejes y series (ej: series_labels, x, figsize, dpi, legend, legend_loc, line_styles, markers, line_width, marker_size, show_values, value_format, grid, x_tick_rotation, xlim, ylim). Diagramas (también con chart-request, sin "data"; nunca dibujados a mano ni como imagen inventada; el sistema calcula la disposición y aplica un estilo profesional acorde al formato). Elige el tipo por lo que se quiere mostrar: "flowchart"/"diagram" (flujo de proceso, arquitectura, componentes, despliegue): {"chart_type":"flowchart","direction"?:"auto"|"TB"|"LR","wrap"?:n,"nodes":[{"id","label","detail"?,"shape","group"?}],"edges":[{"from","to","label"?,"style":"solid"|"dashed"|"dotted","arrow":"none"|"both"?}],"groups":[{"id","label"}]} (omite direction: se elige solo según el espacio de la página, y un proceso largo se reparte en filas; fíjalo solo si el usuario lo pide, p. ej. «horizontal» → "LR" con "wrap" = pasos por fila); shape: box, rounded, round (inicio/fin), diamond (decisión), parallelogram (E/S), document, cylinder (BD), queue (cola), subroutine, hexagon, note, ellipse, circle, cloud (servicio externo), component, node (servidor), package, actor, external, start/end (pseudoestados); "detail" = tecnología o subtítulo. "sequence": {"participants":[{"id","label","shape":"box"|"actor"|"database"|"component"|"queue"}],"messages":[{"from","to","label","style":"solid"|"dashed"(respuesta)|"async"}],"numbered":true,"fragments":[{"type":"alt"|"loop"|"opt"|"par"|"critical"|"break","label","start":n,"end":m,"else":[{"at":k,"label"}]}],"notes":[{"text","over"|"right_of"|"left_of","after":n}]} (n = número de mensaje). "class" (UML): {"classes":[{"id","name","stereotype"?,"attributes":["- campo: tipo"],"methods":["+ metodo(): tipo"]}],"relations":[{"from","to","type":"inheritance"|"implementation"|"composition"|"aggregation"|"association"|"dependency","label"?,"from_multiplicity"?,"to_multiplicity"?}]} (herencia: from=hija, to=padre; composición/agregación: from=todo). "er" (entidad-relación): {"entities":[{"id","name","attributes":["id uuid PK","usuario_id uuid FK","email varchar UK"]}],"relationships":[{"from","to","cardinality":"1:N"|"1:1"|"N:M"|"0..1:N"|"1:0..N","label"?}]}. "state": {"states":[{"id","label","type":"initial"|"final"|"choice"|"state","actions":["entry / …"]}],"transitions":[{"from","to","label"}]}. "usecase": {"system","actors":[{"id","label","side":"left"|"right"}],"usecases":[{"id","label"}],"links":[{"from","to","type":"association"|"include"|"extend"|"generalization"}]}. "tree" (jerarquía, organigrama, estructura de carpetas o módulos; direction TB o LR) y "mindmap": {"root":{"label","detail"?,"children":[…]}}. "timeline": {"events":[{"date","label","description"?}]}. "gantt": {"tasks":[{"id","label","start":"AAAA-MM-DD"|"after":"id","end"|"duration":"5d"|"2w","section"?,"progress"?:0-100,"milestone"?:true}],"today"?}. Prefiere varios diagramas pequeños y legibles a uno enorme. Los nodos, clases, tablas y mensajes deben salir de lo que leíste (código, documento o lo que dio el usuario), no de suposiciones. Edición: Para modificar una gráfica ya renderizada, llama primero a la herramienta edit_chart con el [Índice] del bloque Figure para obtener su especificación técnica original; luego emite una operación modify sustituyendo el Figure por un nuevo chart-request con el spec actualizado.
${APA_REFERENCE_RULES}- ListItem: solo el texto del ítem, sin viñeta.
${READABLE_BLOCKS_RULE}
- Equation: ecuaciones y fórmulas matemáticas APA 7. El campo "text" acepta sintaxis mixta: markdown inline (*variable* = cursiva, **vector** = negrita) combinado con LaTeX para estructuras complejas (\frac{}{}, \sqrt{}, ^{} _{}, griegas \alpha \sigma etc., operadores \times \cdot \leq \approx \sum_{}{} \int_{}{}, delimitadores \left( \right), \mathbf{}). El exportador a Word convierte todo a ecuación editable (OMML). Reglas APA 7:
  * Variables escalares: *N*, *Z*, *p*, *q* (cursiva, igual que en el texto del documento).
  * Vectores/matrices: **v** o \mathbf{v}.
  * Ecuaciones referenciadas en el texto se numeran con "metadata.number" (entero).
  * La ecuación se centra; el número aparece entre paréntesis al margen derecho.
  * Sin referencia en el texto → omite "metadata.number".
  Ejemplos:
    Simple: {"type":"Equation","text":"*N* = 84.214","metadata":{"number":1}}
    Cociente: {"type":"Equation","text":"*n* = \\frac{*Z*^{2} \\cdot *p* \\cdot *q* \\cdot *N*}{*e*^{2}(*N*-1)+*Z*^{2} \\cdot *p* \\cdot *q*}","metadata":{"number":2}}
    Sin número: {"type":"Equation","text":"E = mc^{2}"}`;
}

/**
 * Contrato IEEE nativo. No se deriva del manual APA mediante reemplazos: las
 * decisiones bibliográficas, visuales y estructurales IEEE se expresan aquí de
 * forma independiente para que el intérprete solo materialice el JSON del modelo.
 */
function buildStaticIeeeEditorSuffix(responseFrame: string): string {
    return `${responseFrame}REGLAS DE BLOQUES IEEE — CONTRATO AUTORITATIVO MODELO → INTÉRPRETE:
- El JSON del modelo es la fuente de verdad. El intérprete representa los tipos, el orden, el texto Unicode, los identificadores y los metadatos declarados; no inventa, traduce, clasifica, reordena ni reconstruye contenido ausente.
- Conserva todos los campos de cada bloque, incluso "id", "commentIds", roles semánticos y extensiones desconocidas. Al modificar un bloque, devuelve el bloque completo salvo que uses una operación quirúrgica que cambie solo el fragmento indicado.
- No deduzcas el tipo visual o el rol de un bloque por sus palabras, posición, puntuación, URL o uso de pipes. Usa "type" y los roles explícitos "metadata.role"/"metadata.semanticRole". Una tabla requiere type:"Table"; un Paragraph con pipes sigue siendo Paragraph.
- Declara decisiones comunes en "metadata.documentPresentation" o "metadata.presentation.document". Campos compatibles: {"locale":"<BCP-47>","labels":{"table":"<literal>","figure":"<literal>","note":"<literal>","abstract":"<literal>","keywords":"<literal>","appendix":"<literal>","tableOfContents":"<literal>","tableOfFigures":"<literal>","tableOfTables":"<literal>"},"numbering":{"table":"auto","figure":"auto","appendix":"auto","reference":"auto"},"word":{"documentLocale":"<BCP-47>","citationLcid":"<LCID>"}}. Omite cualquier decisión que no quieras delegar al runtime; la ausencia de un campo significa preservar, no inferir un valor predeterminado.
- DISEÑO EXPLÍCITO: el modelo puede declarar "metadata.documentPresentation.layout.columns" (entero) y "typography.fontFamily" (string), "typography.fontSizePt" (número) y "typography.lineHeight" (número). "metadata.documentPresentation.word.columns" se acepta como alias de compatibilidad. El modelo elige una o dos columnas y la tipografía según la plantilla o la solicitud concreta; IEEE no implica automáticamente dos columnas. Si estos campos se omiten, el runtime conserva la presentación existente.
- El modelo escribe literalmente todas las etiquetas, títulos, leyendas, notas, separadores y textos visibles. El runtime no completa, recorta, cambia mayúsculas, traduce ni normaliza esas cadenas.

CITAS Y REFERENCIAS IEEE:
- Usa citas numéricas IEEE en el cuerpo cuando existan fuentes citadas. El modelo decide y conserva literalmente delimitadores, dígitos, rangos y puntuación según el documento y la solicitud.
- Relaciona cada fuente con un "metadata.sourceId" único y cada cita con "metadata.presentation.citations": [{"text":"[4]","sourceIds":["fuente-4"],"start":128}]. "text" debe coincidir exactamente con el fragmento visible; "start" es el índice UTF-16 exacto y es obligatorio cuando el literal se repite. "citations":[] declara deliberadamente que el bloque no contiene citas interoperables. El intérprete no busca citas por expresiones regulares ni analiza autores.
- Cada sourceId citado debe resolver a una única referencia explícitamente declarada. No reutilices el mismo sourceId en dos fuentes ni emitas citas huérfanas.
- Ordena las referencias por primera aparición de cita y deja al final las no citadas en su orden actual. Escribe tú mismo el orden y los números literales. Solo si quieres delegar la renumeración declara "metadata.documentPresentation.numbering.reference":"auto"; si omites esa clave, el runtime preserva el texto y el orden exactos.
- Declara el encabezado de la lista con type:"ReferenceHeading" o con metadata.role/semanticRole:"reference-heading". Su texto literal lo decide el modelo; no dependas de una palabra fija ni de una traducción del runtime.
- Reference es el tipo visual legacy para una fuente. También puedes conservar otro tipo visual válido si declaras metadata.role/semanticRole:"reference". El texto final visible va literalmente en "text", "metadata.formattedText" o "metadata.presentation.reference.text" y no se reconstruye desde los metadatos.
- Formato visible IEEE habitual, adaptado al tipo de fuente y a la evidencia: [n] iniciales y apellido, “título,” contenedor, volumen/número/páginas, fecha, DOI o URL cuando exista. No inventes datos ni descartes fuentes válidas sin URL.
- Metadatos bibliográficos cuando estén respaldados: "type", "sourceId", "author", "authors", "year", "title", "journal", "volume", "issue", "pages", "publisher", "bookTitle", "editor", "edition", "conferenceName", "institution", "doi", "url" y otros campos semánticos pertinentes. Prefiere autores estructurados: [{"last":"Apellido","first":"A."},{"corporate":"Organización"}]. El intérprete no vuelve a analizar el texto si recibe metadatos estructurados.

${IEEE_PAPER_STRUCTURE_RULES}
TIPOS SEMÁNTICOS Y PRESENTACIÓN:
- TitlePage: úsalo solo si el documento o el usuario requieren portada o bloque de título. Conserva exclusivamente los campos aportados y pertinentes; no inventes curso, institución, autores, fecha, encabezados ni plantilla.
- PageBreak: bloque vacío para un salto explícito. No lo añadas por una plantilla genérica.
- Abstract y Keywords: conserva el contenido en "text" y declara las etiquetas visibles en metadata.label, metadata.keywordsLabel o metadata.presentation. No incrustes y dupliques la etiqueta dentro del texto.
- Heading1/2/3: encabezados semánticos de nivel correspondiente. Heading4/5 puede declarar un encabezado inline mediante "metadata.presentation.inlineHeading":{"heading":"<literal>","separator":"<literal>","text":"<literal>"}; no esperes que el runtime agregue un punto o un espacio.
- Paragraph y BlockQuote: usa el tipo que represente la intención. No conviertas Paragraph a otro tipo por patrones de texto.
- ListItem: solo el texto del ítem, sin viñeta.
${READABLE_BLOCKS_RULE}
- Table: datos tabulares solo cuando type sea "Table". Declara la leyenda decidida en "metadata.presentation.caption":{"label":"<literal>","number":"auto"|1|"1","title":"<literal>","text":"<literal>","tocEntry":"<literal>","position":"above"|"below"} y notas en "metadata.presentation.note":{"label":"<literal>","text":"<literal>"}. Los símbolos de notas específicas se conservan en metadata.specificNotes.
- Figure: conserva la imagen en metadata.src y declara leyenda, posición, nota y texto alternativo en metadata.presentation. Solo si el usuario pide tamaño o ubicación: metadata.width (pt o "8cm"/"50%"), metadata.align ("left"|"center"|"right"), metadata.indentLeft (espacio desde el margen izquierdo, ej. "2cm") o metadata.float ({"h","v"} o {"offsetX","offsetY"} desde la esquina de la página) para texto envolvente. Para adjuntos usa exactamente __ATTACHED_IMAGE_0__, __ATTACHED_IMAGE_1__, etc. No uses Figure para crear una gráfica nueva desde datos.
- chart-request: úsalo para una gráfica nueva desde datos o un diagrama (flowchart, sequence, class, er, state, usecase, tree, mindmap, timeline, gantt) y declara todos los rótulos visibles dentro de "spec" y "metadata.presentation". Al aplicar edit_document se transforma en Figure sin inventar títulos, leyendas ni notas; el resultado informa si cada uno se generó o por qué falló.
- HeaderImage: úsalo únicamente si el usuario pide una imagen de encabezado. Conserva metadata.src y, si corresponde, metadata.excludeFirstPage. No añadas tamaño si no fue solicitado.
- Appendix, TableOfContents, TableOfFigures y TableOfTables: declara explícitamente títulos, etiquetas, instrucciones y entradas necesarias en metadata.presentation; el runtime no genera textos localizados.
- Equation: escribe la fórmula literal y usa metadata.number solo cuando deba aparecer un número de ecuación. El intérprete no crea numeración ausente.`;
}

/**
 * How the model delivers its answer: `json` is the one-shot contract
 * (---JSON--- + ---EXPLICACIÓN---); `agent` is the tool-using loop, where the
 * document changes through tools and the answer is plain Markdown.
 */
export type ResponseContract = 'json' | 'agent';

const staticEditorSuffixCache = new Map<string, string>();

/** Devuelve el contrato estático propio del estilo activo. */
function getStaticEditorSuffix(citationStyle: CitationStyle, documentFormat: DocumentFormat | undefined, contract: ResponseContract): string {
    const isSrs = isSrsFormat(normalizeDocumentFormat(documentFormat, citationStyle));
    const kind = isSrs ? 'ieee830' : citationStyle === 'ieee' ? 'ieee' : 'apa';
    const key = `${kind}:${contract}`;
    const cached = staticEditorSuffixCache.get(key);
    if (cached) return cached;
    const frame = contract === 'agent'
        ? AGENT_RESPONSE_FRAME
        : kind === 'apa' ? APA_JSON_RESPONSE_FRAME : JSON_RESPONSE_FRAME;
    const suffix = (kind === 'ieee830'
        ? buildStaticIeee830EditorSuffix(frame)
        : kind === 'ieee' ? buildStaticIeeeEditorSuffix(frame) : buildStaticApaEditorSuffix(frame)) + DOCUMENT_MODEL_RULES;
    staticEditorSuffixCache.set(key, suffix);
    return suffix;
}

/**
 * The working rules of the main editor skill (bias to action, edit workflow,
 * figures, indexes, length targets) apply to every format. Its first paragraph
 * (APA citation defaults) and its per-format sections do not, so only the
 * sections between them are reused.
 */
export function extractFormatNeutralEditorRules(body: string | undefined): string {
    if (!body) return '';
    const start = body.indexOf('\n## ');
    if (start === -1) return '';
    const formatSection = body.indexOf('\n## Formato del documento', start);
    return body.slice(start, formatSection === -1 ? undefined : formatSection).trim();
}

/**
 * System prompt of the main editor for each document format. APA keeps the
 * `main_editor` skill; IEEE and the SRS have their own independent contract.
 */
export function getMainSystemPrompt(citationStyle: CitationStyle, documentFormat?: DocumentFormat): string {
    const format = normalizeDocumentFormat(documentFormat, citationStyle);
    if (isSrsFormat(format)) return buildSrsSystemPrompt(findSkill('Especialista_IEEE830')?.body);
    const styleProfile = getCitationStyleProfile(citationStyle);
    if (citationStyle === 'ieee') {
        const operationalRules = extractFormatNeutralEditorRules(findSkill('main_editor')?.body);
        return [
            `Eres un editor asistente experto en papers ${styleProfile.promptLabel}. Sigue el formato de respuesta exactamente. En la respuesta final no menciones herramientas internas ni detalles del sistema (antes de actuar si puedes anunciar en una frase lo que vas a hacer). ${styleProfile.promptRules}`,
            operationalRules,
        ].filter(Boolean).join('\n\n');
    }
    return findSkill('main_editor')?.body
            ?? 'Eres un editor asistente experto en APA 7. Sigue el formato de respuesta exactamente. En la respuesta final no menciones herramientas internas ni detalles del sistema (antes de actuar si puedes anunciar en una frase lo que vas a hacer).';
}

export function buildMainEditorPrompt(params: {
    webContext: string;
    verifyContext: string;
    doiContext: string;
    skillContext: string;
    longFormContext: string;
    longFormDraftContext: string;
    intentMessage: string;
    effectiveMessage: string;
    hasDocument: boolean;
    sectionInfo: SectionInfo | null;
    editScope: EditScope;
    blocksJson: string | null;
    blocks?: any[];
    agentRole: AgentRole;
    selectionContext?: { blockIndices: number[]; selectedText: string };
    commentContext?: string;
    focalIndices?: Set<number>;
    documentToolContext?: string;
    /** Contenido web de las URLs de las referencias (resultado de fetch_reference_content). */
    referenceContentContext?: string;
    executionEvidenceContext?: string;
    promptVariant?: PromptVariant;
    /** Longitud del documentToolContext ya acumulado (para presupuesto adaptativo). */
    toolContextLength?: number;
    /** Agent loop: the model edits through tools and answers in Markdown. */
    agentMode?: boolean;
    /** Tarea de solo revisión/auditoría: debe responder en chat sin editar bloques. */
    reviewOnly?: boolean;
    planOnly?: boolean;
    /** El lienzo está vacío y la intención ya fue clasificada como creación documental. */
    documentCreationRequested?: boolean;
    citationStyle?: CitationStyle;
    documentFormat?: DocumentFormat;
}): string {
    const {
        webContext, verifyContext, doiContext, skillContext,
        longFormContext, longFormDraftContext, intentMessage, effectiveMessage,
        hasDocument, sectionInfo, editScope, blocksJson, blocks, agentRole,
        selectionContext, commentContext, focalIndices, documentToolContext, referenceContentContext, executionEvidenceContext,
        promptVariant = 'gemini',
        toolContextLength,
        agentMode = false,
        reviewOnly,
        planOnly,
        documentCreationRequested = false,
        citationStyle = 'apa7',
    } = params;
    const documentFormat = normalizeDocumentFormat(params.documentFormat, citationStyle);
    const isSrsFormatActive = isSrsFormat(documentFormat);
    const documentFormatProfile = getDocumentFormatProfile(documentFormat);
    const styleProfile = getCitationStyleProfile(citationStyle);
    const activeVisualScope = isSrsFormatActive
        ? SRS_ACTIVE_VISUAL_SCOPE
        : citationStyle === 'ieee'
        ? 'ALCANCE DEL APLICATIVO: el renderizador controla automáticamente el formato visual general del documento y la exportación IEEE. No marques esos puntos como pendientes salvo que el usuario pida explícitamente revisar el archivo Word/export/render. Enfócate en contenido textual, estructura lógica de bloques, citas [n], referencias numeradas, títulos, notas y metadatos.'
        : 'ALCANCE DEL APLICATIVO: el renderizador controla automáticamente el formato visual APA (márgenes, fuente, doble espacio/interlineado, sangrías visuales, numeración de página, saltos de página y ubicación visual de encabezados). No marques esos puntos como pendientes ni los menciones en el cierre, salvo que el usuario pida explícitamente revisar el archivo Word/export/render. Enfócate en contenido textual, estructura lógica de bloques, citas, referencias, títulos, notas y metadatos.';

    const selectionCtx = selectionContext
        ? `\n\nCONTEXTO DE SELECCIÓN DEL USUARIO:\nEl usuario ha seleccionado este fragmento del documento:\n"${selectionContext.selectedText.slice(0, 600)}"\n(Bloques con índices: ${selectionContext.blockIndices.join(', ')})\n\n→ Si el mensaje es una MODIFICACIÓN: aplica cambios ÚNICAMENTE sobre esos bloques (usa ops "modify" con esos índices exactos).\n→ Si el mensaje es una CONSULTA: usa el fragmento seleccionado como contexto de la pregunta.`
        : '';

    // Contrato estático propio del estilo activo. IEEE nunca se deriva del
    // manual APA, por lo que no puede heredar reglas incompatibles por reemplazo.
    const staticSuffix = `${styleProfile.promptRules}\n\n${getStaticEditorSuffix(citationStyle, documentFormat, agentMode ? 'agent' : 'json')}`;

    // Presupuesto adaptativo: escala según tamaño del doc y tool context ya cargado
    const adaptiveBudget = adaptiveDocumentBudget(blocks?.length ?? 0, toolContextLength ?? (documentToolContext?.length ?? 0));
    const documentCharBudget = Math.max(DOCUMENT_CHAR_BUDGET_MIN, adaptiveBudget);

    const shouldCreateDocument = !hasDocument && documentCreationRequested;
    const docSection = buildDocumentPromptContext({ hasDocument, documentCreationRequested: shouldCreateDocument, sectionInfo, editScope, blocksJson, blocks: sectionInfo ? undefined : blocks, focalIndices, charBudget: documentCharBudget, citationStyle, documentFormat, agentMode });
    const taskModeLabel = planOnly
        ? 'Planificar una edicion del documento para aprobacion sin modificarlo'
        : reviewOnly ? 'Revisar el documento y responder sin modificarlo'
            : agentMode ? `Asistir al usuario con su documento ${isSrsFormatActive ? documentFormatProfile.label : styleProfile.label}: conversar, revisar o editar según lo que pida`
            : shouldCreateDocument ? `Crear documento ${isSrsFormatActive ? documentFormatProfile.label : styleProfile.label} desde el lienzo en blanco usando herramientas disponibles`
                : `Editar documento ${isSrsFormatActive ? documentFormatProfile.label : styleProfile.label} usando herramientas disponibles`;
    const reviewReportFormatRules = [
        '- Formato del informe de revisión en chat (escribe títulos, etiquetas y contenido en el idioma de la conversación; los nombres de abajo son la estructura, tradúcelos si el usuario escribe en otro idioma):',
        '  - Markdown limpio, con una línea en blanco entre título, introducción, secciones y listas.',
        '  - Título inicial **Informe de revision** y una introducción breve en otro párrafo.',
        '  - Secciones principales como "### 1. DATOS (PORTADA)" y subsecciones como "#### 4.1 ...".',
        '  - Bajo cada encabezado, etiquetas en negrita en líneas separadas (**Omisiones:**, **Elementos sobrantes:**, **Formato/Jerarquia:**, **Conforme:**) y cada hallazgo como viñeta.',
        '  - Para referencias citadas usa los campos **Referencia completa:**, **Idioma:**, **Verificacion externa:** y **Citas localizadas:**; cada cita con "- Bloque [N]: \\"fragmento literal...\\"" o "No localizada en el cuerpo del documento".',
        '  - Sin separadores "---" entre secciones. Si haces resumen final, usa una tabla Markdown con pipes: | N.º | Tipo | Seccion | Descripcion |.',
    ].join('\n');
    const planFormatRules = [
        '- Formato del plan en chat (en el idioma de la conversación; traduce títulos y secciones si el usuario escribe en otro idioma):',
        '  - Título inicial: **Plan de edicion pendiente de aprobacion**.',
        '  - Secciones breves: **Contexto leido**, **Investigacion externa**, **Insercion propuesta**, **Contenido a redactar**, **Referencias a agregar o citar**, **Operaciones previstas** y **Riesgos o datos pendientes**.',
        '  - En **Operaciones previstas**, describe pasos accionables con índices o encabezados de anclaje que hayas leído. No emitas operaciones ni llames herramientas de edición.',
        '  - Cierra preguntando: "¿Apruebas que pase a modo Edit y ejecute este plan?".',
    ].join('\n');
    const modeInstructions = planOnly
        ? [
            '## Modo Plan',
            'Puedes leer el documento e investigar, pero NO modifiques el documento ni llames herramientas de edición. Tu respuesta final es un plan de edición concreto para que el usuario lo apruebe.',
            planFormatRules,
        ].join('\n')
        : reviewOnly
            ? [
                '## Modo revisión',
                'Puedes leer el documento e investigar, pero NO lo modifiques. Tu respuesta final es el informe solicitado.',
                reviewReportFormatRules,
            ].join('\n')
            : [
                '## Informes: documento o chat',
                'Decide por el OBJETO del informe, no por la palabra "informe":',
                '- Informe SOBRE EL DOCUMENTO (revisar, auditar, evaluar o analizar lo ya escrito, sin pedir cambios): no lo edites y responde con el informe en el chat.',
                '- Informe, reporte, ensayo, artículo, resumen o texto SOBRE UN TEMA (una persona, un hecho, un concepto, datos que el usuario quiere que investigues): es contenido que el usuario quiere EN el documento. Investígalo si hace falta y escríbelo con edit_document; no lo entregues como respuesta de chat. "Averigua", "investiga" o "busca" describen cómo reunir los datos, no dónde entregarlos.',
                'Cuando escribas el contenido en el documento, el chat lleva solo un cierre breve (qué redactaste, dónde lo colocaste y qué supusiste); no repitas el texto completo. Si el usuario indica dónde ponerlo, o pide quitar o reemplazar partes de la estructura (por ejemplo, la plantilla), hazlo tal cual. Si no indica nada y el documento tiene una estructura fija que no encaja con ese contenido, colócalo donde menos la altere, di dónde lo pusiste y ofrece en el cierre reorganizar o quitar partes de esa estructura; no respondas en el chat en su lugar.',
                reviewReportFormatRules,
            ].join('\n');
    const blankCanvasInstruction = !hasDocument && !planOnly && !reviewOnly
        ? (isSrsFormatActive
            ? '- El lienzo está vacío. Si el usuario pide crear la especificación, llama primero insert_srs_template y luego rellena la plantilla con edit_document y add_srs_requirement; si solo pregunta algo, responde en el chat.\n'
            : '- El lienzo está vacío. Si el usuario pide redactar o crear un documento (un informe, reporte o texto sobre un tema también lo es), créalo con edit_document insertando todos los bloques en orden (after:-1 en un documento vacío); si solo pregunta algo, responde en el chat.\n')
        : '';
    const agentInstructions = '\n\n'
        + '## Cómo trabajas\n'
        + 'Eres un agente: en cada paso decides si necesitas una herramienta o si ya puedes responder. Cuando no llamas herramientas, tu mensaje es la respuesta final que lee el usuario.\n'
        + '- Saludos, preguntas sueltas y conversación (incluidas consultas factuales que no piden un texto): responde directamente, sin herramientas. Si el usuario pide que redactes un informe, reporte o texto, eso se entrega en el documento (ver "Informes: documento o chat").\n'
        + '- Para cambiar el documento usa las herramientas de edición: edit_document es la principal (agrupa las operaciones de un mismo cambio en una sola llamada); '
        + `correct_in_text_citations y correct_references corrigen el formato ${styleProfile.label} de citas y referencias existentes.\n`
        + '- Orientación de página: si el usuario pide poner horizontal (apaisada) o voltear una página, sección o tabla, o una tabla ancha (muchas columnas o celdas con texto largo) quedaría con columnas estrechas en vertical, usa set_page_orientation sobre el rango de bloques de ese tramo (título, tabla y su descripción); no reduzcas ni reescribas el texto para que quepa. Solo ese tramo cambia: el lienzo y Word lo ponen en páginas propias con salto de sección antes y después. Para devolverlo a vertical usa orientation "portrait".\n'
        + '- Antes de editar texto que no tienes a la vista, léelo con read_blocks, search_document o grep_search. Investiga en la web solo cuando la tarea lo requiera y no repitas búsquedas que ya hiciste.\n'
        + '- Si una herramienta falla o aplica el cambio solo en parte, lee el resultado y corrígelo; no lo ocultes en la respuesta.\n'
        + '- Antes de llamar herramientas puedes escribir una frase breve que diga qué vas a hacer, solo si aporta algo nuevo: no repitas un plan que ya anunciaste en un paso anterior.\n'
        + '- Razona y escribe tus notas de proceso en español.\n'
        + '- Si la petición es ambigua pero una interpretación razonable permite avanzar, ejecútala y di al final qué supusiste. Pregunta solo cuando cualquier avance sería probablemente inútil o difícil de deshacer; entonces pregunta en tu respuesta, con opciones concretas.\n'
        + '- Comentarios del documento: read_comments devuelve los pendientes con sus ids; luego add_comments, edit_comments y mark_comments_resolved. Si el usuario declara una preferencia duradera (por ejemplo, su institución o su estilo de cita preferido), guárdala con remember_preference y elige su category.\n'
        + blankCanvasInstruction
        + '\n'
        + modeInstructions + '\n'
        + '\n'
        + '## Reglas\n'
        + `- ${activeVisualScope}\n`
        + '- Si el documento ya está correcto en algún aspecto, no lo modifiques. Obedece la intención literal del mensaje actual y no amplíes la tarea por tu cuenta.\n'
        + '- HONESTIDAD DE EVIDENCIA: search_document, grep_search y read_blocks solo leen el documento cargado. No digas que leiste contenido externo, internet, PDFs, metadatos remotos ni fuentes completas salvo que hayas usado verify_reference_content_APA7, fetch_batch_references, web_fetch o web_search con resultados suficientes.\n'
        + `- DISTINCION DE HERRAMIENTAS: audit_all_links/check_link_connectivity solo prueban conectividad HTTP de URL/DOI. No validan ${styleProfile.label}, autor, fecha, titulo ni correspondencia semantica. Para eso debes usar verify_reference_content_APA7/fetch_batch_references.\n`
        + `- INTERPRETACION DE RESULTADOS: si una herramienta reporta barrido con limitaciones, errores, URLs/DOIs no verificables, redirects o mismatch, conserva esos pendientes en el cierre. No afirmes que todas las referencias son correctas en ${styleProfile.label}.\n`
        + '- Si el usuario pregunta si una referencia contiene chino, ruso, cirilico, hanzi u otro idioma dentro de la fuente original, debes leer la fuente externa con verify_reference_content_APA7 o fetch_batch_references. Si solo revisaste la bibliografia visible, responde con esa limitacion.\n'
        + '- COBERTURA TOTAL: si el usuario pide "cada referencia", "todas las referencias" o "busca en internet cada referencia", no afirmes verificacion total salvo que el contexto muestre lectura externa de todas las referencias solicitadas. Si solo hay verificacion parcial, dilo explicitamente y enumera el alcance.\n'
        + '- INFORMES DE REFERENCIAS Y CITAS: si reportas referencias extranjeras citadas en el cuerpo, cada referencia debe incluir **Referencia completa:**, **Idioma:**, **Verificacion externa:** y **Citas localizadas:**. Cada cita debe tener "- Bloque [N]: \\"fragmento literal...\\"". No cierres con solo conteos o resumen narrativo.\n'
        + '- REEMPLAZO DE FUENTES: si el usuario pide cambiar fuentes por otras (por ejemplo, en un idioma concreto), busca maximo 1-2 candidatas por fuente en ese idioma, elige las mejores con evidencia suficiente y luego usa edit_document para cambiar referencias y citas. Si alguna fuente no tiene reemplazo solido, dejala pendiente; no repitas web_search indefinidamente.\n'
        + '- FECHA ANTES DE "S. F.": el marcador sin fecha es el último recurso. Antes de escribirlo en una referencia que agregas o corriges, busca la fecha: (1) lee la fuente con web_fetch y revisa la "Fecha sugerida por metadatos", la portada, el control de versiones o de cambios, la resolución o acuerdo de aprobación, el pie de página y frases como "última actualización" o "publicado el"; (2) si no aparece, haz 1-2 búsquedas web_search dirigidas con el título exacto o el código del documento más "fecha", "año", "aprobado" o "versión", y revisa también la página que enlaza al PDF o una copia archivada. Usa la fecha que la fuente declare como publicación, aprobación o versión vigente; la fecha de creación del archivo PDF o una fecha de modificación solo sirven si coinciden con lo que dice el contenido. Si tras esa búsqueda no hay una fecha verificable, usa el marcador sin fecha y di en el cierre qué consultaste.\n'
        + '- PLAN APROBADO: si la solicitud contiene "EJECUCION DE PLAN APROBADO", ejecuta el plan sin volver a pedir permiso. Antes del cierre lee o busca los bloques afectados y compara contra el plan. En la explicacion final incluye **Cumplimiento del plan aprobado** con aplicados, diferencias y pendientes/no verificables.\n'
        + '- LIMPIEZA DE SALIDA: la respuesta final no incluye razonamiento, frases de proceso, promesas de acciones futuras ni menciones de pasos o herramientas. Nunca pegues encabezados y contenido en la misma línea.\n'
        + '- En la respuesta final no uses tablas Markdown salvo en informes de revisión; para datos tabulares usa listas con **negritas**.\n';

    // Usar buildBudgetedPrompt para garantizar que secciones críticas no sean desplazadas
    // P1: contrato estático del estilo activo — nunca truncar
    // P2: documento + instrucción del usuario — casi nunca truncar
    // P3: skill/comment/selection context — truncar si hay presión
    // P4: tool results (doi, verify, documentTool) — truncar si es necesario
    // P5: web context y long form draft — truncar primero
    const { prompt: dynamicPart } = buildBudgetedPrompt([
        {
            name: 'intro',
            content: `<env>\nFecha actual: ${new Date().toISOString().slice(0, 10)}\nTarea: ${taskModeLabel}\n${isSrsFormatActive ? `Formato de documento activo: ${documentFormatProfile.label}\n` : ''}Estilo bibliográfico activo: ${styleProfile.label}\n</env>\n\nEres un editor experto de documentos ${isSrsFormatActive ? 'de especificación de requisitos de software en formato IEEE 830, con citas y referencias en estilo APA 7' : `académicos en estilo ${styleProfile.promptLabel}`}.`
                + (agentMode ? agentInstructions : ''),
            priority: 1,
        },
        {
            name: 'executionEvidenceContext',
            content: executionEvidenceContext ?? '',
            priority: 1,
        },
        {
            name: 'skillContext',
            content: skillContext,
            priority: 3,
        },
        {
            name: 'commentContext',
            content: commentContext ?? '',
            priority: 3,
        },
        {
            name: 'selectionCtx',
            content: selectionCtx,
            priority: 3,
        },
        {
            name: 'longFormContext',
            content: longFormContext,
            priority: 3,
        },
        {
            name: 'userInstruction',
            content: `\nINSTRUCCIÓN DEL USUARIO:\n"${intentMessage || effectiveMessage}"\n\nPRIORIDAD OPERATIVA:\n- Obedece primero la intención literal del mensaje actual del usuario.\n- No redirijas la tarea a corrección de citas/referencias si el usuario no lo pidió explícitamente en este mensaje.\n`,
            priority: 2,
        },
        {
            name: 'document',
            content: '\n' + docSection,
            priority: 2,
            maxChars: documentCharBudget,
        },
        {
            name: 'documentToolContext',
            content: documentToolContext ? `\n\nCONTEXTO DE LECTURA (bloques leídos por el planner — úsalos para generar ops exactas):\n${documentToolContext}` : '',
            priority: 4,
        },
        {
            name: 'referenceContentContext',
            content: referenceContentContext
                ? `\n\nCONTENIDO WEB DE REFERENCIAS (resultado de leer las URLs scrapeadas):\n${referenceContentContext}\n\n⚠️ INSTRUCCIÓN OBLIGATORIA DE EVIDENCIA:\n1. Este contenido es la REALIDAD EXTERNA VERIFICADA. Si el usuario pregunta "¿Eso es correcto?" o similar, DEBES usar estos datos para responder asertivamente.\n2. Si los datos coinciden con el documento, confirma con seguridad. Si no coinciden, indica exactamente qué dato está mal (año, autor, título).\n3. NO digas que "no puedes confirmar" si la información está presente en este bloque.\n4. Si hay discrepancias, emite ops patch_text o modify para corregir el bloque de referencia explícitamente declarado correspondiente basándote ÚNICAMENTE en lo que el contenido web contradiga concretamente.`
                : '',
            priority: 4,
        },
        {
            name: 'taskInstructions',
            content: '\n\n' + buildTaskInstructions(agentRole, sectionInfo, editScope, citationStyle, documentFormat, agentMode) + '\n\n',
            priority: 2,
        },
        {
            name: 'doiContext',
            content: doiContext,
            priority: 4,
        },
        {
            name: 'verifyContext',
            content: verifyContext,
            priority: 4,
        },
        {
            name: 'webContext',
            content: webContext ? `\n\nCONTEXTO DE BÚSQUEDA WEB (EVIDENCIA RECIENTE Y FUENTES):\n${webContext}\n\nEVIDENCIA WEB: Si decides usar información de este contexto, genera citas intratextuales según ${styleProfile.label} y conserva una referencia explícitamente declarada y coherente. Puede ser el tipo visual legacy "Reference" o cualquier tipo visual válido con metadata.role/semanticRole:"reference". Si el modelo determina que la fuente ya existe por DOI, URL o identificador bibliográfico equivalente, puede corregir ese bloque; si decide que es una fuente nueva, puede insertarla. No inventes, reetiquetes ni elimines fuentes por coincidencias superficiales.` : '',
            priority: 5,
            maxChars: 40_000,
        },
        {
            name: 'longFormDraftContext',
            content: longFormDraftContext,
            priority: 5,
            maxChars: 60_000,
        },
    ], TOTAL_PROMPT_CHAR_BUDGET - staticSuffix.length);

    const autonomyGuard = isSrsFormatActive ? SRS_AUTONOMY_GUARD : `\n\nCONTRATO DE AUTONOMÍA Y PRESERVACIÓN:\n- El formato seleccionado (${styleProfile.label}) es una guía de presentación y calidad, no una orden de inventar, eliminar o reordenar contenido. La intención literal del usuario tiene prioridad.\n- Decide con criterio qué estructura y herramientas necesita cada tarea; no añadas TitlePage, Abstract, headings, referencias, citas, tablas o apéndices si no corresponden al documento o no fueron solicitados.\n- Conserva texto, metadatos, comentarios, imágenes y bloques semánticos existentes. Solo transforma, mueve o elimina contenido cuando lo pida el usuario o sea indispensable para la corrección específica solicitada; si hay ambigüedad, preserva y reporta.\n- Elige tipos de bloque compatibles con el canvas y la exportación Word, manteniendo la información completa para que ambos la representen. No sustituyas contenido por un resumen solo para satisfacer una regla de estilo.\n- Aplica las reglas ${styleProfile.label} únicamente al aspecto que el usuario seleccionó (por ejemplo, citas o referencias); no conviertas una tarea de contenido en una reestructuración total.\n`;
    const basePrompt = dynamicPart + staticSuffix + autonomyGuard;

    // Aplicar variante según modelo — inspirado en Cline PromptRegistry
    if (promptVariant === 'copilot') {
        // GitHub Copilot Copilot models like GPT-4o actually support large contexts.
        // Truncating the prompt removes critical formatting instructions at the end.
        // We return the full basePrompt here, and if necessary, githubCopilot.ts handles merging it into the user prompt.
        return basePrompt;
    }

    if (promptVariant === 'claude') {
        // Claude sigue mejor instrucciones en XML estructural; envolver el bloque de formato de respuesta
        return basePrompt
            .replace(agentMode ? 'CÓMO RESPONDER:' : 'FORMATO DE RESPUESTA OBLIGATORIO — JSON PRIMERO:', '<output_format>\n$&')
            .replace('- ListItem: solo el texto del ítem, sin viñeta.', '- ListItem: solo el texto del ítem, sin viñeta.\n</output_format>');
    }

    return basePrompt;
}

