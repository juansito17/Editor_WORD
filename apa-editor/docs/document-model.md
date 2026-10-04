# Modelo de documento

El documento es una lista de bloques `{ id, type, text?, metadata? }`. El `type` es una etiqueta abierta y `metadata` una bolsa libre; lo que sigue es el vocabulario que **el Canvas y la exportación a Word leen por igual**, de modo que lo que se ve en el editor es lo que llega al archivo.

| Pieza | Módulo | Qué define |
|---|---|---|
| Identidad | `src/lib/blockIds.ts` | `id` estable por bloque |
| Edición | `src/lib/document-ops/applyOps.ts`, `src/config/tools.json` | operaciones de `edit_document` |
| Formato en línea | `src/lib/inlineMarks.ts` | marcas dentro de `text` |
| Listas | `src/lib/listMarkers.ts` | nivel, numeración y estilo |
| Tablas | `src/lib/tableModel.ts` | combinaciones, encabezados, estilo por celda |
| Página | `src/lib/pageLayout.ts` | tamaño, orientación, márgenes |
| Importación | `src/lib/docxHtmlImport.ts`, `src/app/api/parse-document/route.ts` | Word → bloques |

## Identidad y edición

* Cada petición al chat recibe ids para los bloques que no los tienen (`ensureBlockIds`). Se derivan del contenido, así que el mismo documento produce los mismos ids aunque el cliente no los haya guardado; al devolver el documento editado los ids quedan explícitos.
* Las operaciones direccionan por `id` (`id`, `afterId`, `beforeId`, `headingId`, `beforeHeadingId`, `afterHeadingId`) o por índice. Un `id` sigue apuntando al mismo bloque aunque otras operaciones del lote inserten, borren o muevan; los índices se reindexan contra el documento original (`reindexOps`) salvo `ops_are_sequential: true`. No conviene mezclar ambos en un mismo lote.
* `expect_type` y `expect_text` son guardas de compare-and-swap: si el bloque ya no coincide, la operación se omite.
* `patch_text` / `replace_text` sin `id` ni `index` se rechazan si la frase aparece en más de un bloque (antes editaban el primero). `patch_text_all` es la operación para cambiarlos todos.
* `update_metadata` fusiona `metadata` en profundidad (`null` elimina una clave), admite `ids: []`, `remove: []` y `type`, sin reenviar el texto.
* Cuando un parche cambia el texto de un bloque con `metadata.presentation.citations`, las posiciones `start` se mantienen exactas (`reanchorCitationSpans`).

## Formato en línea (`text`)

`**negrita**`, `*cursiva*`, `***ambas***`, `^sup^`, `<sup>`, `<sub>`, `<u>`, `<s>`, `<mark>`, `<span style="color:#RRGGBB;background-color:#RRGGBB">`, `[texto](https://…)` y URL sueltas (enlaces). Se anidan. `_guiones_` **no** son cursiva. Cualquier marca incompleta queda literal.

## Listas (`ListItem`)

Sin metadata: viñeta simple. Con `metadata.level` (0–8), `ordered`, `listStyle` (`bullet|decimal|lower-alpha|upper-alpha|lower-roman|upper-roman`), `start` y `restart`: lista numerada o anidada. En Word son **listas nativas** (definiciones de numeración, una instancia por tanda para reiniciar): en APA/IEEE todas, y en el SRS las numeradas y anidadas junto a la viñeta propia de su plantilla.

## Tablas (`Table`)

El contenido sigue siendo una tabla Markdown con pipes (`text`), de modo que se puede buscar, parchear y paginar. Lo que los pipes no pueden expresar va en `metadata.presentation.table`:

```json
{
  "headerRows": 1,
  "widths": [2, 1, 1],
  "align": ["left", "right", "right"],
  "merges": [{ "row": 0, "col": 1, "colSpan": 2 }, { "row": 1, "col": 0, "rowSpan": 2 }],
  "cells": [{ "row": 2, "col": 3, "bold": true, "fill": "FFF2CC", "align": "center" }]
}
```

`row` cuenta desde 0 con el encabezado primero (la línea `---` no es una fila). En una celda combinada el texto va en la celda ancla y las que cubre quedan vacías. Al partir una tabla larga entre páginas, las decoraciones siguen a sus filas (`splitTablePresentation`).

## Página (`metadata.documentPresentation`)

`layout.pageSize` (`letter|a4|legal|a5|{widthIn,heightIn}`), `layout.orientation`, `layout.margins` (`{top,right,bottom,left}`; número = pulgadas, o `"2.5cm"`, `"25mm"`, `"72pt"`) o `layout.marginInches`, y `footer.text`. Sin declaración, APA e IEEE se exportan en **Carta** con márgenes de 1 in (se escribe explícitamente: la librería `docx` usaría A4 por defecto). El SRS conserva la página A4 de su plantilla. Las métricas de páginas que ve la IA usan la misma página (`resolveDocumentPageGeometry`).

## Importación y archivos editados fuera del editor

* Un `.docx` exportado por la app lleva los bloques en `customXml/item2.xml` (restauración sin pérdida) y una huella del texto visible (`textFingerprint`). Si el texto cambió después (por ejemplo, se editó en Word), `parse-document` devuelve `embeddedStale: true` y el diálogo de carga avisa de que restaurar los bloques descartaría esos cambios.
* Un `.docx` sin estado embebido se convierte con Mammoth y se recorre como árbol DOM (`parseMammothHtmlToBlocks`): conserva encabezados, listas anidadas y numeradas, tablas con celdas combinadas y filas de encabezado, formato en línea, enlaces e imágenes. Además lee la página del archivo (tamaño, orientación, márgenes) y el texto de su pie (sin campos como el número de página) con `readDocxPageSetup`, y los deja en `metadata.documentPresentation` del primer bloque; una página Carta con márgenes de 1 in no declara nada.

## Avisos de validación

Los renderizadores recortan o ignoran lo que no pueden respetar para que el documento siga mostrándose; `validateFormatting` (`src/lib/documentModelValidation.ts`) lo avisa en vez de callarlo, sin modificar nada: `DUPLICATE_BLOCK_ID`, `INLINE_TAG_UNBALANCED`, `LIST_LEVEL_INVALID`, `LIST_LEVEL_SKIPPED`, `LIST_STYLE_INVALID`, `LIST_START_INVALID`, `TABLE_MERGE_INVALID`, `TABLE_CELL_STYLE_INVALID`, `TABLE_WIDTHS_INVALID`, `TABLE_HEADER_ROWS_INVALID`, `TABLE_PRESENTATION_WITHOUT_TABLE` y `PAGE_LAYOUT_INVALID`.

## Comportamiento del cliente

* El `id` es identidad, no contenido: la comparación que decide qué bloques se resaltan como modificados y si hay una revisión nueva en el historial lo ignora (`diffBlocks`, `areBlockListsEqual`). Sin esto, la primera edición de la IA —que da id a todos los bloques— marcaría el documento entero.
* El Canvas no tiene edición directa de bloques mientras la IA trabaja (el texto base es un área aparte que no toca los bloques), así que no hay ventana de conflicto entre el documento que se envía y el que vuelve.

## Límites deliberados

Son decisiones de alcance, no defectos pendientes:

* **Formatos:** `DocumentFormat` es una unión cerrada (`apa7 | ieee | ieee830`). Cada formato tiene reglas propias en el generador de Word y en el Canvas; abrirlo a configuración externa exige antes extraer esas reglas a datos.
* **Archivos externos:** un `.docx` sin estado embebido se reconstruye con el perfil de la app; no se parchea su OOXML original. Se recuperan contenido, estructura, formato en línea, página y pie; no estilos propios, columnas, campos ni notas al pie reales.
* **Encabezados y pies especiales:** el encabezado de APA/IEEE lo define el formato (número de página y, en el modo profesional, el running head), así que el texto del encabezado de un archivo externo no se importa. Solo se importa el pie por defecto; los pies de primera página o de páginas pares no están en el modelo.
* **OOXML arbitrario:** no hay un bloque de escape. Cualquier XML que el modelo escribiera podría invalidar el archivo sin que ningún validador de esquema lo detecte aquí.
* **Vista renderizada:** no hay una herramienta de página renderizada para la IA porque requiere un convertidor externo (p. ej. LibreOffice) que el proyecto no incluye. Las páginas que ve la IA son estimaciones calibradas, y la paginación del Canvas también.
* **Dos intérpretes:** el Canvas y Word comparten gramática y modelos (inline, listas, tablas, página), pero siguen siendo dos intérpretes del mismo JSON. Un tipo de bloque nuevo hay que implementarlo en ambos.
