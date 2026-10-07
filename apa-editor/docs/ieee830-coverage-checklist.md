# Cobertura IEEE 830 (SRS)

Este documento mapea la cobertura real del editor frente a la plantilla de Especificación de Requisitos de Software (SRS) basada en IEEE 830 que se usa en el curso (`docs/references/ieee830/Formato_ieee830.docx`). Es la contraparte de [`apa7-coverage-checklist.md`](apa7-coverage-checklist.md): sirve como matriz técnica de implementación y pruebas, no como certificación de una SRS concreta.

IEEE 830-1998 es un estándar sustituido. El producto conserva el formato porque la plantilla del curso lo exige y advierte que la referencia vigente es ISO/IEC/IEEE 29148:2018.

## Estados

- [x] Cubierto en código y con pruebas automatizadas
- [~] Cubierto parcialmente o dependiente de interpretación por IA
- [ ] No cubierto de forma explícita

## Alcance de la implementación

IEEE 830 es un **formato de documento** de primera clase, igual que APA 7 y IEEE (paper). Se elige en Configuración → «Formato del documento» y gobierna la estructura, la maquetación y el contrato de las IA.

Se separan dos ejes:

| Eje | Valores | Qué gobierna |
| --- | --- | --- |
| `DocumentFormat` | `apa7`, `ieee`, `ieee830` | Estructura, página, tipografía, portada, cabecera/pie, numeración de títulos y contrato de prompts |
| `CitationStyle` | `apa7`, `ieee` | Citas en el texto y lista de referencias |

El formato `ieee830` declara `citationStyle: 'apa7'`: la SRS usa la maquetación de la plantilla con citas autor-fecha y lista de referencias APA 7 (en un apartado sin numerar antes de ANEXOS). La tabla del apartado 1.5 se conserva como listado de documentos del proyecto. Las sesiones antiguas sin `documentFormat` derivan el formato de su `citationStyle`.

Principio del repositorio que se respeta: el JSON del modelo es la fuente de verdad. El runtime no infiere ni inventa texto visible (etiquetas, cabecera y pie salen de `metadata.documentPresentation`), y los validadores son avisos, no bloqueos.

## Contrato de bloques

| Elemento de la plantilla | Bloque | Metadatos |
| --- | --- | --- |
| Portada (sin cabecera ni pie) | `TitlePage` | `title`, `project`, `projectLabel`, `revision`, `revisionLabel`; `srsSection: "cover"` |
| Cabecera (título, «Rev.», «Pág.») y pie | Cualquier bloque (normalmente la portada) | `documentPresentation.header {title, revisionLabel, pageLabel}`, `documentPresentation.footer {text}` |
| Logo de cabecera | `HeaderImage` | Excluido de la primera página |
| Ficha del documento y firmas | `Heading1` sin numerar + `Table` + `Paragraph` + `Table` | `presentation.numbered: false` |
| Contenido | `TableOfContents` | Niveles 1–3 |
| Secciones 1 a 5 | `Heading1`–`Heading5` | `srsSection` (id estable); la numeración la pone el sistema |
| Requisito | `Table` clave-valor | `srsRequirement {id, type, priority}`, `presentation.table.header: "column"` |
| Tablas | `Table` | `presentation.table {header: "row" \| "column" \| "none", widths, align, rowHeightsPt}` |
| Referencias (APA 7) | `ReferenceHeading` + `Reference` | Sin numerar, antes de ANEXOS |

## Estructura y numeración

| Área | Estado | Implementación | Pruebas / evidencia | Notas |
| --- | --- | --- | --- | --- |
| Registro de formatos y perfiles | [x] | `src/lib/documentFormat.ts` | `__tests__/documentFormat.test.ts` | APA conserva su geometría Carta; IEEE usa Carta con los márgenes de la plantilla de congreso y un modelo de línea de 10 pt; SRS usa A4 |
| Esqueleto determinista de la plantilla | [x] | `src/lib/srsTemplate.ts` | `__tests__/srsTemplate.test.ts` | Portada, ficha, firmas, contenido y secciones 1–5 con marcadores `[Completar: …]` |
| Secciones 1 a 5 de la plantilla | [x] | `src/lib/srsTemplate.ts` (`SRS_SECTIONS`) | `__tests__/srsTemplate.test.ts` | 1.1–1.6, 2.1–2.6, 3.1.x–3.4, 4 Diseño del Proyecto, ANEXOS |
| Numeración automática `1`, `1.1`, `1.1.1` | [x] | `src/lib/srsNumbering.ts` | `__tests__/srsNumbering.test.ts` | El texto de los títulos no lleva números manuales |
| Títulos sin numerar (Ficha, Contenido, Referencias) | [x] | `metadata.presentation.numbered`, `ReferenceHeading` | `__tests__/srsNumbering.test.ts`, `__tests__/ieee830Docx.test.ts` | |
| Tabla de contenido con niveles 1–3 | [x] | `src/app/editor/renderSrsBlock.tsx`, `src/lib/docxSrs.ts` | `__tests__/srsCanvas.test.tsx`, `__tests__/ieee830Docx.test.ts` | Word: `TOC \o "1-3" \h \z \u` |
| Listas de requisitos y tablas de formulario | [x] | `src/lib/pipeTable.ts`, `src/app/editor/renderSrsBlock.tsx` | `__tests__/pipeTable.test.ts`, `__tests__/srsCanvas.test.tsx` | Celdas vacías y casillas ☐/☒ |

## Canvas web

| Área | Estado | Implementación | Pruebas / evidencia | Notas |
| --- | --- | --- | --- | --- |
| Página A4 con márgenes de la plantilla | [x] | `src/app/editor/DocumentPages.tsx`, `src/lib/documentFormat.ts` | `__tests__/srsCanvas.test.tsx`, `__tests__/documentFormat.test.ts` | 794×1123 px, márgenes 3 cm / 2,5 cm |
| Paginación con geometría por formato | [x] | `src/app/editor/pageHelpers.ts`, `src/lib/documentPageMetrics.ts` | `__tests__/srsCanvas.test.tsx` | Sin salto previo a referencias/anexos; portada, contenido y `PageBreak` son páginas propias |
| Cabecera y pie declarados | [x] | `src/app/editor/SrsPageChrome.tsx` | `__tests__/srsCanvas.test.tsx` | Solo si el modelo los declara; la portada no los lleva |
| Portada, títulos, tablas y TOC | [x] | `src/app/editor/renderSrsBlock.tsx` | `__tests__/srsCanvas.test.tsx` | Arial 10 pt; títulos 16/14/13 pt con sangría escalonada |
| Leyendas | [x] | `src/app/editor/renderSrsBlock.tsx` | `__tests__/srsCanvas.test.tsx` | Solo cuando el bloque las declara; el esqueleto no añade «Tabla N» |
| Crear plantilla sin IA | [x] | Estado vacío del lienzo («Crear plantilla SRS»), `src/app/editor/DocumentPages.tsx` | `__tests__/srsCanvas.test.tsx` | El botón solo aparece con formato SRS |

## Exportación a Word

| Área | Estado | Implementación | Pruebas / evidencia | Notas |
| --- | --- | --- | --- | --- |
| Página A4 (11906×16838) y márgenes 1701/1417 | [x] | `src/lib/docxFormatProfile.ts`, `src/lib/docxGenerator.ts` | `__tests__/ieee830Docx.test.ts` | Sección única; cabecera/pie a 708 |
| Portada sin cabecera ni pie (`titlePg`) | [x] | `src/lib/docxSrs.ts` | `__tests__/ieee830Docx.test.ts` | |
| Cabecera y pie como tablas | [x] | `src/lib/docxSrs.ts` | `__tests__/ieee830Docx.test.ts` | Texto desde `documentPresentation`; campo `PAGE` |
| Estilos Arial 10 pt, H1–H5 | [x] | `src/lib/docxSrs.ts` | `__tests__/ieee830Docx.test.ts` | |
| Numeración multinivel real por párrafo | [x] | `src/lib/docxSrs.ts` | `__tests__/ieee830Docx.test.ts` | XML limpio, sin `pStyle` espurio |
| Tablas con ancho fijo, sombreado y encabezado repetible | [x] | `src/lib/docxGenerator.ts` | `__tests__/ieee830Docx.test.ts` | Columna de etiquetas `EAEAEA`, cabecera `E6E6E6`, rejilla `808080` |
| Casillas ☐/☒ | [x] | `src/lib/docxGenerator.ts` | `__tests__/ieee830Docx.test.ts` | Segoe UI Symbol |
| Bibliografía APA y campos `CITATION` | [x] | `src/lib/docxGenerator.ts` | `__tests__/ieee830Docx.test.ts` | La SRS recorre el post-procesado APA completo |
| Estado embebido con `documentFormat` | [x] | `src/lib/docxEmbeddedState.ts` | `__tests__/docxEmbeddedState.test.ts`, `__tests__/parseDocumentRoute.test.ts` | Reimportar un `.docx` exportado restaura el formato |
| Ruta de exportación | [x] | `src/app/api/generate-docx/route.ts` | `__tests__/generateDocxRoute.test.ts` | Sufijo `IEEE830` |
| Salida APA/IEEE sin cambios | [x] | Perfiles sembrados con los valores previos | `__tests__/docx.test.ts`, `__tests__/apaRegressionFixtures.test.ts` | Se comprobó que el XML es idéntico salvo identificadores aleatorios |
| Tipografía declarada por el modelo | [x] | `src/lib/docxFormatProfile.ts` | `__tests__/ieee830Docx.test.ts` | `documentPresentation.typography/layout` se aplica también en Word |

## Capa de IA

| Área | Estado | Implementación | Pruebas / evidencia | Notas |
| --- | --- | --- | --- | --- |
| Contrato de prompt estático propio del formato | [x] | `src/lib/prompts.ts`, `src/lib/srsPrompts.ts`, `src/lib/promptFragments.ts` | `__tests__/ieee830Skill.test.ts`, `__tests__/citationStyle.test.ts` | No se mezcla con las reglas de maquetación APA ni de paper IEEE |
| Prompt de sistema según formato | [x] | `getMainSystemPrompt` en `src/lib/prompts.ts` | `__tests__/ieee830Skill.test.ts` | Caché de prompt aislada por formato |
| Rol del agente | [x] | `src/skills/Especialista_IEEE830.md`, `src/lib/chat-edit/singleLoopRuntime.ts` | `__tests__/ieee830Skill.test.ts` | Con SRS activa el rol es el especialista, no el editor de estilo |
| Aviso de formato incorrecto | [x] | `buildSrsFormatMismatchRules` | `__tests__/ieee830Skill.test.ts` | Con otro formato activo la IA propone cambiar de formato en vez de mezclar |
| Herramienta `insert_srs_template` | [x] | `src/lib/chat-edit/plannerToolDeclarations.ts`, `singleLoopToolHandlers.ts` | `__tests__/ieee830Skill.test.ts`, `__tests__/srsChatEdit.test.ts` | Solo con formato SRS; inserta las secciones que falten |
| Herramienta `add_srs_requirement` | [x] | `insertSrsRequirement` en `src/lib/srsTemplate.ts`, `src/lib/chat-edit/singleLoopToolHandlers.ts` | `__tests__/srsChatEdit.test.ts`, `__tests__/ieee830Skill.test.ts` | Añade un requisito funcional (título + tabla + descripción) en su posición de 3.2 en un solo paso; rechaza ids repetidos y no inventa fuente ni prioridad |
| Títulos con su número automático en operaciones por sección | [x] | `findSectionByHeading` en `src/lib/document-ops/applyOps.ts` | `__tests__/srsChatEdit.test.ts` | `1.1 Propósito` se resuelve a «Propósito» solo si la coincidencia exacta falla y el título es único |
| Siembra del esqueleto al crear una SRS | [x] | `shouldSeedSrsTemplate` en `src/lib/chat-edit/singleLoopRouteRunner.ts` | `__tests__/srsChatEdit.test.ts` | Lienzo vacío + solicitud de creación; la IA edita por operaciones |
| Fallback de creación | [x] | `resolveCreationFallback` en `src/lib/chat-edit/singleLoopFinalResponse.ts` | `__tests__/srsChatEdit.test.ts` | Devuelve el esqueleto en vez de una portada APA |
| Estructuración (`format-apa`) | [x] | `src/app/api/format-apa/route.ts` | `__tests__/formatApaRoute.test.ts` | Actor y evaluador propios; conserva TOC y ficha |
| Validación estructural | [x] | `src/lib/srsValidation.ts`, `src/lib/formatValidation.ts` | `__tests__/srsValidation.test.ts` | Avisos: portada, ficha, TOC, orden de secciones, numeración manual, marcadores, requisitos duplicados, incompletos o separados de su título |
| Citas y referencias APA 7 | [x] | `src/lib/formatValidation.ts` | `__tests__/srsValidation.test.ts` | Se aplican las reglas de citas sin las de maquetación APA |
| Calidad de requisitos y trazabilidad | [~] | `src/skills/Especialista_IEEE830.md` | `__tests__/ieee830Skill.test.ts` | Depende de la revisión con IA; el editor marca lagunas en vez de inventar |
| Variantes de activación (`IEEE 830`, `IEEE-830`, `IEEE–830`, `IEEE830`) | [x] | Metadatos `triggers` de la skill | `__tests__/ieee830Skill.test.ts` | |

## Límites conscientes

- Las páginas de «Instrucciones» y el texto azul entre corchetes de la plantilla no se reproducen: son guía para quien la rellena. El esqueleto usa marcadores `[Completar: …]` que `validateSrs` avisa mientras no se sustituyan.
- Los modelos varían entre ejecuciones: con un proveedor real (Gemini API) la creación de una SRS, el relleno de la portada y la ficha, la adición de requisitos y la redacción de 3.3.x salieron bien tras añadir `add_srs_requirement`; antes, encadenar inserciones y movimientos por índice dejó requisitos desordenados. No hay garantía equivalente para otros proveedores o modelos, y la validación solo avisa.
- Importar un `.docx` SRS ajeno es con pérdida (extracción por Mammoth); solo los archivos exportados por la aplicación restauran estructura y formato mediante el estado embebido.
- Numeración: Word calcula la lista multinivel y el canvas la replica con contadores. Los saltos de nivel (por ejemplo H1 → H3) se avisan en la validación porque el valor intermedio puede diferir. Se soportan `Heading1`–`Heading5`.
- Las listas son solo con viñetas (sin numeradas ni anidadas) y no hay notas al pie reales de Word, igual que en el resto de formatos.
- La fidelidad visual final en Word no se puede renderizar en el entorno de desarrollo (sin Word ni LibreOffice): las pruebas validan la estructura XML y se recomienda abrir el `.docx` en Word para la confirmación visual.
- La completitud de una SRS depende de información del dominio que solo puede aportar el usuario; el editor no la certifica.
- Para una exigencia contractual o normativa vigente, se debe solicitar la revisión bajo ISO/IEC/IEEE 29148:2018; seguir la plantilla IEEE 830 no declara conformidad actual.
- APA e IEEE se exportan en Carta, la misma página que muestra el canvas.
