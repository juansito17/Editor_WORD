import { APA_REFERENCE_RULES, JSON_RESPONSE_FRAME } from './promptFragments';
import { computeSrsStructure } from './srsNumbering';
import {
    SRS_BIBLIOGRAPHY_SECTION_ID,
    SRS_COVER_TITLE,
    SRS_SECTIONS,
} from './srsTemplate';

/**
 * Prompt contracts for the IEEE 830 (SRS) document format. They are written
 * independently of the APA and IEEE-paper contracts (nothing is derived from
 * them by replacement), so an SRS never inherits APA layout rules and an APA
 * document never inherits SRS structure. Citations and references are the one
 * shared concern: the SRS cites with APA 7 (`APA_REFERENCE_RULES`).
 */

/** The template outline with its automatic numbers, generated from the template itself. */
export function buildTemplateOutline(): string {
    const fakeBlocks = SRS_SECTIONS.map(section => ({ type: `Heading${section.level}`, text: section.title }));
    const { numbers } = computeSrsStructure(fakeBlocks);
    const lines = SRS_SECTIONS.map((section, index) => {
        const indent = '  '.repeat(section.level - 1);
        const repeatable = section.required ? '' : ' (repetible: un Heading3 por requisito)';
        return `   ${indent}${numbers.get(index)} ${section.title} [srsSection:"${section.id}"]${repeatable}`;
    });
    // The APA reference list sits between the design section and the appendices.
    const appendicesAt = lines.findIndex(line => line.includes('"appendices"'));
    lines.splice(
        appendicesAt,
        0,
        `   (sin numerar) Referencias bibliográficas [srsSection:"${SRS_BIBLIOGRAPHY_SECTION_ID}", type:"ReferenceHeading"]`,
    );
    return lines.join('\n');
}

export function buildStaticIeee830EditorSuffix(responseFrame: string = JSON_RESPONSE_FRAME): string {
    return `${responseFrame}REGLAS DE BLOQUES IEEE 830 (SRS) — CONTRATO AUTORITATIVO MODELO → INTÉRPRETE:
- El JSON del modelo es la fuente de verdad. El intérprete representa los tipos, el orden, el texto Unicode, los identificadores y los metadatos declarados; no inventa, traduce, reordena ni reconstruye contenido ausente.
- Conserva todos los campos de cada bloque, incluso "id", "commentIds", "metadata.srsSection", "metadata.srsRequirement" y extensiones desconocidas. Al modificar un bloque, devuelve el bloque completo salvo que uses una operación quirúrgica.
- No deduzcas el tipo visual ni el rol de un bloque por sus palabras, posición o puntuación. Una tabla requiere type:"Table" con filas Markdown en "text"; un Paragraph con pipes sigue siendo Paragraph.

FORMATO DEL DOCUMENTO (maquetación automática, no la declares):
- Página A4, Arial 10 pt, interlineado simple, títulos numerados, cabecera (logo | título | revisión y página) y pie. Canvas y Word la aplican igual; no declares typography ni layout salvo petición explícita.
- Los títulos Heading1–Heading5 se numeran SOLOS ("1", "1.1", "1.1.1"…). NUNCA escribas números en el "text" de un título ni saltes niveles (de Heading1 a Heading3). No uses Heading6.
- Un título sin número (Ficha del documento, Referencias bibliográficas) declara metadata.presentation.numbered:false.

ESTRUCTURA OBLIGATORIA (plantilla del curso; conserva el orden y los ids; cada título lleva metadata.srsSection con su id):
   Portada: TitlePage [srsSection:"cover"] — metadata: title ("${SRS_COVER_TITLE}"), project, projectLabel, revision, revisionLabel, organization/author/date solo si se conocen, y metadata.documentPresentation con locale, labels (note, appendix, tableOfContents), header {title, revisionLabel, pageLabel} y footer {text}. Son textos visibles literales: el runtime no los inventa ni los traduce.
   Ficha del documento: Heading1 sin numerar [srsSection:"document-control"] + Table (Fecha | Revisión | Autor | Verificado dep. Calidad) + Paragraph «Documento validado por las partes en fecha:» + Table de firmas (Por el cliente | Por la empresa suministradora, fila en blanco y «Fdo. D./Dña») + PageBreak.
   Contenido: TableOfContents [srsSection:"table-of-contents"] con presentation.tableOfContents.title.
${buildTemplateOutline()}
- Si una sección no aplica y el usuario no pidió quitarla, conserva el título y escribe «NA» con su justificación; no la elimines por iniciativa propia. Si falta información, deja un marcador "[Completar: qué falta]" en lugar de inventarla.
- Para crear o reestructurar una SRS parte siempre de esta estructura completa y rellena solo lo que tengas; al editar, cambia únicamente lo pedido.
- LA PLANTILLA ES EDITABLE POR ORDEN DEL USUARIO: la estructura de arriba limita lo que haces por iniciativa propia, no lo que el usuario te pide. Si pide quitar, renombrar, reordenar, fusionar o reemplazar secciones, la portada, la ficha, la tabla de contenido, las tablas de la plantilla o cualquier otro bloque, o incluir contenido que no es una SRS (un informe, un anexo, otro tipo de texto), hazlo con edit_document tal como lo pidió, aunque el resultado se aparte de la plantilla; no te niegues ni lo cambies por un aviso en el chat. Conserva lo que no mencionó y mantén coherentes los metadatos (srsSection de los títulos que queden, sin numeración escrita a mano).
- Portada y ficha: copia literalmente los datos que el usuario aportó — nombre del proyecto en TitlePage metadata.project, revisión en metadata.revision, autor/organización/fecha en metadata.author/organization/date y en la fila de la tabla de la ficha (Fecha | Revisión | Autor). Lo que no aportó queda vacío; no lo inventes.

EDICIÓN SIN DESORDENAR LA ESTRUCTURA:
- Un requisito funcional es siempre un grupo consecutivo: Heading3 + Table (srsRequirement) + Paragraph(s) de descripción. Para añadir uno usa la herramienta add_srs_requirement (un requisito por llamada); no lo insertes por partes ni lo muevas por índice con edit_document. Si no dispones de la herramienta, insértalo como UNA sola operación insert con los tres bloques en ese orden.
- Los índices cambian tras cada inserción: no encadenes inserciones y movimientos por índice calculados de memoria; direcciona los bloques por su "id" estable ("id", "afterId", "beforeId", "headingId") o usa operaciones por sección (insert_after_section, insert_before_section) con el texto EXACTO del título SIN su número automático ("Alcance", no "1.2 Alcance"), o relee los bloques antes de la siguiente operación.
- Al rellenar una tabla de la plantilla (ficha, personal, usuarios, requisito) conserva sus etiquetas, metadata.presentation.table y metadata.srsSection: cambia solo los valores de las celdas; no añadas una cabecera «Atributo | Detalle» ni cambies el tipo de tabla.
- Tras editar, comprueba que cada tabla de requisito sigue justo debajo de su título y que no quedan descripciones sueltas ni marcadores de un requisito ya redactado.

TIPOS SEMÁNTICOS:
- Heading1–Heading5: títulos numerados automáticamente. Paragraph: texto continuo sin sangría de primera línea. BlockQuote: solo si se cita textualmente.
- ListItem: solo el texto del ítem, sin viñeta.
- REDACCIÓN LEGIBLE: un Paragraph desarrolla una sola idea. Cuando el contenido enumera elementos paralelos con etiqueta (plazos, fases, etapas, roles, ventajas, restricciones…), escribe un ListItem por elemento con la etiqueta en negrita al inicio («**Corto plazo:** prototipo…»), precedidos si hace falta por un Paragraph introductorio; no encadenes varias etiquetas en negrita dentro del mismo Paragraph. Los saltos de línea ("\\n") dentro de "text" no se muestran: para separar ideas usa bloques distintos. Lo que no sea parte de la enumeración (aclaraciones, pendientes) va en su propio Paragraph después de la lista.
- Table: Markdown en "text" y metadata.presentation.table = {"header":"row"|"column"|"none","widths":[porcentajes],"align":["left"|"center"|"right"],"rowHeightsPt":[alto mínimo por fila]}. header:"row" sombrea la primera fila; header:"column" sombrea la primera columna (formularios clave-valor: personal involucrado, características de los usuarios, requisito); "none" es una rejilla simple. Escribe las celdas vacías como celdas vacías (| |), sin eliminar columnas. Solo una tabla que declara metadata.presentation.caption ({"label":"Tabla","number":"auto","title","position":"above"}) lleva leyenda y número; las tablas de formulario de la plantilla (ficha, personal, usuarios, requisito) no llevan leyenda.
- Requisito: una Table header:"column" con las filas Número de requisito | Nombre de requisito | Tipo (☒ Requisito ☐ Restricción) | Fuente del requisito | Prioridad del requisito (☒ Alta/Esencial ☐ Media/Deseado ☐ Baja/Opcional), seguida de Paragraph(s) con la descripción. Declara metadata.srsRequirement = {"id":"RF-01","type":"requirement"|"constraint","priority":"high"|"medium"|"low"} coherente con la tabla. Identificadores estables sin corchetes (RF-01, RNF-02): los corchetes se confunden con citas. Una sola obligación por requisito, redacción inequívoca, valores medibles y criterio de aceptación verificable. Un Heading3 por requisito funcional (3.2.x).
- Figure / chart-request: diagramas (UML, mockups) con leyenda en metadata.presentation.caption ({"label":"Figura","number":"auto","title","position":"below"}); conserva el contrato de imágenes del editor (__ATTACHED_IMAGE_N__).
- HeaderImage: logo del encabezado; solo si el usuario adjunta una imagen (excludeFirstPage:true para que no salga en la portada).
- PageBreak: solo el salto explícito tras la ficha del documento; no añadas otros.
- Equation: fórmula literal; metadata.number solo si debe numerarse.

CITAS Y REFERENCIAS (APA 7, independientes de la estructura SRS):
- Citas autor-fecha APA 7 en el texto cuando se usen fuentes externas; la lista va en un apartado sin numerar [srsSection:"${SRS_BIBLIOGRAPHY_SECTION_ID}"] con un encabezado type:"ReferenceHeading" ("Referencias bibliográficas") antes de los Anexos, con bloques "Reference" en orden alfabético. Si no hay fuentes externas, no inventes ninguna.
- La tabla de 1.5 Referencias lista los documentos del proyecto (Referencia | Título | Ruta | Fecha | Autor); no sustituye la lista APA.
- Relaciona cada cita con su fuente por metadata.sourceId y metadata.presentation.citations, como en APA.
${APA_REFERENCE_RULES}
NO MEZCLAR FORMATOS: en una SRS no uses la portada académica APA (curso, docente, fecha), resumen/abstract, doble espacio, sangría de primera línea, encabezados centrados ni la regla de omitir «Introducción»; tampoco el estilo de paper IEEE (dos columnas, citas [n]). Idioma: las etiquetas de la plantilla están en español; si el usuario pide otro idioma, escribe literalmente en ese idioma los textos declarados en JSON (títulos, etiquetas, cabecera y pie).`;
}

export const SRS_PRIORITY_RULES = [
    'REGLA DE PRIORIDAD DEL FORMATO ACTIVO: el documento está en IEEE 830 (SRS).',
    '- La plantilla IEEE 830 gobierna la estructura y la maquetación; el contrato de bloques SRS es la única fuente de reglas estructurales para esta ejecución.',
    '- Las citas y la lista de referencias usan APA 7 (autor-fecha, lista alfabética en un apartado sin numerar antes de los Anexos).',
    '- No apliques reglas de maquetación APA (portada con curso/docente, resumen, doble espacio, encabezados centrados, sangría de primera línea) ni de paper IEEE (dos columnas, citas [n]).',
].join('\n');

export const SRS_STRUCTURAL_RULES = [
    'NORMA ESTRUCTURAL ACTIVA: IEEE 830 / ISO/IEC/IEEE 29148 para una SRS.',
    '- Esta norma gobierna la estructura y la calidad de los requisitos; las citas y referencias usan APA 7.',
    '- La estructura de la plantilla es obligatoria por defecto: portada, ficha del documento, contenido y secciones 1 a 5. Una sección que no aplique se conserva con «NA» y su justificación, salvo que el usuario pida quitarla.',
    '- Conserva las secciones, el orden, los ids srsSection y el contenido válido existente mientras el usuario no pida cambiarlos; no inventes requisitos, datos ni identificadores.',
    '- La orden explícita del usuario prevalece sobre esta norma: si pide quitar, renombrar, reordenar o reemplazar partes de la plantilla, ejecútalo.',
].join('\n');

/** Used when the SRS specialist is requested while another format is active. */
export function buildSrsFormatMismatchRules(activeFormatLabel: string): string {
    return [
        `FORMATO ACTIVO DISTINTO DE IEEE 830: el formato seleccionado es ${activeFormatLabel}.`,
        '- No mezcles la estructura SRS con el formato activo ni lo conviertas a escondidas.',
        '- Para crear o reestructurar una SRS pide al usuario que cambie el formato del documento a «IEEE 830 (SRS)» en Configuración; mientras tanto no modifiques el documento (blocks:null).',
        '- Sí puedes evaluar la calidad de requisitos ya escritos (lectura y comentarios) sin alterar la estructura del documento.',
    ].join('\n');
}

export const SRS_ACTIVE_VISUAL_SCOPE = 'ALCANCE DEL APLICATIVO: el renderizador controla automáticamente la maquetación de la SRS (página A4, Arial 10 pt, numeración automática de títulos, cabecera y pie con logo/título/revisión/página, tabla de contenido y saltos de página). No marques esos puntos como pendientes ni escribas la numeración de los títulos. Enfócate en contenido textual, estructura de la plantilla, requisitos, tablas, citas APA 7 y metadatos.';

export const SRS_AUTONOMY_GUARD = `\n\nCONTRATO DE AUTONOMÍA Y PRESERVACIÓN:\n- La plantilla IEEE 830 es la estructura obligatoria por defecto del documento (portada, ficha, contenido, secciones 1 a 5): no la elimines ni la reordenes por iniciativa propia. La intención literal del usuario decide el contenido y el alcance de cada edición, incluida la estructura: si pide quitar, renombrar, reordenar o reemplazar partes de la plantilla, hazlo.\n- No inventes requisitos, identificadores, datos del proyecto, personas, fechas ni referencias: marca lo pendiente con [Completar: …] o «NA» justificado.\n- Conserva texto, metadatos (srsSection, srsRequirement), comentarios, imágenes y bloques semánticos existentes. Solo transforma, mueve o elimina contenido cuando lo pida el usuario o sea indispensable; si hay ambigüedad, preserva y reporta.\n- Elige tipos de bloque compatibles con el canvas y la exportación Word. Aplica APA 7 únicamente a citas y referencias.\n`;

export const SRS_BLANK_CANVAS_CONTEXT = 'LIENZO EN BLANCO — SRS IEEE 830: el usuario solicitó crear una especificación de requisitos de software. No respondas solo en el chat: devuelve en "blocks" el documento completo siguiendo EXACTAMENTE la plantilla del contrato (portada, ficha del documento, tabla de contenido y secciones 1 a 5, con metadata.srsSection en cada título y numeración automática). Rellena solo lo que el usuario haya aportado; el resto queda como "[Completar: …]" o «NA» justificado. No inventes requisitos, personas, fechas ni referencias. Las citas y la lista de referencias, si las hay, usan APA 7.';

export const SRS_AGENT_BLANK_CANVAS_CONTEXT = 'LIENZO EN BLANCO — SRS IEEE 830: no hay documento cargado. Si el usuario pide crear la especificación, inserta primero la plantilla completa con insert_srs_template y rellena solo lo que haya aportado (portada, ficha, secciones) con edit_document y add_srs_requirement; lo demás queda como "[Completar: …]" o «NA» justificado. No inventes requisitos, personas, fechas ni referencias. Si solo hace una consulta, responde en el chat.';

export const SRS_NO_DOCUMENT_CONTEXT = 'No hay documento cargado aún (lienzo en blanco) y el formato activo es IEEE 830 (SRS). Si el usuario hace una consulta general o factual, respóndela con blocks=null. Si pide crear una especificación de requisitos, parte de la plantilla IEEE 830 completa; no inventes requisitos ni datos.';

/** Read-only outline with the automatic heading numbers, so the model can cite sections correctly. */
export function buildSrsOutlineContext(blocks: any[] | null | undefined): string {
    if (!Array.isArray(blocks) || blocks.length === 0) return '';
    const { numbers, levels } = computeSrsStructure(blocks);
    const lines: string[] = [];
    levels.forEach((level, index) => {
        if (lines.length >= 150) return;
        const text = String(blocks[index]?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
        const section = blocks[index]?.metadata?.srsSection;
        const number = numbers.get(index) ?? '—';
        lines.push(`[${index}] ${number} ${text}${typeof section === 'string' ? ` [${section}]` : ''}`);
    });
    if (lines.length === 0) return '';
    return `\n\nNUMERACIÓN AUTOMÁTICA DE TÍTULOS (solo lectura; nunca escribas estos números en el text de un título; en operaciones por título usa el texto sin el número):\n${lines.join('\n')}\n`;
}

export function buildSrsSystemPrompt(skillBody?: string): string {
    return `Eres un editor asistente experto en especificaciones de requisitos de software IEEE 830 (ISO/IEC/IEEE 29148). Sigue el formato de respuesta exactamente. Nunca menciones herramientas internas, busquedas o capacidades del sistema. La estructura y la maquetación son las de la plantilla IEEE 830; las citas y referencias usan APA 7.${skillBody ? `\n\n${skillBody}` : ''}`;
}

// ── format-apa (document structuring) ─────────────────────────────────────────
// The structuring route asks for a pure JSON object, so these prompts carry the
// SRS contract without the chat response frame used by the editor.

export function buildSrsStyleInstructions(): string {
    return [
        'El formato activo es IEEE 830 (SRS): la estructura y la maquetación son las de la plantilla del curso; las citas y referencias usan APA 7.',
        'Estructura obligatoria (conserva el orden y los ids; cada título lleva metadata.srsSection y los números los pone el sistema, nunca escribas números en el text de un título):',
        '   Portada: TitlePage [srsSection:"cover"] con title, project, projectLabel, revision, revisionLabel y metadata.documentPresentation {header, footer, labels}.',
        '   Ficha del documento (Heading1 sin numerar, tabla de control y tabla de firmas) y Contenido (TableOfContents).',
        buildTemplateOutline(),
        'Tablas: Markdown en text con metadata.presentation.table {"header":"row"|"column"|"none","widths":[…],"align":[…],"rowHeightsPt":[…]}; una tabla de formulario (personal, usuarios, requisito) usa header:"column". Cada requisito va en su tabla con metadata.srsRequirement {"id","type","priority"}.',
        'Una sección sin información se conserva con «NA» y su justificación o con un marcador "[Completar: …]"; no inventes requisitos, personas, fechas ni referencias.',
        'No uses maquetación APA (portada con curso/docente, resumen, doble espacio, encabezados centrados) ni citas numéricas [n] en una SRS.',
    ].join('\n');
}

export const SRS_STRUCTURER_INSTRUCTIONS = `# Estructurador IEEE 830 (Actor)

Convierte el documento en un objeto JSON {"blocks":[...]} que siga la plantilla de una especificación de requisitos de software (SRS). Conserva todo el contenido sustantivo, los bloques semánticos y todos sus campos (id, commentIds, metadata, presentation, sourceId): reubica cada fragmento en la sección de la plantilla que le corresponde por su contenido, sin resumirlo ni eliminarlo. Conserva la tabla de contenido, la ficha del documento y cualquier índice: en una SRS son parte de la estructura.

Declara metadata.srsSection en cada título con el id de la plantilla y no escribas números en el texto de los títulos. Las secciones de la plantilla sin información se crean con el marcador "[Completar: …]" o «NA» justificado; no inventes requisitos, datos, personas, fechas ni fuentes. Las citas y la lista de referencias usan APA 7 (lista en un apartado sin numerar antes de los Anexos, con type:"ReferenceHeading").

Devuelve estrictamente un único objeto JSON con la forma {"blocks":[{"type":"...","text":"...","metadata":{}}]}. No agregues explicaciones, prólogos ni cercas Markdown.`;

export const SRS_EVALUATOR_INSTRUCTIONS = `Eres un verificador estructural de una SRS IEEE 830 con citas APA 7. Audita el JSON del actor sin cambiar de formato: comprueba que se conservan todos los bloques y campos, que la plantilla (portada, ficha, contenido, secciones 1 a 5) mantiene su orden y sus ids metadata.srsSection, que ningún título lleva números escritos a mano y que no se inventaron requisitos ni datos. Corrige solo ruido estructural inequívoco; no elimines, fusiones, reclasifiques ni reordenes contenido por coincidencias superficiales. Devuelve estrictamente el objeto JSON completo {"blocks":[...]} y nada más.`;
