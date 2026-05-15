# APA 7 Coverage Checklist

Este documento mapea la cobertura real del editor frente a normas APA 7 relevantes para el producto. No reemplaza el manual APA 7 completo; sirve como matriz técnica de implementación y pruebas.

## Estados

- [x] Cubierto en código y con pruebas automatizadas
- [~] Cubierto parcialmente o dependiente de interpretación por IA
- [ ] No cubierto de forma explícita

## Estructura y Flujo

| Área APA 7 | Estado | Implementación | Pruebas / Evidencia | Notas |
| --- | --- | --- | --- | --- |
| Separación de bloques desde texto libre | [~] | src/app/api/format-apa/route.ts | __tests__/formatApaRoute.test.ts | Depende de IA, pero ahora se sanea y normaliza antes de exportar. |
| Validación de tipos de bloque permitidos | [x] | src/app/api/format-apa/route.ts | __tests__/formatApaRoute.test.ts | Tipos desconocidos se reconducen a Paragraph o Table según patrón. |
| Listas detectadas y separadas en bloques individuales | [x] | src/app/api/format-apa/route.ts, src/lib/docxGenerator.ts | __tests__/formatApaRoute.test.ts, __tests__/docx.test.ts | Soporta listas inline y render con viñeta en DOCX. |
| Tablas detectadas desde Markdown | [x] | src/app/api/format-apa/route.ts, src/lib/docxGenerator.ts | __tests__/formatApaRoute.test.ts, __tests__/docx.test.ts | Convierte tablas Markdown a tabla Word. |
| Figuras con título y nota | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Soporta base64 para imagen embebida. |

## Formato del Documento

| Área APA 7 | Estado | Implementación | Pruebas / Evidencia | Notas |
| --- | --- | --- | --- | --- |
| Márgenes de 1 pulgada | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Se configura a nivel de sección DOCX. |
| Interlineado doble global | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Aplicado en párrafos, referencias, tablas y portada. |
| Numeración de páginas | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Encabezado con número de página. |
| Portada estudiantil básica | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Título, autor, afiliación, curso, instructor y fecha. |
| Running head profesional | [ ] | No implementado | N/A | No existe lógica diferenciada para trabajo profesional. |
| Author note / nota del autor | [ ] | No implementado | N/A | No existe bloque ni render específico. |

## Encabezados y Párrafos

| Área APA 7 | Estado | Implementación | Pruebas / Evidencia | Notas |
| --- | --- | --- | --- | --- |
| Heading 1 centrado y en negrita | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Soportado en render y preview. |
| Heading 2 alineado a la izquierda y en negrita | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Soportado en render. |
| Heading 3 en negrita cursiva | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Soportado en render. |
| Heading 4 inline con sangría | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Continuación en misma línea con soporte de citas. |
| Heading 5 inline con negrita cursiva | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Continuación en misma línea. |
| Párrafo con sangría de primera línea | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Aplicado por defecto a Paragraph. |
| Abstract sin sangría de primera línea | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Render con encabezado Abstract separado. |
| Block quote con sangría izquierda y sin primera línea | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | No aplica sangría adicional de primera línea. |

## Citas y Referencias

| Área APA 7 | Estado | Implementación | Pruebas / Evidencia | Notas |
| --- | --- | --- | --- | --- |
| Citas parentéticas básicas | [x] | src/lib/docxGenerator.ts, src/lib/citationCorrection.ts | __tests__/docx.test.ts, __tests__/citationCorrection.test.ts | Se convierten también a campos de cita Word. |
| Citas narrativas básicas | [x] | src/lib/docxGenerator.ts, src/lib/citationCorrection.ts | __tests__/docx.test.ts, __tests__/citationCorrection.test.ts | Soporta un autor, dos autores y et al. |
| Autores corporativos y acrónimos | [x] | src/lib/docxGenerator.ts, src/lib/citationCorrection.ts | __tests__/docx.test.ts | Incluye alias institucionales. |
| Apellidos compuestos | [x] | src/lib/docxGenerator.ts, src/lib/citationCorrection.ts | __tests__/docx.test.ts | Caso De la Cruz cubierto. |
| Orden alfabético de referencias | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Se reordena antes de exportar. |
| Sangría francesa en referencias | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts | Validada en XML DOCX. |
| Metadatos bibliográficos para Word | [x] | src/lib/docxGenerator.ts | __tests__/docx.test.ts, __tests__/apaRegressionFixtures.test.ts | Inyección en customXml para CITATION. |
| SourceType especializados de APASeventhEdition.xsl | [x] | src/lib/docxGenerator.ts, src/lib/prompts.ts, src/app/api/format-apa/route.ts, src/skills/*.md | __tests__/apaRegressionFixtures.test.ts, __tests__/promptEvidence.test.ts, __tests__/formatApaRoute.test.ts | Preserva y enseña tipos Word APA 7 como ConferenceProceedings, Patent, Case, ElectronicSource, Film y Art. |
| Corrección especializada de referencias con IA | [~] | src/lib/referenceAiTools.ts, src/app/api/format-apa/route.ts | __tests__/formatApaRoute.test.ts, __tests__/referenceAiTools.test.ts | Tiene fallback si la revisión falla. |
| Corrección especializada de citas con IA | [~] | src/lib/citationAiTools.ts, src/app/api/format-apa/route.ts | __tests__/formatApaRoute.test.ts, __tests__/citationAiTools.test.ts | Tiene fallback si la revisión falla. |

## Tipos de Referencia

| Tipo | Estado | Pruebas / Evidencia | Notas |
| --- | --- | --- | --- |
| Libro | [x] | __tests__/apaRegressionFixtures.test.ts | Cubierto. |
| Artículo de revista con DOI | [x] | __tests__/apaRegressionFixtures.test.ts | Cubierto. |
| Artículo de revista sin DOI | [x] | __tests__/apaRegressionFixtures.test.ts | Cubierto. |
| Sitio web con autor corporativo | [x] | __tests__/apaRegressionFixtures.test.ts | Cubierto. |
| Sitio web sin fecha | [x] | __tests__/apaRegressionFixtures.test.ts | Cubierto como n.d. |
| Reporte institucional | [x] | __tests__/apaRegressionFixtures.test.ts | Cubierto. |
| Capítulo de libro | [x] | __tests__/apaRegressionFixtures.test.ts | Se preserva como BookSection cuando llega por metadata; parser conserva editor/bookTitle en casos básicos. |
| Conferencia / actas | [x] | __tests__/apaRegressionFixtures.test.ts | Parser, render básico y XML Word como ConferenceProceedings. |
| Patente | [x] | __tests__/apaRegressionFixtures.test.ts | Parser, render básico y XML Word como Patent. |
| Caso legal / jurisprudencia | [x] | __tests__/apaRegressionFixtures.test.ts | Parser, render básico y XML Word como Case. |
| Dataset, software o repositorio | [x] | __tests__/apaRegressionFixtures.test.ts | Parser heurístico, render básico y XML Word como ElectronicSource. |
| Audiovisual / arte | [x] | __tests__/apaRegressionFixtures.test.ts | Parser, render básico y XML Word para Film, Art y campos asociados. |
| Tesis y legislación | [~] | __tests__/apaRegressionFixtures.test.ts | Tesis se modela como Report con campos especializados cuando son detectables; legislación compleja queda parcial. |

## Áreas No Cubiertas o Parciales

- [ ] Trabajos profesionales con running head diferenciado.
- [ ] Nota del autor.
- [ ] Apéndices con reglas propias APA.
- [ ] Notas al pie complejas y referencias cruzadas.
- [ ] Ecuaciones y formato matemático específico APA.
- [ ] Tablas y figuras con validación exhaustiva de todas las variantes del manual.
- [~] Legislación compleja y variaciones jurídicas fuera de Case/Report básico.
- [~] Clasificación semántica inicial cuando el texto de entrada es muy ambiguo o está muy mal estructurado.

## Recomendación de Endurecimiento

1. Añadir bloques explícitos para AuthorNote y Appendix si el producto los va a soportar.
2. Añadir fixtures reales de documentos completos con portada, abstract, headings, tablas y referencias mixtas.
3. Endurecer legislación local por país cuando el producto lo requiera.
4. Mantener esta matriz actualizada cada vez que se añada una regla o un tipo de referencia nuevo.

## Skills de Endurecimiento Incorporadas

- `Validador_de_Intencion_Actual`: reduce desvíos por follow-ups ambiguos (ej. "quita eso") y prioriza la intención del mensaje actual.
- `FactChecker_de_Afirmaciones`: audita afirmaciones factuales y clasifica evidencia/riesgo.
- `Gestor_de_Referencias_Especializadas`: normaliza referencias APA 7 para tesis, conferencia, dataset, software, audiovisual y legislación.
- `Consistency_Fact_Crosscheck`: detecta contradicciones entre narrativa, tablas, figuras, conclusiones y citas.
