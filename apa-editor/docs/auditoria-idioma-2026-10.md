# Auditoría de dependencia del idioma (2026-10-08)

Objetivo: que el agente funcione para usuarios y documentos en cualquier idioma. Las decisiones semánticas las toma el modelo con herramientas y parámetros claros, no listas de palabras en español o inglés. Los formatos (APA 7, IEEE, IEEE 830) no cambian.

Punto de partida: el camino principal ya no clasificaba la intención por palabras clave. Los problemas estaban en herramientas sin el parámetro necesario, normalizaciones ASCII, el motor de citas, prompts que forzaban el español y código muerto.

## Cambios

### Herramientas: decide el modelo

- `remember_preference` recibe `category` (enum). Se eliminaron las tres copias de la regex en español que adivinaban la categoría (`userMemory.ts`, `page.tsx`, `pageHelpers.ts`).
- `read_comments` (nueva, herramienta de sesión) entrega los comentarios pendientes con sus ids. El cliente los envía en la petición. Sustituye a `resolve_comments`, que estaba declarada pero no tenía handler ni datos.
- `get_document_stats` informa del idioma declarado (`documentPresentation.locale`) y de las etiquetas declaradas. Si no hay idioma, pide al modelo que lo declare.
- `fix_merged_words` recibe el locale del documento y tiene instrucciones neutras: no parte compuestos alemanes ni elisiones, y no toca escrituras sin espacios.

### Normalización Unicode

Se pasó de `[^a-z0-9]` o `[A-ZÁÉÍÓÚÜÑ]` a `\p{L}`, `\p{Lu}`, `\p{M}` y `\p{N}` con la bandera `u`.

- **`applyOps`**: un encabezado griego, cirílico o chino se normalizaba a `''`. Por eso `after_heading` y `insert_after_section` elegían la sección equivocada y el guard `expect_text` aceptaba cualquier bloque.
- **`researchLedger`**: tokenización con `Intl.Segmenter`. Se eliminó la lista de stopwords en español e inglés; antes, las búsquedas en ruso o japonés no se registraban.
- **Búsqueda**:
  - `dedupeSearchQueries` descartaba las consultas no latinas.
  - `extractRelevantPassages` ahora segmenta las consultas CJK. Se quitó el realce de «millones/por ciento» y el aviso dice que la página puede estar en otro idioma, ya no «posible error de URL».
  - El reintento de `webSearchTool`, `scoreCrossRefWork` y `crossrefAgent` usan la misma normalización Unicode.
- **Conteo de palabras** (`textSegmentation.ts`): el texto CJK o tailandés se segmenta. El texto con espacios cuenta igual que antes, así que la calibración de páginas no cambia.

### Motor de citas

- **`citationLocale.ts`** (nuevo) reúne las convenciones de formato localizadas. Sirven para emparejar, nunca para generar texto:
  - Conjunciones entre autores: `and, y, e, et, und, ed, en, och, og, ja, ve, и, και`. «et al.» queda protegido.
  - Marcas de «sin fecha»: `s.f.`, `n.d.`, `s.d.`, `o. J.` y `b.d.`; cualquiera de ellas empareja con las demás.
- **Dónde se aplica**: `citationCorrection.ts`, `docxGenerator.ts`, `formatValidation.ts`, `ieeeReferences.ts`, `referenceAiTools.ts`, `referenceLookupContext.ts` y `referenceReview.ts`. Este último antes solo reconocía `n.d.`.
- **Acrónimos corporativos**: se descartan las partículas cortas en minúscula de cualquier idioma, en lugar de una lista fija.
- **Citas declaradas**: un bloque con `metadata.presentation.citations` declarado, aunque sea `[]`, ya no se analiza como texto en `auditInTextCitations`, `findUnusedReferences` ni `enforceParentheticalInTextCitations`. Se usan los `sourceId`, como ya hacía la exportación a Word.
- **Localizador de cita textual**: se detecta por estructura (abreviatura o palabra seguida de un número, tras el año). Se aceptan comillas `«» „“ ‚‘ 「」`.
- **Encabezado de introducción**: ya no se compara con `introduccion`. Se avisa si el modelo declaró `metadata.role: "introduction"`, o si el primer Heading1 del cuerpo no repite el título. El mensaje cita el encabezado y el modelo decide si es la etiqueta de introducción.
- **`buildApaFromCrossRef`**: sin autor, el título pasa a la posición del autor (regla APA), en vez de «Autor desconocido». Sin título se usa `[doi:…]`, en vez de «Sin título».

### Prompts, skills y sub-llamadas

- **Salidas que pasan a seguir el idioma del documento o de la conversación**:
  - el resumen del historial;
  - el panel de análisis (los valores de los enums no se traducen);
  - las explicaciones de las herramientas de citas;
  - el informe y el plan en el chat.
- **Reglas que dejan de suponer el español**:
  - el reemplazo de fuentes ya no supone fuentes «en español»;
  - `Editor_de_Estilo`: los conectores son los del idioma del texto;
  - `Traductor_Academico`: cualquier par de idiomas;
  - `Motor_de_Citacion_*`: la conjunción narrativa es la del idioma del documento;
  - `web_search`: elige el idioma más útil, ya no «en inglés».
- **Contradicciones resueltas**:
  - forma de citar: no se impone ninguna por defecto;
  - mencionar herramientas: se permite anunciar la acción, pero la respuesta final no las menciona.

### Acoplamientos con textos propios de la app

- **`editResultIsPartial`**: solo lee la línea de resumen del handler. Antes, palabras como «rechazada» dentro del texto del documento marcaban una edición como parcial.
- **Prefijo `Error:`**: los fallos de `web_fetch`, `web_search` y del historial de versiones empiezan con él, así el bucle y la memoria de investigación los detectan. Una URL sin DOI ya no dice «no se encontró copia por DOI».
- **`stripInternalToolOutput`**: solo reconoce el banner `━━━ HERRAMIENTA:` y acepta «Explicación:» con tilde.
- **`docxEmbeddedState`**: los estilos de índice generados se reconocen también por su `w:name` en `styles.xml` («toc N», «table of figures»), que no se traduce. Antes solo se reconocían los styleId en español e inglés.
- **Botón de aprobación del plan**: se quitó el respaldo que buscaba «Plan de edición pendiente de aprobación» en el texto. Queda `planApproval` y, para sesiones antiguas, `taskPlan.taskType`.

### Código muerto eliminado (con sus pruebas)

- `searchService.buildSearchQueries`, que sumaba consultas en español si el mensaje contenía «referenc|bibliograf|fuente».
- `skills.selectSkillByTriggers` y el campo `triggers` de las skills.
- `taskClassifier.ts` completo, y `classifyEditScopeLLM`, `classifyTaskTypeLLM` y `resolveChatModeTaskState`.
- `correctInTextCitations` y `_formatNarrativeAuthor`, que reescribía «García y López» como «García and López». Las pruebas del motor compartido ahora usan `enforceParentheticalInTextCitations`.

## Se mantiene a propósito

- **La plantilla SRS** (etiquetas, `lang: 'es'`, `[Completar: …]`), por decisión del usuario.
- **La interfaz en español**: etiquetas, pasos y panel.
- **Los mensajes de las herramientas en español**: los lee el modelo, que entiende cualquier idioma.
- **Los marcadores de protocolo** (`---JSON---`, banners de herramienta).
- **El análisis tolerante de los enums** del panel de análisis, que tiene un valor por defecto.
- **`normalizeDecimalCommaSpacing`**: solo corre si el modelo elige esa operación.
- **`localeCompare(…, 'es')`** al ordenar las citas múltiples: no se cambió para no alterar el orden actual.
- **`fix_merged_words` solo se ofrece con Z.ai y DeepSeek** (`MERGED_WORDS_PROVIDERS` en `plannerToolDeclarations.ts`), cuyos modelos pegan palabras en su salida. Con Codex, Claude, Gemini o Copilot no aparece. La corrección la sigue haciendo OpenAI Codex.

## Verificación

- `tsc --noEmit` y `eslint` sin errores.
- La suite de `vitest` en verde.
- `__tests__/languageNeutral.test.ts` (nuevo) cubre:
  - encabezados en griego, chino y cirílico;
  - búsquedas en ruso, japonés y francés;
  - citas «Dupont et Martin», «Müller und Öztürk», «Çelik», «Øster, o. J.» y citas declaradas por `sourceId`;
  - localizadores «párr.» y «S.», y comillas «» y „“;
  - el aviso de introducción en francés y alemán;
  - `remember_preference`, `read_comments` y `get_document_stats`;
  - pasajes en chino y CrossRef sin autor.
