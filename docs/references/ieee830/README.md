# Material de consulta IEEE 830 (SRS)

Esta carpeta guarda la plantilla que sirve de referencia visual y estructural del formato **IEEE 830 (SRS)** del editor. No forma parte de las dependencias de ejecución.

- `Formato_ieee830.docx`: plantilla de Especificación de Requisitos de Software del curso (español, A4).

La cobertura, los límites y las pruebas de cada elemento están en [`apa-editor/docs/ieee830-coverage-checklist.md`](../../../apa-editor/docs/ieee830-coverage-checklist.md).

## Cómo se traduce la plantilla a bloques

El esqueleto que inserta el editor («Crear plantilla SRS» o la herramienta `insert_srs_template`) lo genera `buildSrsSkeleton` en [`apa-editor/src/lib/srsTemplate.ts`](../../../apa-editor/src/lib/srsTemplate.ts). Cada elemento de la plantilla corresponde a un bloque con un `metadata.srsSection` estable:

| Plantilla | Bloque | `srsSection` |
| --- | --- | --- |
| Portada (título, «Proyecto:», «Revisión») | `TitlePage` | `cover` |
| Ficha del documento (fecha, revisión, autor, verificación) y firmas | `Heading1` sin numerar + `Table` + `Paragraph` + `Table` | `document-control`, `validation` |
| Contenido | `TableOfContents` | `table-of-contents` |
| 1 Introducción (1.1–1.6) | `Heading1`/`Heading2` (1.5 conserva la tabla de documentos del proyecto) | `introduction`, `purpose`, `scope`, `personnel`, `definitions`, `references`, `summary` |
| 2 Descripción general (2.1–2.6) | `Heading1`/`Heading2` | `general-description`, `product-perspective`, … |
| 3 Requisitos específicos (3.1 interfaces, 3.2 funcionales, 3.3 no funcionales, 3.4 otros) | `Heading1`–`Heading3` + `Table` por requisito (`srsRequirement`) | `specific-requirements`, `interfaces`, `functional-requirements`, `non-functional-requirements`, `other-requirements`, … |
| 4 Diseño del Proyecto | `Heading1`/`Heading2` | `project-design`, `dynamic-design`, `static-design`, `gui-design` |
| Lista de referencias (APA 7, sin numerar) | `ReferenceHeading` + `Reference` | `bibliography` |
| 5 ANEXOS | `Heading1` | `appendices` |

La lista exacta de ids está en `SRS_SECTIONS`; los títulos no llevan números escritos, porque la numeración (`1`, `1.1`, `1.1.1`) la calcula el sistema en el canvas y en Word.

## Maquetación reproducida

| Aspecto | Valor |
| --- | --- |
| Página | A4 (11906×16838 twips); márgenes 3 cm a izquierda y derecha, 2,5 cm arriba y abajo; cabecera y pie a 1,25 cm |
| Tipografía | Arial 10 pt, interlineado simple, texto negro |
| Títulos | Negrita, 16 / 14 / 13 pt (H1 / H2 / H3), numeración multinivel con sangría escalonada |
| Portada | Sin cabecera ni pie; título 15 pt gris, «Proyecto:» 11 pt gris, «Revisión» 11 pt azul marino `241A61` |
| Cabecera (desde la página 2) | Tabla de tres celdas con borde inferior: logo, título del documento y «Rev. x  Pág. N» |
| Pie | Texto a la derecha, 8 pt, azul marino, con borde superior |
| Tablas | Bordes finos, encabezado `E6E6E6` en negrita, columna de etiquetas `EAEAEA` sin negrita, casillas ☐/☒; dentro de un apartado numerado se sangran como su texto (703 twips bajo un Título 2) con el borde derecho en el margen |
| Logo | El «Logo» de ejemplo de la plantilla aparece en la cabecera y bajo una línea al pie de la portada mientras el documento no tenga su propio bloque `HeaderImage`, que lo sustituye en ambos sitios |

## Lo que no se reproduce

Las páginas de «Instrucciones» y el texto azul entre corchetes son guía para quien rellena la plantilla; el esqueleto los sustituye por marcadores `[Completar: …]`, que la validación avisa mientras sigan en el documento.
