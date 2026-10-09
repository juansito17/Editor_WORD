# Auditoría de formatos soportados (2026-10-04)

Alcance: qué formatos soporta el proyecto, si cada uno cumple lo que el formato exige (Canvas, Word, validación) y si la IA recibe lo necesario para manejarlo en cada caso. Es una auditoría de lectura: no se modificó ningún archivo del proyecto.

Etiquetas de evidencia: **[V]** verificado ejecutando código o inspeccionando un `.docx` generado; **[C]** revisión de código; **[D]** afirmado por la documentación del repositorio, no re-verificado aquí.

## 1. Método y límites

- Se generó un `.docx` real por formato (APA 7 estudiante, APA 7 profesional, IEEE, IEEE 830) con un documento completo (portada, resumen, encabezados 1–5, citas con `sourceId`, lista, tabla, figura, ecuación, referencias, apéndice) y se inspeccionó el OOXML: página, estilos, cabeceras, campos `CITATION`, bloque de bibliografía, numeración. El `.docx` SRS se comparó con `docs/references/ieee830/Formato_ieee830.docx`.
- Se importó cada `.docx` por la ruta real `/api/parse-document` en modo embebido y en modo `plain` (como si fuera un archivo externo), más un archivo con control de cambios y nota al pie.
- Se volcaron el prompt de sistema y las herramientas que recibe la IA en cada formato y se sondeó el validador con casos límite.
- **No verificado:** el aspecto visual en Word (no hay Word ni LibreOffice en el entorno; `python-docx` no arranca por un conflicto de `lxml`). La integridad del paquete sí se comprobó: XML bien formado, relaciones sin colgantes y tipos de contenido completos en los cuatro archivos.
- **No verificado:** el comportamiento real de un modelo de IA. No se hicieron llamadas a proveedores (consumen cuota y credenciales del usuario). Lo que se audita de la IA es lo determinista: prompts, herramientas, skills, validadores y pruebas con mocks. Ver §6 para una matriz de pruebas en vivo.

## 2. Inventario de formatos

| Eje | Valores soportados | Fuente |
| --- | --- | --- |
| Formato de documento | `apa7` (estudiante / profesional), `ieee`, `ieee830` (SRS) | `src/lib/documentFormat.ts` |
| Estilo de citas | `apa7`, `ieee` (la SRS fija `apa7`) | `src/lib/citationStyle.ts` |
| Archivo que se abre en el editor | solo `.docx` | `parse-document/route.ts` |
| Archivo que se exporta | solo `.docx` | `generate-docx/route.ts` |
| Adjuntos al chat (lectura por la IA) | `.docx .txt .md .csv`, imágenes, `.pdf`, audio, vídeo según el modelo | `media/selectedAccess.ts` |
| Importación de referencias | PDF (máx. 20 págs. / 15 000 caracteres), DOI, URL | `extract-reference/route.ts` |

No hay exportación a PDF, ODT, Markdown, LaTeX ni BibTeX/RIS. Es coherente con el README («exportación a Word»), pero conviene saberlo.

## 3. Línea base

| Comprobación | Resultado |
| --- | --- |
| `tsc --noEmit` | sin errores |
| `eslint .` | sin errores |
| `vitest run` | ver §3.1 |

### 3.1 Pruebas

La primera ejecución completa dio 97 de 99 archivos en verde; fallaron 3 pruebas de página (`pageLayout.test.ts`, `docxPageSetupImport.test.ts`). Se re-ejecutaron esos dos archivos en aislado y pasaron las 20 pruebas: los archivos `pageLayout.ts` y `pageLayout.test.ts` se modificaron en el árbol de trabajo mientras corría la suite (no figuraban en `git status` al inicio de la sesión), así que otro proceso estaba editándolos. La segunda ejecución completa, ya con el árbol estable, pasó **99 archivos y 1 118 pruebas, sin fallos**. Que todo esté en verde no es una garantía de conformidad con los formatos: varias pruebas fijan el comportamiento actual (por ejemplo, `docx.test.ts` no comprueba que el título IEEE comparta página con el resumen).

## 4. Hallazgos por formato

Severidad: **Alta** = incumple una regla central del formato en uso normal; **Media** = incumple en casos habituales, o la IA recibe instrucciones contradictorias o ausentes; **Baja** = detalle.

### 4.1 APA 7

**Cumple (verificado en el `.docx`)** [V]: Carta con márgenes de 1 in; Times New Roman 12 pt a doble espacio; Heading 1 centrado en negrita, 2 a la izquierda en negrita, 3 en negrita cursiva, 4 y 5 en línea con sangría; número de página arriba a la derecha; portada estudiantil (título en negrita a 3 líneas del borde, autor, afiliación, curso, docente, fecha) y profesional (running head en cabecera, nota del autor, sin curso/docente/fecha); resumen con etiqueta centrada, texto sin sangría y palabras clave con etiqueta en cursiva; cita en bloque con sangría de 0,5 in; leyenda de tabla con número en negrita y título en cursiva sobre la tabla, tabla sin líneas verticales y con reglas arriba y abajo del encabezado, nota «Nota.»; figura con leyenda arriba; ecuaciones OMML; apéndice en página nueva con etiqueta y título centrados; lista de referencias en página nueva, con sangría francesa, estilo `Bibliography`, bloque de bibliografía de Word y campos `CITATION` vinculados a `customXml` con `APASeventhEdition.xsl`.

| # | Sev. | Hallazgo | Evidencia |
| --- | --- | --- | --- |
| A1 | Alta | **No hay salto de página entre el resumen y el cuerpo.** APA exige el resumen en su propia página y el texto en página nueva. En el `.docx` generado, tras «Palabras clave» el `Heading1` sigue en la misma página. Nadie es responsable: el exportador no lo añade, el contrato de la IA dice «no añadas PageBreak solo por una plantilla genérica» y el validador no avisa. | [V] volcado de párrafos; [C] `prompts.ts:632`, `docxGenerator.ts` |
| A2 | Media | **El validador no detecta reglas centrales de APA:** referencias fuera de orden alfabético, cita parentética sin referencia correspondiente, resumen de más de 250 palabras, salto de nivel de encabezado (H1→H3). Todos devolvieron «sin avisos». El orden alfabético y las citas huérfanas dependen de que la IA llame a herramientas (`[~]` en la matriz). | [V] sondeo de `validateFormatting` |
| A3 | Media | ~~**«Introducción» solo se avisa en español.**~~ Resuelto el 2026-10-08 (ver `auditoria-idioma-2026-10.md`). `isRedundantApaIntroductionHeading` compara con `introduccion`; `Introduction` pasa sin aviso, contra el principio del repositorio de no atar reglas a un idioma. | [V] + [C] `formatValidation.ts:53-66` |
| A4 | Media | **El generador determinista de referencias desde DOI produce APA incorrecto fuera del artículo de revista**, y se presenta a la IA como «Referencia APA 7 generada». Capítulo de libro sale como artículo (falta «In … (Ed.)», «pp.», editorial); actas igual; informe y dataset ponen la editorial en cursiva en lugar del título; sin autor sale `Autor desconocido (2022).` (APA mueve el título a la posición del autor, y el texto está en español fijo, igual que `Sin título`); rangos de páginas con guion corto aunque el prompt exige en dash; más de 20 autores sale `N.,... Autor24` (sin espacios en la elipsis); títulos de artículo sin pasar a minúscula tipo oración. | [V] `buildApaFromCrossRef` con 8 casos; [C] `referenceTools.ts:143` |
| A5 | Media | **Con la versión confirmada (HEAD) el Word de APA e IEEE sale en A4**, no en Carta. El árbol de trabajo tiene un arreglo sin confirmar (`LETTER_DOCX_PAGE_SIZE`) que sí produce Carta; verificado en el archivo generado. `docs/ieee830-coverage-checklist.md:111` sigue diciendo que la diferencia no se modifica: quedará obsoleto al confirmar. | [V] `pgSz 12240×15840` en el árbol de trabajo; [V] `git show HEAD` sin `size` |
| A6 | Baja | Sin notas al pie ni notas finales reales de Word (un bloque `Footnote` es un párrafo con sangría). Documentado. | [D] checklist APA; [C] |
| A7 | Baja | El running head se exporta tal cual: no se fuerza mayúsculas ni el límite de 50 caracteres; solo se valida que exista. | [C] |

### 4.2 IEEE (paper)

El formato IEEE es en la práctica **un estilo de citas más unos pocos ajustes tipográficos**; no reproduce la estructura de un paper IEEE. Es el formato más débil de los tres.

| # | Sev. | Hallazgo | Evidencia |
| --- | --- | --- | --- |
| I1 | Alta | **El bloque de título y autores ocupa una página propia.** El exportador añade un salto de página tras `TitlePage` en IEEE y el Canvas lo trata como página independiente en cualquier formato (`pageHelpers.ts:301`). En un paper IEEE el título, los autores y el resumen comparten la primera página. | [V] volcado (`PAGEBREAK` entre autores y «Abstract—»); [C] `docxGenerator.ts:2228-2235` |
| I2 | Alta | **Salto de página antes de «References».** Es una regla APA aplicada también a IEEE (`!isSrs && isReferenceHeadingBlock`). En IEEE la lista sigue al texto, y con dos columnas no puede ir a página nueva sin romper el layout. | [V] volcado; [C] `docxGenerator.ts:2669-2678` |
| I3 | Alta | **Página y tipografía de plantilla IEEE ausentes por defecto:** márgenes de 1 in (la plantilla de congreso usa ≈0,75 in arriba, 0,625 in a los lados, 1 in abajo), una sola columna salvo que el modelo declare `columns: 2`, título a 12 pt (la plantilla usa 24 pt), encabezado nivel 1 alineado a la izquierda y en negrita (IEEE: centrado en versalitas), referencias a 10 pt con sangría de 0,5 in (la plantilla IEEE usa un cuerpo menor, 8–9 pt según la plantilla). Las cifras de la plantilla IEEE son de memoria, no se contrastaron con un archivo de plantilla porque el repositorio no incluye ninguno (sí incluye el de la SRS): confírmalas contra la plantilla que exija tu curso o revista. Se puede forzar vía `documentPresentation`, pero nada de esto se aplica por defecto ni se le pide a la IA. | [V] estilos y párrafos del `.docx` |
| I4 | Media | **La numeración de tablas en IEEE no puede ser romana.** `number: "auto"` da «TABLE 1»; IEEE usa «TABLE I». Solo se evita escribiendo el literal completo en `caption.text`. Con etiqueta + número + título, la leyenda de figura sale en dos párrafos («Fig. 1» / «A dot») en lugar de una sola línea «Fig. 1. A dot». | [V] `.docx` generado |
| I5 | Alta (IA) | **La IA no recibe la estructura de un paper IEEE.** El prompt de sistema de IEEE mide 1 300 caracteres y solo trata citas y referencias, frente a 6 579 del de APA y 5 030 del de SRS. No dice nada de bloque de título, resumen (`Abstract—`) y términos de índice, numeración de apartados (I., A., 1)), leyendas (Fig. abajo, TABLE arriba) ni referencias. El actor de estructuración IEEE (`IEEE_STRUCTURER_INSTRUCTIONS`) es igual de genérico. Además, las reglas operativas de `Editor_Principal.md` («Sesgo hacia la acción», ciclo leer→investigar→editar, figuras secuenciales, índices, metas de extensión) solo se cargan con APA (`findSkill('main_editor')`); en IEEE y SRS no están. | [V] volcado de `getMainSystemPrompt`; [C] `prompts.ts:727-735`, `format-apa/route.ts:63-80` |
| I6 | Media | **Las páginas estimadas están calibradas con el modelo APA a doble espacio.** IEEE usa la misma geometría Carta (32 px de línea, 76 caracteres, 330 palabras por página). Un documento de 3 000 palabras da 14 páginas en IEEE, igual que en APA; en IEEE 10 pt a un espacio serían unas 4–5 (una columna). Afecta a la paginación del Canvas y a `get_document_stats` / `plan_long_form_writing`, que la IA usa para cumplir metas de extensión. La SRS sí tiene calibración propia (500 palabras por página). | [V] `estimateDocumentPageMetrics`; [C] `documentFormat.ts:66-78`, `prompts.ts:91` |
| I7 | Media | **Instrucciones contradictorias sobre rangos de citas.** `Especialista_IEEE.md` ordena «para fuentes consecutivas usa rangos: [1]-[3]»; el validador avisa `IEEE_RANGE_NOT_EXPANDED` («debe expandirse») y `normalizeIeeeCitationText` los convierte en `[1], [2], [3]`. Con `[1]–[3]` el validador devuelve el aviso. | [V] sondeo; [C] `ieeeReferences.ts:144` |
| I8 | Baja | No hay validación estructural IEEE (título, resumen, términos de índice, apartados); solo coherencia de citas y referencias. El generador de referencias desde DOI es solo APA y la IA debe convertirlo (`resolve_doi` lo indica). `formatIeeeReferenceText` sin texto del modelo devuelve datos sin puntuación (`[1] A. Smith, B. Jones Testing Journal of Software 12 3 …`): es deliberado (no inventa etiquetas), pero no es un formato IEEE. | [V] + [C] |

### 4.3 IEEE 830 (SRS)

Es el formato mejor resuelto. **Cumple (verificado)** [V]: A4 (11 906×16 838) con márgenes 1 701 / 1 417 y cabecera/pie a 708, idénticos a la plantilla; portada sin cabecera ni pie (`titlePg`); cabecera de tres celdas con «Rev.» y «Pág.» y campo de página; pie con borde; títulos Arial negrita a 16 / 14 / 13 pt con la sangría escalonada de la plantilla (360 / 1 320 / 1 920); numeración multinivel real de Word; tabla de contenido con campo `TOC \o "1-3"`; tablas de requisito con columna de etiquetas `EAEAEA`; estado embebido con `documentFormat` (la reimportación restaura el formato y los bloques de forma idéntica); la IA recibe herramientas propias (`insert_srs_template`, `add_srs_requirement`), rol de agente propio, aviso de formato incorrecto y validación (`validateSrs`) con avisos por sección, orden, numeración manual, ids de requisito duplicados e incompletos.

| # | Sev. | Hallazgo | Evidencia |
| --- | --- | --- | --- |
| S1 | Media | **Importar una SRS externa es con pérdida y deja basura.** Sin estado embebido se pierden `srsSection` y `srsRequirement`, así que la validación y `add_srs_requirement` no reconocen la estructura; la tabla de contenido entra como párrafo «Haz clic derecho y elige «Actualizar campos»…» y «Contenido» como párrafo en negrita. Documentado como límite. | [V] importación `plain`; [D] |
| S2 | Baja | Los requisitos no funcionales (RNF-xx) no tienen herramienta estructurada: `add_srs_requirement` solo cubre los funcionales de 3.2, aunque la skill exige ids estables también para RNF. La validación solo revisa los bloques que declaran `srsRequirement`. | [C] `plannerToolDeclarations.ts:265`, `srsValidation.ts` |
| S3 | Info | La plantilla del curso no es literalmente IEEE 830-1998 (sigue el esquema de Métrica: «Personal involucrado», «Evolución previsible», «Diseño del proyecto»; no incluye Índice). El proyecto lo advierte y remite a ISO/IEC/IEEE 29148:2018. | [D] |

## 5. Importación y exportación de archivos

| # | Sev. | Hallazgo | Evidencia |
| --- | --- | --- | --- |
| F1 | Alta | **Las ecuaciones de un `.docx` externo se pierden en silencio.** Una ecuación OMML desaparece al importar; solo queda el «(1)» de su número. Tampoco hay texto de la fórmula en `text`. La ruta descarta `htmlResult.messages` de Mammoth, así que el usuario no recibe ningún aviso. Mismo caso: cabeceras (incluido el running head), cuadros de texto, y la bibliografía y las citas nativas de Word (el texto de la cita se conserva, el vínculo a la fuente no). | [V] `external-features.docx`; [C] `parse-document/route.ts:259-261` |
| F2 | Media | **Las notas al pie se convierten en una lista numerada al final**, con la llamada duplicada como `<sup><sup>[1]</sup></sup>`. | [V] |
| F3 | Media | **Control de cambios: se aceptan todas las inserciones y se descartan las eliminaciones** sin avisar. | [V] |
| F4 | Media | **Un `.docx` externo llega sin semántica:** la portada son párrafos sueltos, las leyendas de tabla y figura son párrafos con negrita/cursiva y no `presentation.caption`, y las referencias son `Paragraph`. El README y `document-model.md` lo declaran; la reconstrucción queda en manos del modelo (`format-apa`) y no hay evidencia de que lo haga bien para los tres formatos (IEEE: ver I5). | [V] |
| F5 | Media | **Un `.docx` exportado en APA o IEEE no recuerda su formato.** El estado embebido solo guarda `documentFormat` para la SRS; al reimportar un IEEE con la configuración en APA, los bloques vuelven intactos pero se renderizan con la geometría y tipografía de APA. | [V] `documentFormat=(none)` |
| F6 | Baja | El cliente rechaza el archivo si el navegador no informa el tipo MIME exacto (`handleFileUpload` compara `file.type`), aunque el servidor acepta también por extensión. | [C] `page.tsx:1623` |
| F7 | Baja | Un adjunto `.docx` al chat se lee con `extractRawText`: tablas aplanadas y ecuaciones perdidas, sin aviso a la IA. El `extract-reference` de PDF corta a 20 páginas y 15 000 caracteres sin indicar el truncado. (El troceado de adjuntos grandes en fragmentos de 12 000 caracteres y la advertencia de cobertura sí están bien resueltos.) | [C] `media/store.ts:130`, `referenceTools.ts:362-387` |

## 6. Capa de IA: qué se puede y qué no se puede afirmar

Verificado: el contrato estático se elige por formato; la SRS tiene rol, herramientas y avisos propios; IEEE adapta las descripciones de herramientas al estilo; `format-apa` tiene actor y evaluador distintos para los tres formatos; los adjuntos de texto se trocean con cobertura explícita.

No se puede certificar «la IA lo maneja perfectamente» sin pruebas en vivo, y el análisis anterior indica dónde es más probable que falle: IEEE (I5, I6, I7), reconstrucción de un `.docx` externo (F1, F4) y referencias desde DOI (A4). Propuesta de matriz mínima para `scripts/smoke/` (3 formatos × 4 tareas, con un proveedor configurado):

1. Crear un documento desde cero de 3 páginas con 3 fuentes.
2. Importar un `.docx` externo (sin estado embebido) y estructurarlo.
3. Corregir citas y referencias de un documento con errores sembrados (orden, cita huérfana, rango, DOI como texto).
4. Ampliar a N páginas y comprobar `get_document_stats` contra el Word real abierto en Word.

Criterios de aceptación por formato: el `.docx` resultante tiene la estructura de §4 y `validateFormatting` no devuelve avisos de las familias `*_MISSING` / `*_ORDER`.

## 7. Recomendaciones por prioridad

1. **IEEE (I1, I2, I3, I5, I6, I7):** perfil Word propio (sin salto tras el título ni antes de las referencias, márgenes y título de la plantilla), calibración de páginas con la tipografía real, contrato de prompt con la estructura de un paper IEEE y las reglas operativas de `Editor_Principal`, y unificar la regla de rangos entre skill y validador. Es lo que más separa a IEEE de lo que el README promete.
2. **APA (A1, A2, A3):** declarar en el contrato de la IA que el resumen y el cuerpo van en páginas distintas, añadir avisos de validación basados en tipo de bloque (no en texto): `Abstract` sin `PageBreak` posterior, referencias desordenadas, citas sin referencia, salto de nivel; y quitar la comparación con «introduccion».
3. **Importación (F1, F2, F3, F5):** exponer los `messages` de Mammoth y avisar cuando el archivo contenga ecuaciones, cuadros de texto o cambios controlados; embeber `documentFormat` también en APA e IEEE.
4. **Referencias desde DOI (A4):** que `buildApaFromCrossRef` use el tipo de CrossRef (capítulo, actas, informe, dataset), o que la herramienta entregue solo metadatos y no una referencia «lista».
5. **Pruebas:** añadir pruebas de exportación IEEE que fijen el comportamiento esperado de §4.2 (hoy `docx.test.ts` fija el actual: por ejemplo, no comprueba que el título comparta página con el resumen).
6. ~~Actualizar `docs/ieee830-coverage-checklist.md:111` cuando se confirme el arreglo de página Carta.~~ Hecho.

## 8. Seguimiento: correcciones IEEE (2026-10-07)

| Hallazgo | Estado | Cambio |
| --- | --- | --- |
| I1 | Corregido | El bloque de título IEEE ya no fuerza un salto de página ni en Word ni en el Canvas (`getPaginationOptions().titlePageFillsPage`); el título sale a 24 pt. |
| I2 | Corregido | El salto de página antes de la lista de referencias, y antes de cada apéndice, es solo de APA. |
| I3 | Corregido | Márgenes de la plantilla de congreso en Word y en el Canvas; Heading1 centrado en versalitas; subniveles en cursiva sin negrita; párrafos con sangría de 0,2 in; referencias a 8 pt con sangría francesa de 0,25 in. Las dos columnas siguen siendo una decisión declarada (`layout.columns: 2`), ahora recomendada por el prompt al crear un paper. |
| I4 | Corregido | `caption.numberFormat` o `documentPresentation.numbering.tableFormat` = `"upper-roman"` produce «TABLE IV» en Canvas y Word; la leyenda de figura IEEE sale en una sola línea. |
| I5 | Corregido | El prompt de sistema IEEE incluye las reglas operativas de `Editor_Principal` (sin su párrafo de citas APA) y el contrato de bloques, el actor de estructuración y la skill reciben la estructura de un paper IEEE (`IEEE_PAPER_STRUCTURE_RULES`). |
| I6 | Corregido | Geometría IEEE propia (`IEEE_PAGE_GEOMETRY`: línea de 16 px, ~850 palabras por página). La calibración de `get_document_stats`, de las métricas del prompt y de `plan_long_form_writing` usa el formato activo. 3 000 palabras pasan de 14 páginas estimadas a 4. |
| I7 | Corregido | Una sola regla: un corchete por número y, para tres o más consecutivos, `[1]–[3]`. La normalización ya no expande los rangos y el validador solo avisa de números agrupados en unos mismos corchetes (`[1-3]`, `[1, 2]`). |
| I8 | Pendiente | Sin validación estructural IEEE ni generador IEEE desde DOI. |

Fallos encontrados durante la corrección y resueltos con ella:

- Con dos columnas, la sección de una columna del título se escribía en A4 con márgenes de 1 in aunque el documento fuera Carta.
- Word solo activaba las dos columnas con `word.columns`; el prompt y el Canvas usan `layout.columns`, que ahora también se respeta al exportar.

Pruebas: `__tests__/ieeePaper.test.ts` fija este comportamiento (11 pruebas).
