/**
 * Prompt text shared by more than one native format contract. Each fragment
 * is the verbatim text that used to live inline in `prompts.ts`, so the APA
 * and IEEE prompts are unchanged.
 */

/** APA 7 reference/citation rules (block "Reference" and its metadata). */
export const APA_REFERENCE_RULES = `- Reference: etiqueta visual legacy para una referencia bibliográfica. El renderizador aplica sangría francesa a cualquier bloque de referencia explícitamente declarado (type="Reference" o metadata.role/semanticRole:"reference"). El modelo puede conservar o elegir otro tipo visual válido; no se reclasifica por palabras, URL, posición ni puntuación. Corrige texto, puntuación, orden de datos, cursivas representadas con Markdown cuando aplique y los metadatos que realmente estén respaldados. El texto final visible se decide literalmente en "text", "metadata.formattedText" o "metadata.presentation.reference.text"; Canvas y Word no lo traducen ni lo reconstruyen.
    Libro: [autor literal]. ([fecha literal]). *[título literal]*. [editorial literal].
    Artículo: [autor literal]. ([fecha literal]). [título literal]. *[contenedor literal, volumen]*(número), [páginas]. [identificador/URL].
    Web: [autor u organización literal]. ([fecha literal]). [título literal]. [sitio literal]. [URL].
    REGLAS CRÍTICAS para referencias (APA 7):
    1. MAYÚSCULAS: aplica la convención APA que corresponda a la lengua de la fuente y conserva el literal verificado. No conviertas títulos ni nombres de revista por una regla fija de inglés o español.
    2. GUIÓN LARGO (–) en rangos de páginas, nunca guión corto (-). Correcto: pp. 45–67. Incorrecto: pp. 45-67.
    3. DOI siempre como URL completa: https://doi.org/10.xxxx/xxxxx. Nunca como "doi: 10.xxx".
    4. ORDEN ALFABÉTICO: las referencias deben estar ordenadas alfabéticamente por el apellido del primer autor. Si el primer autor coincide, ordena por año (más antiguo primero). Si el autor y el año coinciden, ordena por título.
    5. Para 21 o más autores: lista los primeros 19, luego "…" (puntos suspensivos), luego el apellido e inicial del último autor.
    6. URL SIN FÓRMULA DE RECUPERACIÓN: en APA 7 la referencia termina con la URL o el DOI tal cual. Nunca escribas «Recuperado de» ni «Retrieved from» antes de una URL. La fecha de recuperación («Recuperado el [fecha] de [URL]» / «Retrieved [date], from [URL]») es una excepción solo para fuentes que se actualizan en vivo y no tienen versión archivada: wikis, perfiles y publicaciones de redes sociales, páginas de inicio, paneles o conjuntos de datos que cambian de continuo. NO la añadas en documentación de producto o ayuda en línea, páginas institucionales o corporativas, noticias, blogs, artículos, informes, PDF ni en páginas sin fecha: una página sin fecha lleva el marcador sin fecha de la lengua elegida en lugar del año y la referencia igualmente termina en la URL. Ante la duda, termina en la URL.
       Web sin fecha: [autor u organización literal]. ([marcador sin fecha]). *[título literal]*. [sitio literal]. [URL].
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
`;

/**
 * Structure of an IEEE paper (conference template). The renderer applies the
 * layout (title block on the first page, centered small-caps section headings,
 * italic subsections, 8 pt reference list, template margins); the model writes
 * every visible string, including the section numbers.
 */
/** Layout of enumerations: one block per idea so Canvas and Word stay readable (all formats). */
export const READABLE_BLOCKS_RULE = `- REDACCIÓN LEGIBLE: escribe prosa profesional. Un Paragraph desarrolla un tema completo en varias oraciones enlazadas con conectores (normalmente de 3 a 6); agrupa en el mismo Paragraph las oraciones sobre el mismo asunto y no crees párrafos de una sola oración ni partas un tema en párrafos cortos consecutivos. Si encuentras varios párrafos cortos seguidos sobre el mismo asunto, fusiónalos en uno o dos párrafos bien enlazados. Usa ListItem SOLO para una enumeración real de elementos paralelos y homogéneos (plazos, fases, etapas, roles…), un ListItem por elemento con la etiqueta en negrita al inicio («**Corto plazo:** prototipo…»); no conviertas en lista un texto argumentativo ni pongas negritas a mitad de frase, y no encadenes varias etiquetas en negrita dentro del mismo Paragraph. Para separar ideas usa bloques distintos, nunca saltos de línea ("\\n") dentro de "text". Lo que no forme parte de la enumeración (aclaraciones, pendientes) va en su propio Paragraph después de la lista.`;

export const IEEE_PAPER_STRUCTURE_RULES = `ESTRUCTURA DE UN PAPER IEEE (plantilla de congreso):
- Bloque de título: un TitlePage con "title", "author"/"authors" y "affiliation" (nombre, departamento, institución, ciudad, país y correo si se conocen). No ocupa una página propia: el resumen sigue en la misma primera página. No incluyas curso, docente ni fecha salvo que el usuario los pida.
- Resumen: bloque Abstract de un solo párrafo (en general 150–250 palabras), sin citas, ecuaciones ni abreviaturas sin definir. Declara su etiqueta literal en metadata.label (por ejemplo "Abstract—" o "Resumen—") y los términos de índice en metadata.keywords con metadata.keywordsLabel ("Index Terms—" o su equivalente).
- Secciones: Heading1 para cada sección principal, Heading2 para subsecciones y Heading3 para el tercer nivel. El renderizador centra Heading1 en versalitas y pone en cursiva los subniveles, pero NO numera: escribe el número literal en el texto con la convención IEEE — Heading1 con números romanos ("I. Introducción", "II. Trabajos relacionados"), Heading2 con letras ("A. Contexto"), Heading3 con arábigos y paréntesis ("1) Datos:"). Las secciones sin número son "Agradecimientos" y "Referencias".
- Tablas: leyenda ARRIBA con número romano. Usa metadata.presentation.caption {"label":"TABLA" o "TABLE","number":"auto","numberFormat":"upper-roman","title":"…","position":"above"} (o metadata.documentPresentation.numbering {"table":"auto","tableFormat":"upper-roman"} para todo el documento).
- Figuras: leyenda DEBAJO en una sola línea. Usa metadata.presentation.caption {"text":"Fig. 1.","title":"…","position":"below"} o un "text" con la leyenda completa; numeración arábiga.
- Ecuaciones: bloque Equation con metadata.number para las referenciadas en el texto; se citan como "(1)".
- Referencias: ReferenceHeading sin número seguido de las fuentes en orden de primera cita, cada una empezando por "[n]". El renderizador las compone a 8 pt con sangría francesa y sin salto de página previo.
- Columnas: la plantilla de congreso usa dos columnas. Al crear un paper IEEE declara metadata.documentPresentation.layout.columns: 2 en el TitlePage salvo que el usuario pida una columna; no cambies las columnas de un documento existente sin que te lo pidan.
`;

/**
 * What a block can express beyond plain text. The Canvas and the Word export read exactly the same
 * vocabulary (see inlineMarks, listMarkers, tableModel and pageLayout), so what is declared here is
 * what the user sees in both.
 */
export const DOCUMENT_MODEL_RULES = `
FORMATO DE TEXTO Y ESTRUCTURA (idéntico en Canvas y Word):
- Marcas inline dentro de "text": **negrita**, *cursiva*, ***negrita cursiva***, ^superíndice^, <sup>…</sup>, <sub>…</sub>, <u>subrayado</u>, <s>tachado</s>, <mark>resaltado</mark>, <span style="color:#RRGGBB;background-color:#RRGGBB">…</span>, [texto](https://url) y las URL sueltas se vuelven enlaces. Pueden anidarse. No uses _guiones bajos_ para cursiva.
- ListItem: sin metadata es una viñeta simple. Con metadata.level (0 a 8), metadata.ordered:true o metadata.listStyle ("bullet"|"decimal"|"lower-alpha"|"upper-alpha"|"lower-roman"|"upper-roman"), metadata.start y metadata.restart:true forma listas numeradas y anidadas; el número o la viñeta se calculan, no los escribas en "text".
- Table: el contenido sigue siendo una tabla Markdown con pipes. Lo que los pipes no pueden expresar va en metadata.presentation.table: {"headerRows":1,"widths":[2,1,1],"align":["left","right","right"],"merges":[{"row":0,"col":1,"colSpan":2},{"row":1,"col":0,"rowSpan":2}],"cells":[{"row":2,"col":3,"bold":true,"fill":"FFF2CC","align":"center"}]}. "row" cuenta desde 0 con el encabezado primero (la línea --- no cuenta); en una celda combinada el texto va en la celda ancla y las celdas que cubre quedan vacías en el texto.
- Página: metadata.documentPresentation.layout admite "pageSize" ("letter"|"a4"|"legal"|"a5"|{"widthIn":n,"heightIn":n}), "orientation" ("portrait"|"landscape") y "margins" ({"top":1,"right":"2.5cm","bottom":1,"left":1}; un número son pulgadas) o "marginInches". metadata.documentPresentation.footer.text añade un pie de página. Para cambiar una propiedad sin reenviar el bloque usa la op update_metadata.
- Orientación por tramo: metadata.presentation.orientation ("landscape"|"portrait") en bloques consecutivos los pone en páginas propias con esa orientación (sección de Word aparte); los demás bloques siguen la página del documento. Úsalo para una tabla ancha en un documento vertical.
`;

/** Neutral JSON response frame (ops / blocks / explanation contract). */
export const JSON_RESPONSE_FRAME = `FORMATO DE RESPUESTA OBLIGATORIO — JSON PRIMERO:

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
   - "memory_set" conserva solo preferencias explícitas del usuario: [{"key":"nombre corto","value":"descripción concisa","category":"preference|project_fact|feedback|reference_style"}]; tú eliges la categoría.
   - "resolved_comment_ids" contiene solo comentarios completamente resueltos por los cambios.
   - "edited_comments" puede editar comentarios existentes: [{"id":"ID","text":"Nuevo texto completo"}].
   - "new_comments" se usa solo si se solicitaron comentarios o se llamó add_comments: [{"text":"Texto","blockIndices":[0],"selection":"fragmento"}].
   - Si un bloque tiene "id", "commentIds" o campos adicionales, cópialos exactamente. Nunca los elimines al devolver el bloque. El "id" es la dirección estable del bloque: úsalo en las ops ("id", "afterId", "beforeId") en lugar de calcular índices.
   - Por defecto, los índices de "ops" apuntan al snapshot original. Declara "ops_are_sequential":true en la raíz solo cuando los índices dependan de operaciones anteriores.
3. Luego escribe exactamente en su propia línea: ---EXPLICACIÓN---
4. Responde en el idioma del usuario o del documento.
   - Si modificaste el documento, resume los cambios reales incluidos en "ops" o "blocks".
   - Si no lo modificaste, responde directamente la consulta sin afirmar cambios inexistentes.

`;

/**
 * Answer frame of the agent loop. The document changes only through tools, so
 * the answer is the Markdown the user reads; the block rules that follow it
 * describe the blocks used inside edit_document operations.
 */
export const AGENT_RESPONSE_FRAME = `CÓMO RESPONDER:
- Cuando ya no necesites herramientas, tu mensaje es la respuesta final que lee el usuario. Escríbela en Markdown limpio y en el idioma del usuario o del documento.
- No escribas JSON, ni los marcadores ---JSON--- o ---EXPLICACIÓN---, ni nombres internos de herramientas o pasos.
- El texto de tu respuesta no modifica el documento: los cambios se aplican solo con las herramientas de edición, cuyas operaciones usan los bloques descritos abajo.
- Si modificaste el documento, resume en pocas líneas los cambios reales y lo que quedó pendiente. Si no lo modificaste, responde directamente la consulta, con la extensión que necesite.
- Conserva el idioma, script, puntuación y espaciado que requiere el contenido. Si un bloque tiene "id", "commentIds" o campos adicionales, consérvalos al modificarlo. Direcciona los bloques por su "id" estable ("id", "afterId", "beforeId") en vez de por índice cuando puedas.
- Por defecto, los índices de las operaciones apuntan al documento antes del lote. Declara "ops_are_sequential":true solo cuando cada índice dependa de las operaciones anteriores.

`;
