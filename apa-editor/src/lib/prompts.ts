import { findSkill, buildSkillRoutingGuide, type Skill } from '@/lib/skills';
import { getStaticPromptBase } from '@/lib/promptCache';
import { buildBudgetedPrompt } from '@/lib/promptBudget';
import { getCitationStyleProfile, type CitationStyle } from '@/lib/citationStyle';
import { APA_WORDS_PER_BODY_PAGE, estimateDocumentPageMetrics, formatDocumentPageMetrics } from '@/lib/documentPageMetrics';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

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
}): string {
    const pages = clampPageCount(params.pages);
    const wordsPerPage = APA_WORDS_PER_BODY_PAGE;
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
        `Objetivo de extensión: ~${targetWords} palabras de cuerpo (calibración APA/canvas/Word: ~${wordsPerPage} palabras por página).`,
        `Tema objetivo: ${topic || 'Tema indicado por el usuario'}.`,
        'GUÍA ADAPTATIVA:',
        '- Diseña la estructura y profundidad de forma autónoma según el tema y la instrucción actual.',
        '- Usa subtítulos APA cuando mejoren claridad y cobertura; evita relleno repetitivo.',
        '- Si el documento ya existe, usa get_document_stats despues de editar para comprobar paginas estimadas de cuerpo y ajustar si falta o sobra extension.',
        '- Para cumplir N paginas, prioriza contenido de cuerpo suficiente; portada, indices y referencias cuentan en el total del archivo, pero no sustituyen paginas de desarrollo.',
        '- Si el usuario pide referencias, integra citas y referencias finales coherentes con APA 7.',
        '- Prioriza cumplir la extensión pedida sin sacrificar coherencia.',
        '- Si estás editando documento, devuelve bloques válidos para insertar directamente.',
    ].join('\n');
}

/**
 * Reemplaza srcs base64 de bloques Figure/HeaderImage con tokens numerados __EXISTING_IMG_N__
 * para reducir el tamaño del prompt. resolveImageTokens los restaura usando los bloques originales.
 */
function stripBase64SrcsForPrompt(blocks: any[]): any[] {
    let imgCount = 0;
    return blocks.map(block => {
        if ((block?.type === 'Figure' || block?.type === 'HeaderImage') &&
            typeof block.metadata?.src === 'string' &&
            block.metadata.src.startsWith('data:')) {
            return { ...block, metadata: { ...block.metadata, src: `__EXISTING_IMG_${imgCount++}__` } };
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
        return `DOCUMENTO COMPLETO (bloques numerados por índice — usa estos índices en las operaciones):\n${lines.join('\n')}`;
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
            return `[${i}] Reference #${currentRefIdx} | ${m.author ?? ''} (${m.year ?? '?'}) — ${(m.title ?? text).slice(0, 80)}`;
        }
        return `[${i}] ${block?.type ?? 'Block'} | ${text}`;
    });

    return `DOCUMENTO (zona focal en JSON completo, resto comprimido — usa los índices en tus operaciones):\n${lines.join('\n')}`;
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
}): string {
    const { hasDocument, documentCreationRequested = false, sectionInfo, editScope, blocksJson, blocks, focalIndices, charBudget, citationStyle = 'apa7' } = params;
    if (hasDocument) {
        const metricsSection = blocks && blocks.length > 0
            ? `\n\nMETRICAS DE EXTENSION ACTUALES (estimacion compartida canvas/Word):\n${formatDocumentPageMetrics(estimateDocumentPageMetrics(blocks))}\n`
            : '';
        if (sectionInfo) {
            return `SECCIÓN A MODIFICAR — "${editScope}" (el resto del documento se reconstruye automáticamente en el servidor; devuelve SOLO los bloques de esta sección):${metricsSection}\n${blocksJson}\n\nCONTRATO DE SECCIÓN: devuelve preferentemente el array completo "blocks" de esta sección. Si devuelves "ops", sus índices son locales al array de sección mostrado arriba. Por defecto, todos los índices corresponden a ese snapshot y solo son secuenciales cuando declaras "ops_are_sequential":true en la raíz del JSON.`;
        }
        // Modo lazy: doc grande sin selección del usuario → solo TOC
        // El contenido real llega vía resultados de search_document/read_blocks (CONTEXTO DE LECTURA)
        if (blocks && blocks.length > LAZY_DOC_THRESHOLD && !focalIndices?.size) {
            const toc = blocks.map((b: any, i: number) => {
                const preview = String(b.text ?? b?.metadata?.title ?? b?.metadata?.author ?? '').slice(0, 60);
                return `[${i}] ${b.type} | ${preview}`;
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

    if (documentCreationRequested) {
        const styleGuide = citationStyle === 'ieee' ? 'IEEE' : 'APA 7';
        return `LIENZO EN BLANCO — el usuario solicitó crear un documento desde cero. No respondas solo en el chat: redacta y devuelve bloques completos en el campo "blocks". El estilo ${styleGuide} orienta citas, referencias y presentación, pero no impone contenido, secciones ni decisiones que el usuario no haya pedido. Si el usuario solicita explícitamente una SRS IEEE 830 o ISO/IEC/IEEE 29148, usa esa guía de requisitos aunque el estilo bibliográfico activo sea APA 7; el estilo activo solo decide citas, referencias y presentación. No añadas una plantilla SRS si no fue solicitada. Decide la estructura adecuada al tipo de documento y al mensaje actual; crea TitlePage, Abstract, headings, tablas, figuras, apéndices o referencias solo cuando correspondan. Conserva la intención y los datos proporcionados, no inventes campos ni reordenes contenido sin una razón semántica o una petición explícita. Usa bloques semánticos que el canvas y Word puedan renderizar, y conserva metadatos útiles. Si existe contexto web y realmente lo utilizas, enlázalo con citas y referencias verificables.`;
    }

    return 'No hay documento cargado aún (lienzo en blanco). No hay restricciones temáticas: el usuario puede pedir cualquier tarea. Si hace una consulta general, factual, de actualidad o pide una búsqueda en internet, respóndela normalmente con blocks=null. Solo genera bloques si pide crear o editar un documento. Cuando cree un documento, deja que el tipo de documento y la intención actual determinen su estructura; el formato seleccionado orienta la presentación, citas y referencias, pero no obliga a añadir portada, resumen, secciones o referencias que no correspondan. Usa bloques semánticos compatibles con canvas/Word y no inventes ni descartes contenido.';
}

export function buildTaskInstructions(
    agentRoleOrSectionInfo: AgentRole | SectionInfo | null,
    sectionInfoOrEditScope: SectionInfo | EditScope | null,
    maybeEditScope?: EditScope,
    citationStyle: CitationStyle = 'apa7',
): string {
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
    const stylePriorityRules = citationStyle === 'ieee'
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
    const structuralStandardRules = isIeee830Task
        ? [
            'NORMA ESTRUCTURAL ACTIVA: IEEE 830 / ISO/IEC/IEEE 29148 para una SRS.',
            '- Esta norma gobierna la estructura y la calidad de los requisitos; el estilo bibliográfico activo solo gobierna citas, referencias y presentación.',
            '- No mezcles ni sustituyas la estructura SRS por una plantilla APA o por reglas bibliográficas IEEE.',
            '- Conserva las secciones, el orden y los tipos semánticos que el usuario o el modelo haya decidido, salvo una instrucción editorial explícita.',
        ].join('\n')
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

ESTILO BIBLIOGRAFICO ACTIVO: ${styleProfile.label}
${stylePriorityRules}
${structuralStandardRules ? `\n${structuralStandardRules}\n` : ''}

TAREAS PRINCIPALES:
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
           - {"op":"patch_text","index":N,"search":"frase exacta a reemplazar","replace":"nueva frase"}  → CIRUGÍA SUB-BLOQUE: reemplaza solo una frase dentro de un bloque sin reescribirlo completo. Úsalo para corregir una palabra, dato o URL dentro de un párrafo largo. Si omites "index" o es incorrecto, el servidor busca el bloque por contenido automáticamente.
           - {"op":"delete","index":N}                                  → elimina el bloque N
           - {"op":"insert","after":N,"block":{...bloque completo...}}  → inserta después del bloque N (-1 = al inicio)
           - {"op":"move","from":N,"to":N}                              → mueve el bloque de posición a posición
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
         REGLA DE FIGURAS SECUENCIALES: Para AGREGAR una nueva Figura al documento (el usuario dice "siguiente gráfica", "agrega esta imagen", "la próxima figura", "otra gráfica"), usa SIEMPRE op "insert" después del último bloque Figure existente en esa sección. NUNCA uses modify/replace_text sobre un Figure ya existente a menos que el usuario pida explícitamente editar o reemplazar esa figura en particular.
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

${activeCitationRules}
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
        `- REEMPLAZO DE FUENTES: Si el usuario pide cambiar fuentes/referencias por otras en español y actualizar donde fueron citadas, el flujo obligatorio es: (1) leer las referencias y citas afectadas, (2) buscar como maximo 1-2 candidatas en español por fuente a reemplazar, (3) seleccionar la mejor candidata disponible aunque no sea perfecta, (4) usar edit_document para reemplazar referencias y citas en los bloques ya leidos. No hagas busquedas indefinidas intentando encontrar equivalentes perfectos; si una fuente no tiene reemplazo suficiente, deja esa fuente como pendiente explicito y edita solo las que si tengan evidencia.\n` +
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

export function buildSectionPrompt(
    section: { agentName: string; role: string; heading: string; task: string; targetWords: number },
    topic: string,
    userMessage: string,
    toolContextStr?: string,
    citationStyle: CitationStyle = 'apa7',
): string {
    const styleProfile = getCitationStyleProfile(citationStyle);
    const promptLines = [
        `TAREA DE SUBAGENTE ${section.agentName} (${section.role})`,
        `Tema: ${topic}`,
        `Pedido del usuario: ${userMessage}`,
        `Sección: ${section.heading}`,
        `Objetivo de la sección: ${section.task}`,
        `Extensión objetivo: ${section.targetWords} palabras (aprox).`,
        'Requisitos:',
        '- Redacta en el idioma y script del usuario o documento.',
        `- DEBES incluir citas intratextuales en formato ${styleProfile.label} si mencionas datos externos.`,
        `- AL FINAL de tu texto plano, incluye una sección bibliográfica ${styleProfile.label} para las fuentes realmente usadas. Elige su etiqueta literal según el documento; al estructurarla, el editor debe declarar type:"ReferenceHeading" o metadata.role:"reference-heading" en lugar de depender de una palabra fija.`,
        '- No inventes fuentes ni datos verificables no confirmados. Limítate a usar la evidencia real.',
        '- REGLA CRÍTICA: NO agregues ni uses referencias que no tengan una URL válida. Si una fuente externa no tiene URL verificable en tu contexto, no la uses para redactar ni la agregues a la bibliografía.',
        '- Incluye subtítulos internos solo si aportan claridad.',
        '- Devuelve texto plano, sin JSON ni markdown fences.',
    ];

    if (toolContextStr) {
        promptLines.push(`\nRESULTADOS DE BÚSQUEDA Y LECTURA DEL PLANIFICADOR (Evidencia a utilizar):`);
        promptLines.push(toolContextStr);
    }

    return promptLines.join('\n');
}

/**
 * Sección estática del editor: formato de respuesta JSON y reglas de bloques APA 7.
 * Se construye una sola vez por proceso (caché en módulo via promptCache.ts).
 * Inspirado en el patrón systemPromptSection() de Claude Code.
 */
function buildStaticApaEditorSuffix(): string {
    return `FORMATO DE RESPUESTA OBLIGATORIO — JSON PRIMERO:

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
   - "memory_set" (opcional): array de preferencias explícitas que el usuario declaró en este mensaje y que deben recordarse entre sesiones. Formato: [{"key":"nombre corto","value":"descripción concisa"}]. Solo incluye si el usuario expresó una preferencia clara (ej: "prefiero citas narrativas", "mi institución es X"). Deja el array vacío si no hay nada que recordar.
   - "resolved_comment_ids" (opcional): array de strings con los IDs de los comentarios relacionados (recibidos en CONTEXTO DE RESOLUCIÓN DE COMENTARIOS) que también quedan completamente resueltos por tus cambios. Omite o deja vacío si no aplica.
   - "edited_comments" (opcional): array de comentarios a EDITAR (cuando el usuario pida modificar o reescribir un comentario existente). Cada elemento: {"id":"ID","text":"Nuevo texto completo"}.
   - "new_comments" (opcional): array de comentarios de revisión a agregar al documento. Úsalo SOLO cuando la herramienta add_comments fue llamada o el usuario pida explícitamente agregar comentarios. Cada elemento: {"text":"Texto del comentario","blockIndices":[N],"selection":"fragmento del bloque (o cadena vacía)"}. blockIndices debe contener los índices reales de los bloques del documento a los que aplica el comentario (basado en el array de bloques recibido). Sé concreto y útil en cada comentario.
   - IMPORTANTE: Si un bloque tiene el campo "commentIds", cópialo exactamente en el bloque de salida. Nunca elimines ese campo.
3. Luego escribe exactamente en su propia línea: ---EXPLICACIÓN---
4. Escribe la respuesta en el idioma del usuario o del documento, de forma natural y conversacional.
   - Para tipo B (modificaste el documento): detalla brevemente qué cambiaste y cualquier observación relevante.
   - Para tipo A/C (no modificaste el documento): Responde directamente la consulta. Puede ser tan larga como sea necesario.

Reglas de bloques APA 7:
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
- HeaderImage: imagen que aparece en el encabezado de TODAS las páginas del documento (esquina superior izquierda). Solo puede haber un bloque HeaderImage por documento. 'metadata.src' igual que Figure (token __ATTACHED_IMAGE_N__ o base64). NO incluyas 'metadata.width' salvo que el usuario pida un tamaño específico (el sistema calcula el tamaño automáticamente para que coincida con el canvas). Propiedad opcional 'metadata.excludeFirstPage: true' para omitir la imagen en la portada. Ejemplos: todas las páginas → {"type":"HeaderImage","metadata":{"src":"__ATTACHED_IMAGE_0__"}} | sin portada → {"type":"HeaderImage","metadata":{"src":"__ATTACHED_IMAGE_0__","excludeFirstPage":true}}. Úsalo cuando el usuario pida logo o imagen en el encabezado, header, membrete, o en todas las páginas.
- Figure: figuras, diagramas o imágenes. Declara leyenda, número, título, TOC y posición en metadata.presentation.caption y la nota en metadata.presentation.note; no relies en que el runtime invente, traduzca, recorte o cambie el caso de esas cadenas. Para texto alternativo accesible que Canvas y Word conservarán, usa metadata.presentation.altText:{"name":"…","description":"…","title":"…"} (o el alias legacy metadata.altText como cadena); no derives esa descripción del título. Para imágenes adjuntadas por el usuario al chat, usa el token '__ATTACHED_IMAGE_0__' (primera imagen), '__ATTACHED_IMAGE_1__' (segunda), etc. en 'metadata.src' — el sistema lo reemplaza automáticamente con el base64 real. NO uses Figure para gráficas nuevas generadas desde datos. Opcionalmente: 'metadata.width' (ancho en puntos, ej. 150) para escalar la imagen; 'metadata.float' para posición flotante con texto envolvente: {"h":"left"|"right"|"center","v":"top"|"bottom"|"center"} para alinear relativo al margen, o {"offsetX":pt,"offsetY":pt} para posición absoluta desde la esquina de la página (1pt=1/72in, esquina sup-izq aprox offsetX:36,offsetY:36). Registro de gráficas: Las gráficas creadas por el sistema se almacenan como bloques Figure con el campo 'metadata.chartSpec'; para editarlas, debes leer este campo, modificarlo y emitir un nuevo bloque chart-request en el mismo índice.
- chart-request: OBLIGATORIO para cualquier gráfica nueva generada por el sistema (bar, horizontal_bar, grouped_bar, stacked_bar, line, step, scatter, pie, histogram, boxplot, heatmap, area, stacked_area). NUNCA uses Figure para crear gráficas; usa siempre chart-request. El frontend lo convierte automáticamente en imagen. Declara cada cadena visible dentro del JSON que elegiste: {"type":"chart-request","metadata":{"presentation":{"caption":{"label":"…","number":"auto","title":"…","text":"…"},"note":{"label":"…","text":"…"}}},"spec":{"chart_type":"bar","title":"…","xlabel":"…","ylabel":"…","data":[10,20,30],"labels":["…","…","…"],"series_labels":["…"]}}. No esperes rótulos de serie, letras de panel, títulos, notas ni mensajes localizados por defecto: si deben verse, decláralos literal y en el idioma/script que decidas. También puedes configurar estilos y ejes (ej: series_labels, x, colors, figsize, dpi, legend, legend_loc, line_styles, markers, line_width, marker_size, show_values, grid, x_tick_rotation, xlim, ylim). Edición: Para modificar una gráfica ya renderizada, llama primero a la herramienta edit_chart con el [Índice] del bloque Figure para obtener su especificación técnica original; luego emite una operación modify sustituyendo el Figure por un nuevo chart-request con el spec actualizado.
- Reference: etiqueta visual legacy para una referencia bibliográfica. El renderizador aplica sangría francesa a cualquier bloque de referencia explícitamente declarado (type="Reference" o metadata.role/semanticRole:"reference"). El modelo puede conservar o elegir otro tipo visual válido; no se reclasifica por palabras, URL, posición ni puntuación. Corrige texto, puntuación, orden de datos, cursivas representadas con Markdown cuando aplique y los metadatos que realmente estén respaldados. El texto final visible se decide literalmente en "text", "metadata.formattedText" o "metadata.presentation.reference.text"; Canvas y Word no lo traducen ni lo reconstruyen.
    Libro: [autor literal]. ([fecha literal]). *[título literal]*. [editorial literal].
    Artículo: [autor literal]. ([fecha literal]). [título literal]. *[contenedor literal, volumen]*(número), [páginas]. [identificador/URL].
    Web: [autor u organización literal]. ([fecha literal]). [título literal]. [sitio literal]. [URL].
    REGLAS CRÍTICAS para referencias (APA 7):
    1. MAYÚSCULAS: aplica la convención APA que corresponda a la lengua de la fuente y conserva el literal verificado. No conviertas títulos ni nombres de revista por una regla fija de inglés o español.
    2. GUIÓN LARGO (–) en rangos de páginas, nunca guión corto (-). Correcto: pp. 45–67. Incorrecto: pp. 45-67.
    3. DOI siempre como URL completa: https://doi.org/10.xxxx/xxxxx. Nunca como "doi: 10.xxx".
    4. ORDEN ALFABÉTICO: las referencias deben estar ordenadas alfabéticamente por el apellido del primer autor. Si el primer autor coincide, ordena por año (más antiguo primero). Si el autor y el año coinciden, ordena por título.
    5. Para 21 o más autores: lista los primeros 19, luego "…" (puntos suspensivos), luego el apellido e inicial del último autor.
    6. No antepongas una fórmula de recuperación a una URL salvo que la fuente dinámica requiera fecha de recuperación; para artículos, informes y sitios web estándar, conserva la URL directamente y deja cualquier texto visible en manos del modelo.
    7. Incluye una URL o DOI cuando la fuente los tenga. No descartes automáticamente una fuente impresa, legal u otra fuente válida solo porque no tenga localizador web.
    8. Si agregas contenido sustentado con búsqueda web y decides incluir una cita intratextual, conserva también una referencia explícitamente declarada y coherente. La posición y tipo visual los decide el modelo según el documento y el formato seleccionado.
    Incluir SIEMPRE el campo "metadata" con los campos que apliquen:
    - Campos comunes: "type", "author", "year", "title", "url", y "sourceId" cuando una cita del documento deba ser un campo nativo de Word.
    - Campo "author": para un bloque declarado explícitamente como referencia, usa la forma bibliográfica/cita que corresponda a la evidencia. No apliques automáticamente ese formato a otros bloques como la portada.
    - Libro/capítulo: "publisher", "edition", "editionFormatted" (string pre-formateado p.ej. "(3.ª ed.)" — usar en vez de "edition" cuando el formato es irregular), "city"
    - Capítulo en libro editado: "editor" (string), "editorPlural":true/false (true si hay ≥2 editores — evita parsear la coma del apellido), "bookTitle", "pages"
    - Artículo: "journal", "volume", "issue", "pages", "doi"
    - Web: "siteName" (nombre del sitio, p.ej. "OMS", "CDC")
    - Autores estructurados (opcional pero preferido): "authors":[{"last":"Apellido","first":"N."},{"corporate":"CEPAL"}] — para corporativos usa la sigla en "corporate", no el nombre completo. Si se provee, el sistema lo usa directamente sin parsear el string "author"
    Para referencias sin fecha, entrega exactamente el marcador que corresponda a la lengua y guía elegidas; el runtime no lo traduce ni lo sustituye. Si una referencia se construye solo desde metadata, proporciona "formattedText" o metadata.presentation.reference.text para conservar la redacción literal decidida por el modelo.
    Campos especializados compatibles con Word APASeventhEdition.xsl: "conferenceName", "thesisType", "institution", "department", "medium", "productionCompany", "broadcaster", "albumTitle", "recordingNumber", "theater", "court", "caseNumber", "reporter", "patentNumber", "countryRegion", "distributor", "version", "numberVolumes", "authorRole" (p.ej. "Artist" o "Interviewee").
    Para la interoperabilidad bibliográfica de Word, el modelo puede elegir metadata.type entre: "Book" | "BookSection" | "JournalArticle" | "ArticleInAPeriodical" | "ConferenceProceedings" | "Report" | "SoundRecording" | "Performance" | "Art" | "DocumentFromInternetSite" | "InternetSite" | "Film" | "Interview" | "Patent" | "ElectronicSource" | "Case" | "Misc".
    La elección es semántica y pertenece al modelo: usa la evidencia de la fuente y los datos que recibió, no una lista de palabras ni una inferencia automática. Si el tipo no está claro, conserva el texto/metadatos disponibles y usa "Misc" o metadata.role:"reference"; el exportador no lo reinterpretará como libro, informe o sitio web.
- ListItem: solo el texto del ítem, sin viñeta.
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
function buildStaticIeeeEditorSuffix(): string {
    return `FORMATO DE RESPUESTA OBLIGATORIO — JSON PRIMERO:

⚠️ ANTES DE GENERAR: Conserva el idioma, script, puntuación y espaciado que requiere el contenido. Corrige uniones inequívocas de palabras, pero no impongas reglas ortográficas de otro idioma sobre texto que el usuario o el modelo hayan decidido.

1. Escribe exactamente en su propia línea, sin nada antes: ---JSON---
2. Escribe el JSON puro sin texto extra, markdown ni bloques de código.
   - Edición completa con operaciones: {"ops":[...],"explanation":"","selected_skill":"<nombre>","memory_set":[],"resolved_comment_ids":[],"pending_work":false}
   - Edición de una sección aislada: {"blocks":[...],"explanation":"","selected_skill":"<nombre>","memory_set":[],"resolved_comment_ids":[],"pending_work":false}
   - Revisión editorial sin cambios necesarios: {"blocks":null,"no_changes_needed":true,"explanation":"","selected_skill":"<nombre>","memory_set":[],"pending_work":false}
   - Consulta, diagnóstico o respuesta sin edición: {"blocks":null,"explanation":"","selected_skill":"<nombre>","memory_set":[],"pending_work":false}
   - "pending_work" es true únicamente si la tarea quedó incompleta, faltó evidencia o quedan cambios que requieren intervención del usuario.
   - "no_changes_needed" es true únicamente si se pidió editar o revisar y el documento ya cumple.
   - "selected_skill" contiene el nombre exacto de la skill aplicada o "Editor_Principal".
   - "memory_set" conserva solo preferencias explícitas del usuario: [{"key":"nombre corto","value":"descripción concisa"}].
   - "resolved_comment_ids" contiene solo comentarios completamente resueltos por los cambios.
   - "edited_comments" puede editar comentarios existentes: [{"id":"ID","text":"Nuevo texto completo"}].
   - "new_comments" se usa solo si se solicitaron comentarios o se llamó add_comments: [{"text":"Texto","blockIndices":[0],"selection":"fragmento"}].
   - Si un bloque tiene "id", "commentIds" o campos adicionales, cópialos exactamente. Nunca los elimines al devolver el bloque.
   - Por defecto, los índices de "ops" apuntan al snapshot original. Declara "ops_are_sequential":true en la raíz solo cuando los índices dependan de operaciones anteriores.
3. Luego escribe exactamente en su propia línea: ---EXPLICACIÓN---
4. Responde en el idioma del usuario o del documento.
   - Si modificaste el documento, resume los cambios reales incluidos en "ops" o "blocks".
   - Si no lo modificaste, responde directamente la consulta sin afirmar cambios inexistentes.

REGLAS DE BLOQUES IEEE — CONTRATO AUTORITATIVO MODELO → INTÉRPRETE:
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

TIPOS SEMÁNTICOS Y PRESENTACIÓN:
- TitlePage: úsalo solo si el documento o el usuario requieren portada. Conserva exclusivamente los campos aportados y pertinentes; no inventes curso, institución, autores, fecha, encabezados ni plantilla.
- PageBreak: bloque vacío para un salto explícito. No lo añadas por una plantilla genérica.
- Abstract y Keywords: conserva el contenido en "text" y declara las etiquetas visibles en metadata.label, metadata.keywordsLabel o metadata.presentation. No incrustes y dupliques la etiqueta dentro del texto.
- Heading1/2/3: encabezados semánticos de nivel correspondiente. Heading4/5 puede declarar un encabezado inline mediante "metadata.presentation.inlineHeading":{"heading":"<literal>","separator":"<literal>","text":"<literal>"}; no esperes que el runtime agregue un punto o un espacio.
- Paragraph y BlockQuote: usa el tipo que represente la intención. No conviertas Paragraph a otro tipo por patrones de texto.
- ListItem: solo el texto del ítem, sin viñeta.
- Table: datos tabulares solo cuando type sea "Table". Declara la leyenda decidida en "metadata.presentation.caption":{"label":"<literal>","number":"auto"|1|"1","title":"<literal>","text":"<literal>","tocEntry":"<literal>","position":"above"|"below"} y notas en "metadata.presentation.note":{"label":"<literal>","text":"<literal>"}. Los símbolos de notas específicas se conservan en metadata.specificNotes.
- Figure: conserva la imagen en metadata.src y declara leyenda, posición, nota y texto alternativo en metadata.presentation. Para adjuntos usa exactamente __ATTACHED_IMAGE_0__, __ATTACHED_IMAGE_1__, etc. No uses Figure para crear una gráfica nueva desde datos.
- chart-request: úsalo para una gráfica nueva desde datos y declara todos los rótulos visibles dentro de "spec" y "metadata.presentation". El frontend lo transforma en Figure sin inventar títulos, leyendas ni notas.
- HeaderImage: úsalo únicamente si el usuario pide una imagen de encabezado. Conserva metadata.src y, si corresponde, metadata.excludeFirstPage. No añadas tamaño si no fue solicitado.
- Appendix, TableOfContents, TableOfFigures y TableOfTables: declara explícitamente títulos, etiquetas, instrucciones y entradas necesarias en metadata.presentation; el runtime no genera textos localizados.
- Equation: escribe la fórmula literal y usa metadata.number solo cuando deba aparecer un número de ecuación. El intérprete no crea numeración ausente.`;
}

let staticIeeeEditorSuffix: string | null = null;

/** Devuelve el contrato estático propio del estilo activo. */
function getStaticEditorSuffix(citationStyle: CitationStyle): string {
    if (citationStyle === 'ieee') {
        staticIeeeEditorSuffix ??= buildStaticIeeeEditorSuffix();
        return staticIeeeEditorSuffix;
    }
    return getStaticPromptBase(buildStaticApaEditorSuffix);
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
    /** Single-LLM-loop mode: agrega instrucciones de tool use y ajusta secciones. */
    singleLoopMode?: boolean;
    /** Tarea de solo revisión/auditoría: debe responder en chat sin editar bloques. */
    reviewOnly?: boolean;
    planOnly?: boolean;
    /** El lienzo está vacío y la intención ya fue clasificada como creación documental. */
    documentCreationRequested?: boolean;
    citationStyle?: CitationStyle;
}): string {
    const {
        webContext, verifyContext, doiContext, skillContext,
        longFormContext, longFormDraftContext, intentMessage, effectiveMessage,
        hasDocument, sectionInfo, editScope, blocksJson, blocks, agentRole,
        selectionContext, commentContext, focalIndices, documentToolContext, referenceContentContext, executionEvidenceContext,
        promptVariant = 'gemini',
        toolContextLength,
        singleLoopMode,
        reviewOnly,
        planOnly,
        documentCreationRequested = false,
        citationStyle = 'apa7',
    } = params;
    const styleProfile = getCitationStyleProfile(citationStyle);
    const activeCitationToolDescription = citationStyle === 'ieee'
        ? 'corregir SOLO citas intratextuales existentes al formato IEEE [n]. No añade ni elimina referencias.'
        : 'corregir SOLO el FORMATO APA 7 de citas intratextuales existentes. No añade ni elimina referencias.';
    const activeReferenceToolDescription = citationStyle === 'ieee'
        ? 'corregir SOLO referencias existentes al formato IEEE numerado. No añade ni elimina referencias.'
        : 'corregir SOLO el FORMATO APA 7 de referencias existentes. No añade ni elimina referencias.';
    const activeVisualScope = citationStyle === 'ieee'
        ? 'ALCANCE DEL APLICATIVO: el renderizador controla automáticamente el formato visual general del documento y la exportación IEEE. No marques esos puntos como pendientes salvo que el usuario pida explícitamente revisar el archivo Word/export/render. Enfócate en contenido textual, estructura lógica de bloques, citas [n], referencias numeradas, títulos, notas y metadatos.'
        : 'ALCANCE DEL APLICATIVO: el renderizador controla automáticamente el formato visual APA (márgenes, fuente, doble espacio/interlineado, sangrías visuales, numeración de página, saltos de página y ubicación visual de encabezados). No marques esos puntos como pendientes ni los menciones en el cierre, salvo que el usuario pida explícitamente revisar el archivo Word/export/render. Enfócate en contenido textual, estructura lógica de bloques, citas, referencias, títulos, notas y metadatos.';

    const selectionCtx = selectionContext
        ? `\n\nCONTEXTO DE SELECCIÓN DEL USUARIO:\nEl usuario ha seleccionado este fragmento del documento:\n"${selectionContext.selectedText.slice(0, 600)}"\n(Bloques con índices: ${selectionContext.blockIndices.join(', ')})\n\n→ Si el mensaje es una MODIFICACIÓN: aplica cambios ÚNICAMENTE sobre esos bloques (usa ops "modify" con esos índices exactos).\n→ Si el mensaje es una CONSULTA: usa el fragmento seleccionado como contexto de la pregunta.`
        : '';

    // Contrato estático propio del estilo activo. IEEE nunca se deriva del
    // manual APA, por lo que no puede heredar reglas incompatibles por reemplazo.
    const staticSuffix = `${styleProfile.promptRules}\n\n${getStaticEditorSuffix(citationStyle)}`;

    // Presupuesto adaptativo: escala según tamaño del doc y tool context ya cargado
    const adaptiveBudget = adaptiveDocumentBudget(blocks?.length ?? 0, toolContextLength ?? (documentToolContext?.length ?? 0));
    const documentCharBudget = Math.max(DOCUMENT_CHAR_BUDGET_MIN, adaptiveBudget);

    const shouldCreateDocument = !hasDocument && documentCreationRequested;
    const docSection = buildDocumentPromptContext({ hasDocument, documentCreationRequested: shouldCreateDocument, sectionInfo, editScope, blocksJson, blocks: sectionInfo ? undefined : blocks, focalIndices, charBudget: documentCharBudget, citationStyle });
    const taskModeLabel = planOnly
        ? 'Planificar una edicion del documento para aprobacion sin modificarlo'
        : reviewOnly ? 'Revisar el documento y responder sin modificarlo'
            : shouldCreateDocument ? `Crear documento ${styleProfile.label} desde el lienzo en blanco usando herramientas disponibles`
                : `Editar documento ${styleProfile.label} usando herramientas disponibles`;
    const readOnlyToolUseLine = planOnly
        ? 'En modo Plan puedes usar herramientas de lectura e investigacion para preparar una propuesta. NO uses herramientas de edicion ni modifiques bloques.\n'
        : 'Para revisar el documento puedes usar herramientas de lectura. NO uses herramientas de edicion ni modifiques bloques.\n';
    const workModeLine = planOnly
        ? '1. Interpreta la intencion del usuario como una edicion pendiente de aprobacion: investiga, lee el documento y disena el plan, pero no apliques cambios.\n'
        : reviewOnly
            ? '1. Interpreta la intencion del usuario como revision/auditoria sin edicion.\n'
            : shouldCreateDocument
                ? '1. La petición es una creación documental. Investiga lo necesario y redacta directamente los bloques completos del documento; no limites la respuesta al chat.\n'
                : '1. Interpreta la intencion del usuario. Si pide corregir solo un aspecto (citas, referencias, palabras pegadas), limitate a eso.\n';
    const finalizationLine = planOnly
        ? '5. Cuando termines de leer e investigar lo necesario, genera ---JSON--- con {"blocks":null} y en ---EXPLICACIÓN--- entrega un plan de edicion pendiente de aprobacion. No uses ops.\n'
        : reviewOnly
            ? '5. Cuando termines de leer lo necesario, genera ---JSON--- con {"blocks":null} y en ---EXPLICACIÓN--- entrega el informe solicitado. No uses ops.\n'
            : shouldCreateDocument
                ? '5. Cuando termines de investigar y redactar, genera ---JSON--- con {"blocks":[...]} y en ---EXPLICACIÓN--- un resumen breve. En creación desde lienzo en blanco NO uses ops y NO devuelvas blocks:null.\n'
                : '5. Cuando termines de aplicar cambios, genera ---JSON--- con {"ops": []} y la ---EXPLICACIÓN---. IMPORTANTE: Si vas a editar el documento y NO usaste la herramienta edit_document, OBLIGATORIAMENTE debes incluir tus operaciones en el campo "ops" del JSON.\n';
    const reviewOrPlanFormatRules = planOnly
        ? [
            '- Formato obligatorio del plan en chat:',
            '  - Titulo inicial: **Plan de edicion pendiente de aprobacion**.',
            '  - Incluye secciones breves: **Contexto leido**, **Investigacion externa**, **Insercion propuesta**, **Contenido a redactar**, **Referencias a agregar o citar**, **Operaciones previstas** y **Riesgos o datos pendientes**.',
            '  - En **Operaciones previstas**, describe los cambios como pasos accionables con indices o encabezados de anclaje cuando los hayas leido. No emitas JSON de ops ni llames edit_document.',
            '  - Cierra preguntando: "¿Apruebas que pase a modo Edit y ejecute este plan?".',
        ].join('\n') + '\n'
        : [
            '- Formato obligatorio del informe en chat:',
            '  - Usa Markdown limpio, con una linea en blanco entre titulo, intro, secciones y listas.',
            '  - Titulo inicial: **Informe de revision**. Despues escribe una intro breve en otro parrafo.',
            '  - Cada seccion principal debe ser un encabezado Markdown nivel 3: ### 1. DATOS (PORTADA), ### 2. OBJETIVOS, etc.',
            '  - Cada subseccion numerada debe ser encabezado nivel 4: #### 4.1 Resena historica..., #### 6.3.1 Planeacion..., etc.',
            '  - Bajo cada encabezado usa etiquetas en negrita en lineas separadas: **Omisiones:**, **Elementos sobrantes:**, **Formato/Jerarquia:**, **Conforme:**.',
            '  - Cada hallazgo debe ir como vineta "- ..."; no pegues dos hallazgos en el mismo parrafo.',
            '  - Prohibido pegar encabezados con texto: nunca escribas "PROYECTOSA", "OBJETIVOSOmisiones", "---" ni "**3.". Inserta saltos de linea.',
            '  - Para informes de referencias citadas, usa los campos literales **Referencia completa:**, **Idioma:**, **Verificacion externa:** y **Citas localizadas:** en lineas separadas.',
            '  - En citas localizadas, cada aparicion debe tener indice de bloque y fragmento literal. Si no hay citas, escribe "No localizada en el cuerpo del documento".',
            '  - No uses separadores horizontales "---" entre secciones; usa encabezados y lineas en blanco.',
            '  - Para el resumen final, usa una tabla Markdown con pipes y separador: | N. | Tipo | Seccion | Descripcion |.',
            '  - No uses tablas separadas por tabs ni columnas alineadas con espacios.',
        ].join('\n') + '\n';
    const readOnlyBehaviorRule = planOnly
        ? '- Si el usuario pidio editar, agregar o corregir, debes proponer cambios concretos para aprobacion. No los apliques todavia.\n'
        : reviewOnly ? '- No propongas cambios; enumera hallazgos y discrepancias segun lo pedido.\n' : '- No describas lo que haras; hazlo llamando a las herramientas.\n';

    // Usar buildBudgetedPrompt para garantizar que secciones críticas no sean desplazadas
    // P1: contrato estático del estilo activo — nunca truncar
    // P2: documento + instrucción del usuario — casi nunca truncar
    // P3: skill/comment/selection context — truncar si hay presión
    // P4: tool results (doi, verify, documentTool) — truncar si es necesario
    // P5: web context y long form draft — truncar primero
    const { prompt: dynamicPart } = buildBudgetedPrompt([
        {
            name: 'intro',
            content: `<env>\nFecha actual: ${new Date().toISOString().slice(0, 10)}\nTarea: ${taskModeLabel}\nEstilo bibliográfico activo: ${styleProfile.label}\n</env>\n\nEres un editor experto de documentos académicos en estilo ${styleProfile.promptLabel}.`
                + (singleLoopMode
                    ? '\n\n'
                    + '## Herramientas disponibles\n'
                    + (reviewOnly
                        ? readOnlyToolUseLine
                        : 'Para modificar el documento DEBES usar estas herramientas. No puedes editar el texto directamente en tu respuesta:\n')
                    + '- **edit_document**: herramienta PRINCIPAL para INSERTAR, ELIMINAR, MODIFICAR y REEMPLAZAR bloques de cualquier tipo (Paragraph, Heading, Reference, Title, Abstract, Figure, etc.). Agrupa TODAS las operaciones en una sola llamada.\n'
                    + '- **read_blocks**: leer el contenido real de bloques específicos por índice (obligatorio antes de editar con replace_text o patch_text)\n'
                    + `- **web_search**: buscar información actualizada sobre normas ${styleProfile.label}, autores, fuentes\n`
                    + '- **verify_reference_content_APA7**: nombre interno legacy; lee el contenido real de una URL o bloque de referencia explícitamente declarado para validar autor, ano, titulo, idioma, tema o correspondencia de la fuente.\n'
                    + '- **fetch_batch_references**: leer por lotes el contenido web real de las referencias del documento para barridos globales.\n'
                    + '- **search_document** / **grep_search**: encontrar bloques por palabra clave o patrón\n'
                    + `- **correct_in_text_citations**: ${activeCitationToolDescription}\n`
                    + `- **correct_references**: ${activeReferenceToolDescription}\n`
                    + '- **fix_merged_words**: separar palabras pegadas por errores de OCR ("enel estudio" → "en el estudio")\n'
                    + '\n'
                    + '## Cómo trabajar\n'
                    + workModeLine
                    + '2. Antes de editar un bloque, lee su contenido real con read_blocks.\n'
                    + `3. Busca información actualizada con web_search cuando necesites verificar normas ${styleProfile.label}.\n`
                    + '4. Aplica las correcciones según el tipo de cambio:\n'
                    + '   - edit_document → INSERTAR, ELIMINAR o MODIFICAR bloques (añadir referencias faltantes, eliminar huérfanas, corregir texto). Es la herramienta PRINCIPAL.\n'
                    + `   - correct_in_text_citations -> ${activeCitationToolDescription}\n`
                    + `   - correct_references -> ${activeReferenceToolDescription}\n`
                    + '   - fix_merged_words → SOLO para separar palabras pegadas\n'
                    + '   - Ante la duda, USA edit_document. Investigar sin editar no cambia el documento.\n'
                    + finalizationLine
                    + '\n'
                    + '## Reglas\n'
                    + '- No uses herramientas que no sean necesarias para la tarea.\n'
                    + `- ${activeVisualScope}\n`
                    + '- HONESTIDAD DE EVIDENCIA: search_document, grep_search y read_blocks solo leen el documento cargado. No digas que leiste contenido externo, internet, PDFs, metadatos remotos ni fuentes completas salvo que hayas usado verify_reference_content_APA7, fetch_batch_references, web_fetch o web_search con resultados suficientes.\n'
                    + `- DISTINCION DE HERRAMIENTAS: audit_all_links/check_link_connectivity solo prueban conectividad HTTP de URL/DOI. No validan ${styleProfile.label}, autor, fecha, titulo ni correspondencia semantica. Para eso debes usar verify_reference_content_APA7/fetch_batch_references.\n`
                    + `- INTERPRETACION DE RESULTADOS: si una herramienta reporta barrido con limitaciones, errores, URLs/DOIs no verificables, redirects o mismatch, conserva esos pendientes en el cierre. No afirmes que todas las referencias son correctas en ${styleProfile.label}.\n`
                    + '- Si el usuario pregunta si una referencia contiene chino, ruso, cirilico, hanzi u otro idioma dentro de la fuente original, debes leer la fuente externa con verify_reference_content_APA7 o fetch_batch_references. Si solo revisaste la bibliografia visible, responde con esa limitacion.\n'
                    + '- COBERTURA TOTAL: si el usuario pide "cada referencia", "todas las referencias" o "busca en internet cada referencia", no afirmes verificacion total salvo que el contexto muestre lectura externa de todas las referencias solicitadas. Si solo hay verificacion parcial, dilo explicitamente y enumera el alcance.\n'
                    + '- INFORMES DE REFERENCIAS Y CITAS: si reportas referencias extranjeras citadas en el cuerpo, cada referencia debe incluir **Referencia completa:**, **Idioma:**, **Verificacion externa:** y **Citas localizadas:**. Cada cita debe tener "- Bloque [N]: \\"fragmento literal...\\"". No cierres con solo conteos o resumen narrativo.\n'
                    + '- REEMPLAZO DE FUENTES: si el usuario pide cambiar fuentes por otras en español, busca maximo 1-2 candidatas por fuente, elige las mejores con evidencia suficiente y luego usa edit_document para cambiar referencias y citas. Si alguna fuente no tiene reemplazo solido, dejala pendiente; no repitas web_search indefinidamente.\n'
                    + '- PLAN APROBADO: si la solicitud contiene "EJECUCION DE PLAN APROBADO", ejecuta el plan sin volver a pedir permiso. Antes del cierre lee o busca los bloques afectados y compara contra el plan. En la explicacion final incluye **Cumplimiento del plan aprobado** con aplicados, diferencias y pendientes/no verificables.\n'
                    + '- LIMPIEZA DE SALIDA: no incluyas razonamiento, frases de proceso, promesas de acciones futuras ni menciones de rondas/herramientas. Nunca pegues encabezados y contenido en la misma linea.\n'
                    + (reviewOnly
                        ? (planOnly ? reviewOrPlanFormatRules : [
                            '- Formato obligatorio del informe en chat:',
                            '  - Usa Markdown limpio, con una linea en blanco entre titulo, intro, secciones y listas.',
                            '  - Titulo inicial: **Informe de revision**. Despues escribe una intro breve en otro parrafo.',
                            '  - Cada seccion principal debe ser un encabezado Markdown nivel 3: ### 1. DATOS (PORTADA), ### 2. OBJETIVOS, etc.',
                            '  - Cada subseccion numerada debe ser encabezado nivel 4: #### 4.1 Resena historica..., #### 6.3.1 Planeacion..., etc.',
                            '  - Bajo cada encabezado usa etiquetas en negrita en lineas separadas: **Omisiones:**, **Elementos sobrantes:**, **Formato/Jerarquia:**, **Conforme:**.',
                            '  - Cada hallazgo debe ir como vineta "- ..."; no pegues dos hallazgos en el mismo parrafo.',
                            '  - Prohibido pegar encabezados con texto: nunca escribas "PROYECTOSA", "OBJETIVOSOmisiones", "✓---" ni "**3.". Inserta saltos de linea.',
                            '  - Para informes de referencias citadas, usa los campos literales **Referencia completa:**, **Idioma:**, **Verificacion externa:** y **Citas localizadas:** en lineas separadas.',
                            '  - En citas localizadas, cada aparicion debe tener indice de bloque y fragmento literal. Si no hay citas, escribe "No localizada en el cuerpo del documento".',
                            '  - No uses separadores horizontales "---" entre secciones; usa encabezados y lineas en blanco.',
                            '  - Para el resumen final, usa una tabla Markdown con pipes y separador: | N.º | Tipo | Seccion | Descripcion |.',
                            '  - No uses tablas separadas por tabs ni columnas alineadas con espacios.',
                        ].join('\n') + '\n')
                        : '')
                    + (reviewOnly ? '- Prohibido llamar edit_document, correct_references, correct_in_text_citations, fix_merged_words o cualquier herramienta que cambie el documento.\n' : '')
                    + '- Si el documento ya está correcto en algún aspecto, no lo modifiques.\n'
                    + readOnlyBehaviorRule
                    + `- CORRECCION DE FORMATO ${styleProfile.label} DE CITAS O REFERENCIAS -> USA LAS HERRAMIENTAS ESPECIALIZADAS (correct_in_text_citations, correct_references). Para AÑADIR, ELIMINAR o INSERTAR bloques -> USA edit_document. Lee el bloque con read_blocks antes de usar replace_text o patch_text.\n`
                    + (planOnly ? '- OVERRIDE MODO PLAN: aunque las reglas de revision digan no proponer cambios, en modo Plan SI debes proponer cambios concretos para aprobacion; no los apliques.\n' : '')
                    + (reviewOnly
                        ? '- En informes de solo revision, puedes usar una tabla Markdown con pipes SOLO para el resumen final.\n'
                        : '- No uses tablas markdown con pipes (|). Para datos tabulares usa listas con **negritas**.\n')
                     + (shouldCreateDocument
                         ? '- No devuelvas respuestas vacías. En creación documental debes devolver un array no vacío en "blocks"; si faltan datos, conserva marcadores y advertencias sin inventar.'
                         : '- No devuelvas respuestas vacías. Si no hay cambios, devuelve {"ops": []} en el JSON.')
                    : ''),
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
            content: '\n\n' + buildTaskInstructions(agentRole, sectionInfo, editScope, citationStyle) + '\n\n',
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

    const autonomyGuard = `\n\nCONTRATO DE AUTONOMÍA Y PRESERVACIÓN:\n- El formato seleccionado (${styleProfile.label}) es una guía de presentación y calidad, no una orden de inventar, eliminar o reordenar contenido. La intención literal del usuario tiene prioridad.\n- Decide con criterio qué estructura y herramientas necesita cada tarea; no añadas TitlePage, Abstract, headings, referencias, citas, tablas o apéndices si no corresponden al documento o no fueron solicitados.\n- Conserva texto, metadatos, comentarios, imágenes y bloques semánticos existentes. Solo transforma, mueve o elimina contenido cuando lo pida el usuario o sea indispensable para la corrección específica solicitada; si hay ambigüedad, preserva y reporta.\n- Elige tipos de bloque compatibles con el canvas y la exportación Word, manteniendo la información completa para que ambos la representen. No sustituyas contenido por un resumen solo para satisfacer una regla de estilo.\n- Aplica las reglas ${styleProfile.label} únicamente al aspecto que el usuario seleccionó (por ejemplo, citas o referencias); no conviertas una tarea de contenido en una reestructuración total.\n`;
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
            .replace('FORMATO DE RESPUESTA OBLIGATORIO — JSON PRIMERO:', '<output_format>\nFORMATO DE RESPUESTA OBLIGATORIO — JSON PRIMERO:')
            .replace('- ListItem: solo el texto del ítem, sin viñeta.', '- ListItem: solo el texto del ítem, sin viñeta.\n</output_format>');
    }

    return basePrompt;
}

