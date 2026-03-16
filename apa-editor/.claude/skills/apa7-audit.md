---
name: apa7-audit
description: Audita el cumplimiento APA 7 del documento abierto en el canvas y genera un reporte de problemas
user-invocable: true
---

Realiza una auditoría completa de cumplimiento APA 7 del documento actualmente cargado en el canvas del Editor WORD (c:\Users\juanu\Downloads\Editor_WORD).

## Qué revisar

### En referencias (bloques tipo Reference):
- Formato de autor: Apellido, I. I. — máximo 20 autores, si hay más de 20: primeros 19 + `…` + último
- Rango de páginas con en-dash (`–`) no guion (`-`)
- DOI en formato `https://doi.org/xxx`, nunca `doi:xxx` ni sin prefijo
- Sin "Retrieved from" antes de URLs (APA 7 lo eliminó)
- Sin lugar de publicación (APA 7 lo eliminó)
- Publisher omitido si es igual al autor
- Publisher omitido para fuentes tipo web (InternetSite)
- Edición en formato `(3.ª ed.)` o `(3rd ed.)` después del título
- Título de artículo/libro en sentence case (solo primera palabra y nombres propios en mayúscula)
- Nombre de revista en title case + itálica
- Volumen itálico, número NO itálico: *Revista, 12*(3)

### En citas en texto:
- 1 autor: (Apellido, año)
- 2 autores: (Apellido & Apellido, año)
- 3+ autores: (Primer apellido et al., año)
- Citas narrativas: Apellido (año)
- Sin "p." en paráfrasis (citas indirectas) — solo las citas directas (entre comillas) requieren `p. XX`
- Citas directas largas (≥40 palabras): bloque sangrado 0.5in, sin comillas, con `(Autor, año, p. XX)` al final fuera de la puntuación
- Mismo autor y mismo año: sufijos `a`, `b`, `c` en el año — ej. `(García, 2020a)`
- Fuentes secundarias: `(como se citó en Autor, año)` — solo citar la fuente secundaria en la lista de referencias

### En referencias (adicional):
- Mismo autor y mismo año: ordenar cronológicamente y añadir sufijos `a`, `b`, `c` al año
- Sin autor: alfabetizar por título (ignorar artículos "El", "La", "The")
- Fechas específicas (periódicos, blogs, posts): formato `Año, Mes Día` — ej. `2023, marzo 15`
- Número de páginas del artículo NO va en la referencia (solo en la cita directa del texto)

### En formato general del documento:
- Doble espaciado en todo el documento
- Sangría de primera línea 0.5in en párrafos de cuerpo
- Sangría francesa 0.5in en referencias
- Márgenes de 1in en todos los lados
- Fuente Times New Roman 12pt
- Número de página en esquina superior derecha
- Título en encabezado (running head) — APA 7 solo lo exige para manuscripts, no para papers de estudiantes
- Un solo espacio después de punto final (APA 7 cambió de dos a uno)
- Números menores a 10 en letras, 10 en adelante en cifras (excepciones: estadísticas, medidas, antes de unidades)
- Abstract/Resumen: encabezado Level 1 (negrita, centrado), 150–250 palabras, sin sangría en primera línea
- Palabras clave: `*Palabras clave:*` en itálica, términos en minúscula separados por comas, al final del abstract
- Citas directas cortas (<40 palabras): entre comillas dobles, no itálicas

## Cómo ejecutarlo

1. Lee los archivos relevantes del proyecto para entender la estructura actual
2. Revisa `src/lib/docxGenerator.ts` — funciones `buildReferenceRuns`, `buildReferencePlainText`
3. Revisa `src/app/page.tsx` — renderizado del canvas
4. Identifica cada violación con: qué regla APA 7, dónde en el código (archivo:línea), ejemplo actual vs. correcto

## Output esperado

Genera una tabla markdown con:
| # | Regla APA 7 | Problema actual | Corrección |
|---|-------------|-----------------|------------|

Luego pregunta al usuario si quiere que corrijas alguno de los puntos encontrados.
