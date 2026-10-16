import fs from 'fs';
import path from 'path';

import { info } from '@/lib/logger';
import { loadSkills } from '@/lib/skills';
import { hasRunnableEditOps } from '@/lib/chat-edit/toolExecutionTracker';
import { getCitationStyleProfile, normalizeCitationStyle, type CitationStyle } from '@/lib/citationStyle';
import { getDocumentFormatProfile, isSrsFormat, normalizeDocumentFormat, type DocumentFormat } from '@/lib/documentFormat';

/** Tools that change citations, references or document blocks: in an SRS they must respect its identifiers and structure. */
const SRS_GUARDED_TOOLS = new Set([
    'edit_document',
    'correct_in_text_citations',
    'enforce_parenthetical_citations',
    'correct_references',
    'audit_in_text_citations',
    'find_unused_references',
    'fix_merged_words',
]);
/**
 * Providers whose models tend to glue words together in their output (Z.ai/GLM,
 * DeepSeek). fix_merged_words exists for them; other models do not need it.
 */
export const MERGED_WORDS_PROVIDERS = new Set(['zai', 'deepseek']);

const SRS_GUARD_NOTE = 'En una SRS IEEE 830 no alteres identificadores de requisito (RF-01), la numeración automática de los títulos ni la estructura de la plantilla (metadata.srsSection).';

/** Skills whose rules are APA *layout* or IEEE-paper citations; in an SRS only their reference/citation rules apply. */
const SRS_APA_LAYOUT_SKILLS = new Set([
    'Especialista_APA7',
    'Motor_de_Estructuracion_Actor',
    'Motor_de_Estructuracion_Evaluator',
    'Redactor_Academico',
    'Expansor_de_Contenido',
    'Analizador_y_Resumidor',
]);

function adaptSkillDescriptionForFormat(skillName: string, description: string, format: DocumentFormat): string {
    const formatProfile = getDocumentFormatProfile(format);
    const isSrs = isSrsFormat(format);
    if (skillName === 'Especialista_IEEE830') {
        return isSrs
            ? `${description}\n\nEl formato activo es IEEE 830: esta skill gobierna la estructura obligatoria de la plantilla SRS y la calidad de los requisitos; las citas y referencias usan APA 7.`
            : `${description}\n\nSolo aplica cuando el formato activo es IEEE 830 (SRS). El formato activo es ${formatProfile.label}: no mezcles la estructura SRS con él; pide al usuario que cambie el formato en Configuración antes de crear o reestructurar una SRS (sí puedes evaluar requisitos ya escritos sin modificar la estructura).`;
    }
    if (isSrs && SRS_APA_LAYOUT_SKILLS.has(skillName)) {
        return `${description}\n\nEl formato activo es IEEE 830 (SRS): usa esta skill solo para citas y referencias APA 7; no apliques su maquetación (portada académica, resumen, encabezados centrados, doble espacio, sangría de primera línea).`;
    }
    if (isSrs && skillName === 'Especialista_IEEE') {
        return `${description}\n\nEl formato activo es IEEE 830 (SRS), que cita con APA 7: no uses citas numéricas [n] ni referencias IEEE.`;
    }
    return description;
}

export interface ToolCall {
    name: string;
    args: Record<string, unknown>;
    id?: string;
    thoughtSignature?: string;
}

export type ToolPlannerProvider = 'gemini-api' | 'gemini-cli' | string | undefined;

export type ToolDeclaration = {
    name: string;
    description: string;
    parameters: {
        type: 'object';
        properties: Record<string, unknown>;
        required?: string[];
    };
};

/** Carga las declaraciones de herramientas base desde config/tools.json */
function loadBaseTools(): ToolDeclaration[] {
    const toolsPath = path.join(process.cwd(), 'src', 'config', 'tools.json');
    if (!fs.existsSync(toolsPath)) return [];
    try {
        const content = fs.readFileSync(toolsPath, 'utf8');
        const currentYear = new Date().getFullYear().toString();
        const withYear = content.replace(/\{\{year\}\}/g, currentYear);
        return JSON.parse(withYear);
    } catch (e) {
        console.error('Error al cargar base tools:', e);
        return [];
    }
}

function adaptToolDescriptionForStyle(tool: ToolDeclaration, citationStyle: CitationStyle): string {
    if (citationStyle !== 'ieee') return tool.description;
    const ieeeDescriptions: Record<string, string> = {
        web_search: [
            'Busca fuentes reales, datos actualizados o informacion factual para sostener contenido nuevo en IEEE.',
            'Usala cuando el usuario pida fuentes reales, datos recientes o evidencia externa.',
            'Si el modelo decide usar los resultados en un documento IEEE, aplícalos como citas numéricas [n] y referencias numeradas; declara cualquier encabezado bibliográfico literal en JSON.',
            'No equivale a validar una referencia existente; para leer contenido real de una fuente concreta usa verify_reference_content_APA7 o fetch_batch_references.',
        ].join(' '),
        check_link_connectivity: [
            'Comprueba si una o varias URLs estan activas.',
            'No valida autor, titulo, ano, contenido ni formato IEEE.',
            'Para validacion bibliografica profunda usa verify_reference_content_APA7 o fetch_batch_references.',
        ].join(' '),
        audit_all_links: [
            'Extrae y comprueba URLs/DOIs presentes en las referencias del documento.',
            'Sirve para detectar links rotos o disponibilidad general.',
            'No valida formato IEEE ni correspondencia semantica de la fuente.',
        ].join(' '),
        correct_in_text_citations: [
            'Corrige todas las citas intratextuales EXISTENTES al formato IEEE usando como fuente de verdad las referencias finales ya presentes en el documento.',
            'Usala solo cuando revisar o corregir citas existentes sea la tarea principal.',
            'Debe producir citas numericas [n], normalizar listas/rangos y evitar cualquier cita autor-fecha.',
        ].join(' '),
        enforce_parenthetical_citations: [
            'Convierte citas intratextuales a formato parentetico APA 7 cuando el usuario lo solicite explicitamente.',
            'No la uses para una correccion IEEE normal: en ese caso conserva citas numericas [n] y usa correct_in_text_citations.',
            'Si la solicitud pide convertir entre estilos, el modelo decide la herramienta y el formato de destino a partir de la instruccion.',
        ].join(' '),
        correct_references: [
            'Corrige o actualiza la lista final de referencias EXISTENTES en estilo IEEE sin tocar el resto del documento.',
            'Al corregir referencias explícitamente declaradas, conserva evidencia disponible y aplica numeración [n] y orden por primera aparición cuando corresponda; no impongas el texto del encabezado bibliográfico.',
            'No la uses para redactar contenido nuevo; si el modelo decide insertar una fuente, el editor principal puede usar cualquier tipo visual y declarar el rol bibliográfico explícitamente.',
        ].join(' '),
        verify_reference_content_APA7: [
            'Lee el contenido real de una fuente web concreta para validacion bibliografica profunda en el estilo activo.',
            'El nombre interno conserva APA7 por compatibilidad, pero en IEEE valida correspondencia de autor, titulo, ano, tema, DOI/URL y contenido para referencias numeradas.',
            'No busca fuentes nuevas; para eso usa web_search.',
        ].join(' '),
        edit_document: [
            'Aplica operaciones estructuradas sobre bloques del documento.',
            'En IEEE, presenta como [n] los bloques que el modelo haya declarado explícitamente como referencias; no ordenes alfabéticamente.',
            'Si decides reordenar referencias, calcula el orden por primera aparición y envíalo completo en sort_references.sourceIds (o sort_references.indices). El runtime aplica literalmente esa permutación y nunca calcula el orden.',
        ].join(' '),
    };

    return ieeeDescriptions[tool.name] ?? [
        tool.description,
        'En IEEE, respeta citas numericas [n], referencias numeradas y orden por primera aparicion cuando aplique; la etiqueta bibliográfica se decide y declara en JSON.',
    ].join(' ');
}

export function getAvailableToolDeclarations(options: {
    provider?: ToolPlannerProvider;
    apiKey?: string;
    codexManagedWebSearchEnabled?: boolean;
    managedWebSearchEnabled?: boolean;
    sessionId?: string;
    citationStyle?: CitationStyle;
    documentFormat?: DocumentFormat;
    /** Only the single loop applies document mutations by itself. */
    includeSrsTemplateTool?: boolean;
}): ToolDeclaration[] {
    const style = normalizeCitationStyle(options.citationStyle);
    const documentFormat = normalizeDocumentFormat(options.documentFormat, options.citationStyle);
    const isSrs = isSrsFormat(documentFormat);
    const styleProfile = getCitationStyleProfile(style);
    const baseTools = loadBaseTools().filter(tool => {
        if (tool.name === 'fix_merged_words' && !MERGED_WORDS_PROVIDERS.has(String(options.provider ?? ''))) return false;
        if (tool.name === 'web_search' && options.managedWebSearchEnabled === false) return false;
        if (tool.name === 'web_search' && options.provider === 'openai-codex' && options.codexManagedWebSearchEnabled === false) {
            return false;
        }
        return true;
    }).map(tool => ({
        ...tool,
        description: `${adaptToolDescriptionForStyle(tool, style)}${isSrs && SRS_GUARDED_TOOLS.has(tool.name) ? `\n\n${SRS_GUARD_NOTE}` : ''}\n\nEstilo bibliográfico activo: ${styleProfile.label}. ${styleProfile.promptRules}`,
    }));

    // Inyectar Skills dinámicas como herramientas virtuales (Progressive Disclosure)
    const skills = loadSkills();
    // Keep the complete skill catalog available in every selected format. The
    // active style is passed as context below, but the model must be able to
    // choose a specialized skill when the user's request explicitly calls for
    // it (including format conversion or mixed-format documents).
    const skillTools: ToolDeclaration[] = skills.map(skill => {
        const baseDescription = style === 'ieee'
            ? `${adaptToolDescriptionForStyle({ name: `skill_${skill.metadata.name}`, description: skill.metadata.description, parameters: { type: 'object', properties: {} } }, style)}\n\nEstilo bibliográfico activo: ${styleProfile.label}. ${styleProfile.promptRules}`
            : skill.metadata.description;
        const description = adaptSkillDescriptionForFormat(skill.metadata.name, baseDescription, documentFormat);
        return {
        name: `skill_${skill.metadata.name}`,
        description,
        parameters: {
            type: 'object',
            properties: {}
        }
    };
    });

    const grepSearchTool: ToolDeclaration = {
        name: 'grep_search',
        description: 'Busca contenido en los bloques del documento utilizando una expresión regular (Regex). Es extremadamente rápida y exacta. Devuelve el número de bloque y el contenido que hace match. CUÁNDO NO USAR: No la uses si el texto que buscas puede tener variaciones de formato o acento; en ese caso usa search_document. PREFIERE SOBRE: search_document cuando conoces el patrón exacto (ej: un apellido, un número, una cita). CASOS BORDE: Si no hay resultados, intenta sin diacríticos o con alternativas (ej: "Garc[ií]a" en vez de "García").',
        parameters: {
            type: 'object',
            properties: {
                regex: { type: 'string', description: 'La expresión regular de JavaScript a buscar. REGLA ESTRICTA: Si buscas una fuente puntual que el humano te pidió en el último mensaje, DEBES buscar únicamente esa fuente. ¡TIENES PROHIBIDO concatenar con | nombres de fuentes de turnos pasados del historial! Si lo haces, destruirás la consulta actual.' },
                case_insensitive: { type: 'boolean', description: 'Ignorar mayúsculas y minúsculas (flag i). Por defecto es true.' },
                type: { type: 'string', description: 'Restringir la búsqueda a cualquier tipo visual de bloque elegido por el modelo (ej: "Reference", "Paragraph", "RequirementMatrix"). "Reference" también incluye bloques con rol bibliográfico explícito en metadata. Opcional.' }
            },
            required: ['regex']
        },
    };

    const searchDocumentTool: ToolDeclaration = {
        name: 'search_document',
        description: 'Busca bloques en el documento que contengan una palabra clave o sean de un tipo visual específico. Devuelve el bloque coincidente MÁS los N bloques vecinos (context_radius). Úsala para localizar secciones antes de editarlas. CUÁNDO NO USAR: No la uses si el bloque ya está visible en el CONTEXTO DE LECTURA del sistema. No repitas la misma query dos veces. PREFIERE SOBRE: read_blocks cuando no sabes el índice exacto del bloque. PREFIERE SOBRE: grep_search cuando el texto puede tener variaciones de formato. CASOS BORDE: type="Reference" busca la bibliografía declarada explícitamente, incluso si conserva otro tipo visual; usa full_json=true si vas a editar el bloque.',
        parameters: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Texto a buscar (case-insensitive). Puede estar vacío si solo filtrás por tipo.' },
                type: { type: 'string', description: 'Filtrar por cualquier tipo visual de bloque. Usa "Reference" para buscar bloques de referencia declarados explícitamente, aunque su tipo visual sea personalizado (opcional).' },
                context_radius: { type: 'number', description: 'Cuántos bloques antes y después de cada coincidencia incluir (por defecto 2, máximo 5).' },
                full_json: { type: 'boolean', description: 'Si true, devuelve el JSON completo de los bloques coincidentes (necesario antes de editar). Si false, solo preview de texto.' },
            },
        },
    };

    const readBlocksTool: ToolDeclaration = {
        name: 'read_blocks',
        description: 'Lee un rango específico de bloques del documento por índice (MÁXIMO 30 bloques por llamada, si pides un rango mayor se truncará silenciosamente). Equivale a leer líneas X a Y en un editor de código. Útil para inspeccionar el contenido exacto de una sección antes de editarla. CUÁNDO NO USAR: No la uses sin antes conocer el índice aproximado; primero usa grep_search o search_document para localizar el bloque. No la uses si el bloque ya está en el contexto de lectura. PREFIERE SOBRE: search_document cuando ya conoces el índice del bloque y quieres ver sus vecinos en rango.',
        parameters: {
            type: 'object',
            properties: {
                from: { type: 'number', description: 'Índice del bloque inicial (inclusivo, empieza en 0).' },
                to: { type: 'number', description: 'Índice del bloque final (inclusivo).' },
            },
        },
    };
    const versionTools: ToolDeclaration[] = options.sessionId
        ? [
            {
                name: 'list_document_versions',
                description: 'Lista las versiones recientes guardadas del documento actual. Úsala cuando el usuario pida recuperar, restaurar o volver a una versión anterior, o cuando diga que algo antes estaba mejor y quiere ese contenido exacto.',
                parameters: { type: 'object', properties: {} },
            },
            {
                name: 'read_version_blocks',
                description: 'Lee bloques de una versión anterior del documento. Si no envías versionId, usa la versión previa más reciente. Puedes filtrar por type y/o query para recuperar exactamente referencias, párrafos o bloques que existían antes. Úsala cuando el usuario diga "deja las que estaban", "vuelve a poner eso" o pida restaurar URLs o referencias anteriores.',
                parameters: {
                    type: 'object',
                    properties: {
                        versionId: { type: 'string', description: 'ID de la versión a leer. Opcional; por defecto usa la más reciente.' },
                        type: { type: 'string', description: 'Filtrar por cualquier tipo visual de bloque; "Reference" incluye roles bibliográficos explícitos. Opcional.' },
                        query: { type: 'string', description: 'Texto a buscar dentro de los bloques de esa versión. Opcional.' },
                        limit: { type: 'number', description: 'Máximo de bloques a devolver. Por defecto 10, máximo 20.' },
                    },
                },
            },
        ]
        : [];

    const srsTemplateTool: ToolDeclaration[] = isSrs && options.includeSrsTemplateTool
        ? [{
            name: 'insert_srs_template',
            description: 'Inserta en el documento la plantilla IEEE 830 (SRS) de forma determinista: con el lienzo vacío crea la plantilla completa (portada, ficha del documento, contenido, secciones 1 a 5); en un documento existente añade solo las secciones que faltan en su posición de la plantilla sin modificar ni borrar lo que ya hay (si el documento no tiene estructura SRS coloca la plantilla completa antes de su contenido, que debes mover a las secciones con edit_document). Úsala al crear o reestructurar una SRS ANTES de redactar; nunca inventes la estructura a mano.',
            parameters: {
                type: 'object',
                properties: {
                    projectName: { type: 'string', description: 'Nombre del proyecto (portada). Opcional; no lo inventes.' },
                    revision: { type: 'string', description: 'Revisión del documento (portada y ficha). Opcional.' },
                    author: { type: 'string', description: 'Autor (ficha del documento). Opcional.' },
                    date: { type: 'string', description: 'Fecha (ficha del documento). Opcional.' },
                    organization: { type: 'string', description: 'Organización (portada). Opcional.' },
                },
            },
        }, {
            name: 'add_srs_requirement',
            description: 'Añade UN requisito funcional a la SRS (título + tabla de requisito + descripción) en su posición correcta de 3.2 en un solo paso, sin que calcules índices ni muevas bloques. Úsala para cada requisito nuevo en lugar de edit_document con insert/move: esas inserciones por índice dejan tablas y títulos desordenados. Rellena la tabla con lo que el usuario aportó; no inventes fuente ni prioridad (déjalas vacías si no las dio). Para cambiar un requisito existente usa edit_document (modify).',
            parameters: {
                type: 'object',
                properties: {
                    id: { type: 'string', description: 'Identificador estable sin corchetes, p. ej. RF-02. Debe ser único.' },
                    name: { type: 'string', description: 'Nombre del requisito (también es el texto del título, salvo que indiques heading).' },
                    description: { type: 'string', description: 'Descripción: entradas, proceso, salidas y validaciones, con una sola obligación y valores medibles. Separa párrafos con una línea en blanco.' },
                    type: { type: 'string', enum: ['requirement', 'constraint'], description: 'requirement (por defecto) o constraint.' },
                    priority: { type: 'string', enum: ['high', 'medium', 'low'], description: 'Prioridad solo si el usuario la indicó.' },
                    source: { type: 'string', description: 'Fuente del requisito solo si el usuario la indicó.' },
                    heading: { type: 'string', description: 'Texto del título si debe diferir del nombre. Sin numeración.' },
                    afterId: { type: 'string', description: 'Identificador del requisito tras el cual insertar; por defecto, tras el último requisito funcional.' },
                },
                required: ['id', 'name'],
            },
        }]
        : [];

    // Applied by the single loop itself, like the SRS template tools.
    const pageOrientationTool: ToolDeclaration[] = options.includeSrsTemplateTool
        ? [{
            name: 'set_page_orientation',
            description: 'Pone un rango de bloques en orientación horizontal (landscape) o vertical (portrait). El lienzo y la exportación a Word colocan ese tramo en páginas propias con un salto de sección antes y después; el resto del documento no cambia. Úsala cuando el usuario pida voltear, girar o poner horizontal una página, sección o tabla, o cuando una tabla ancha (muchas columnas o celdas con texto largo) no quepa bien en vertical. Localiza antes los bloques (search_document / read_blocks) e incluye el título y la descripción de la tabla si pertenecen a ella; para devolverlos a su orientación normal usa orientation "portrait" sobre el mismo rango. No modifica el contenido de los bloques.',
            parameters: {
                type: 'object',
                properties: {
                    orientation: { type: 'string', enum: ['landscape', 'portrait'], description: 'landscape = horizontal; portrait = vertical.' },
                    from: { type: 'number', description: 'Índice del primer bloque del tramo (inclusivo).' },
                    to: { type: 'number', description: 'Índice del último bloque del tramo (inclusivo). Por defecto igual a from.' },
                    fromId: { type: 'string', description: 'Id del primer bloque (alternativa a from).' },
                    toId: { type: 'string', description: 'Id del último bloque (alternativa a to).' },
                },
                required: ['orientation'],
            },
        }]
        : [];

    const attachmentTool: ToolDeclaration = {
        name: 'read_attachment',
        description: 'Lee un fragmento de un archivo DOCX o de texto adjunto, usando el id y los números de fragmento indicados en el contexto. Declara los fragmentos leídos.',
        parameters: { type: 'object', properties: { id: { type: 'string' }, fragment: { type: 'integer' } }, required: ['id', 'fragment'] },
    };
    const readToolResultTool: ToolDeclaration = {
        name: 'read_tool_result',
        description: 'Lee la siguiente parte de un resultado de herramienta que llegó paginado por tamaño (verás "[RESULTADO PAGINADO ...]" y "[CONTINÚA ...]" con el id y el offset). Úsala hasta ver "[FIN ...]" cuando necesites el contenido restante; no asumas lo que falta.',
        parameters: {
            type: 'object',
            properties: {
                id: { type: 'string', description: 'Id del resultado paginado (ej: "tr_1a2b3c4d").' },
                offset: { type: 'number', description: 'Carácter desde el que continuar, tal como lo indica el aviso [CONTINÚA].' },
            },
            required: ['id'],
        },
    };
    return [...baseTools, ...skillTools, grepSearchTool, searchDocumentTool, readBlocksTool, readToolResultTool, attachmentTool, ...srsTemplateTool, ...pageOrientationTool, ...versionTools];
}

export function normalizePlannerTextArg(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (['undefined', 'null', 'nan'].includes(trimmed.toLowerCase())) return null;
    return trimmed;
}

function sanitizePlannedCall(call: ToolCall): ToolCall | null {
    const args = (call.args && typeof call.args === 'object' && !Array.isArray(call.args))
        ? { ...(call.args as Record<string, unknown>) }
        : {};

    if (call.name === 'grep_search') {
        const regex = normalizePlannerTextArg(args.regex);
        if (!regex) return null;
        return { ...call, args: { ...args, regex } };
    }

    if (call.name === 'search_document') {
        const query = normalizePlannerTextArg(args.query);
        const type = normalizePlannerTextArg(args.type);
        if (!query && !type) return null;
        if (!query) delete args.query;
        if (!type) delete args.type;
        return {
            ...call,
            args: {
                ...args,
                ...(query ? { query } : {}),
                ...(type ? { type } : {}),
            },
        };
    }

    if (call.name === 'web_search') {
        const query = normalizePlannerTextArg(args.query);
        if (!query) return null;
        return { ...call, args: { ...args, query } };
    }

    if (call.name === 'check_link_connectivity') {
        const urls = Array.isArray(args.urls)
            ? (args.urls as unknown[])
                .map(item => typeof item === 'string' ? item.trim() : '')
                .filter(Boolean)
            : [];
        if (urls.length === 0) return null;
        return { ...call, args: { ...args, urls } };
    }

    if (call.name === 'edit_document' && !hasRunnableEditOps({ ...call, args })) {
        return null;
    }

    return { ...call, args };
}

function getDeclaredSchemaValidationError(call: ToolCall, declaration: ToolDeclaration | undefined): string | null {
    if (!declaration) return `Herramienta no disponible: ${call.name}`;
    const args = (call.args && typeof call.args === 'object' && !Array.isArray(call.args))
        ? call.args as Record<string, unknown>
        : {};
    const parameters = declaration.parameters ?? { type: 'object' as const };
    const properties = (parameters.properties && typeof parameters.properties === 'object')
        ? parameters.properties as Record<string, { type?: string; minItems?: number }>
        : {};
    const required = Array.isArray(parameters.required) ? parameters.required : [];

    for (const field of required) {
        const value = args[field];
        const property = properties[field];
        if (value === undefined || value === null) {
            return `${call.name}.${field} es requerido`;
        }
        if (property?.type === 'string' && !normalizePlannerTextArg(value)) {
            return `${call.name}.${field} debe ser texto no vacio`;
        }
        if (property?.type === 'array') {
            const minItems = Number.isFinite(property.minItems) ? Number(property.minItems) : 1;
            if (!Array.isArray(value) || value.length < minItems) {
                return `${call.name}.${field} debe contener al menos ${minItems} elemento${minItems === 1 ? '' : 's'}`;
            }
        }
    }

    for (const [field, property] of Object.entries(properties)) {
        const value = args[field];
        if (value === undefined || value === null || property?.type !== 'array') continue;
        const minItems = Number.isFinite(property.minItems) ? Number(property.minItems) : 0;
        if (minItems > 0 && (!Array.isArray(value) || value.length < minItems)) {
            return `${call.name}.${field} debe contener al menos ${minItems} elemento${minItems === 1 ? '' : 's'}`;
        }
    }

    return null;
}

export function filterToolCallsByDeclaredSchema(
    calls: ToolCall[] | null | undefined,
    declarations: ToolDeclaration[],
): ToolCall[] | null {
    if (!calls || calls.length === 0) return null;
    const declarationsByName = new Map(declarations.map(tool => [tool.name, tool]));
    const valid: ToolCall[] = [];
    for (const call of calls) {
        const error = getDeclaredSchemaValidationError(call, declarationsByName.get(call.name));
        if (error) {
            info(`[planner] descartando llamada inválida por schema: ${error}`);
            continue;
        }
        valid.push(call);
    }
    return valid.length > 0 ? valid : null;
}

export function normalizePlannedCalls(plannedCalls: ToolCall[] | null | undefined): ToolCall[] | null {
    if (!plannedCalls || plannedCalls.length === 0) return null;
    const sanitized = plannedCalls
        .map(sanitizePlannedCall)
        .filter((call): call is ToolCall => Boolean(call));
    if (sanitized.length === 0) return null;

    return sanitized.map(call => {
        if (call.name !== 'read_blocks') return call;

        const args = call.args ?? {};
        const fromRaw = typeof args.from === 'number' ? args.from : Number(args.from);
        const toRaw = typeof args.to === 'number' ? args.to : Number(args.to);
        if (Number.isFinite(fromRaw)) {
            const from = Math.max(0, Math.trunc(fromRaw));
            const to = Number.isFinite(toRaw) ? Math.max(from, Math.trunc(toRaw)) : from + 29;
            return { ...call, args: { ...args, from, to } };
        }

        if (Array.isArray(args.block_indices) && args.block_indices.length > 0) {
            const numeric = (args.block_indices as unknown[])
                .map(v => Number(v))
                .filter(v => Number.isFinite(v))
                .map(v => Math.max(0, Math.trunc(v)));
            if (numeric.length > 0) {
                const from = Math.min(...numeric);
                const to = Math.max(...numeric);
                return { ...call, args: { ...args, from, to } };
            }
        }

        return { ...call, args: { ...args, from: 0, to: 29 } };
    });
}
