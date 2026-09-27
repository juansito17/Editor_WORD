import { describe, expect, it } from 'vitest';
import { getCitationStyleProfile, normalizeCitationStyle } from '../src/lib/citationStyle';
import { applyIeeeReferenceNumbering, auditIeeeReferenceConsistency, collectIeeeCitationNumbers, normalizeIeeeCitationText, correctIeeeInTextCitations } from '../src/lib/ieeeReferences';
import { getAvailableToolDeclarations } from '../src/lib/chat-edit/plannerToolDeclarations';
import { buildTextToolDescriptions } from '../src/lib/chat-edit/textModeToolCalls';
import { buildMainEditorPrompt, buildPlanningPrompt } from '../src/lib/prompts';

describe('citation style profiles', () => {
  it('normaliza estilos desconocidos a APA 7', () => {
    expect(normalizeCitationStyle('ieee')).toBe('ieee');
    expect(normalizeCitationStyle('apa7')).toBe('apa7');
    expect(normalizeCitationStyle('mla')).toBe('apa7');
    expect(getCitationStyleProfile('ieee').referenceHeading).toBe('encabezado bibliográfico declarado por el modelo');
  });

  it('detecta citas IEEE en orden de primera aparicion', () => {
    const blocks = [
      { type: 'Paragraph', text: 'Primero se cita [2] y luego un rango [4-5].' },
      { type: 'Paragraph', text: 'La cita repetida [2] no duplica el orden.' },
    ];

    expect(collectIeeeCitationNumbers(blocks)).toEqual([2, 4, 5]);
  });

  it('normaliza listas y rangos IEEE segun reglas de citas multiples', () => {
    expect(normalizeIeeeCitationText('Resultados [3, 1, 2, 2] y soporte [7-5].')).toBe(
      'Resultados [1], [2], [3] y soporte [5], [6], [7].',
    );
    expect(normalizeIeeeCitationText('Contraste [1, 3, 4, 6].')).toBe('Contraste [1], [3], [4], [6].');
  });

  it('numera referencias IEEE y conserva referencias no citadas al final', () => {
    const blocks = [
      { type: 'Paragraph', text: 'Texto con cita [2].', metadata: { documentPresentation: { numbering: { reference: 'auto' } } } },
      { type: 'Reference', text: '[2] B. Autor, "Segundo," 2024.', metadata: { title: 'Segundo' } },
      { type: 'Reference', text: 'Referencia sin cita.', metadata: { title: 'Sin cita' } },
    ];

    const result = applyIeeeReferenceNumbering(blocks, 'ieee');

    expect(result[1].text).toBe('[1] B. Autor, "Segundo," 2024.');
    expect(result[1].metadata.ieeeNumber).toBe(1);
    expect(result[2].text).toBe('[2] Referencia sin cita.');
    expect(result[2].metadata.ieeeNumber).toBe(2);
  });

  it('audita consistencia IEEE entre citas numericas y lista de referencias', () => {
    const blocks = [
      { type: 'Paragraph', text: 'Primera fuente [1], cita sin referencia [3] y rango [1]-[2].' },
      { type: 'Reference', text: '[1] A. Author, "Title," Journal, 2024.' },
      { type: 'Reference', text: '[2] B. Author, "Other," Conference, 2023.' },
      { type: 'Reference', text: '[2] B. Duplicate, "Duplicate," 2022.' },
      { type: 'Reference', text: '[4] C. Unused, "Unused," 2021.' },
    ];

    expect(auditIeeeReferenceConsistency(blocks)).toMatchObject({
      citedNumbers: [1, 3, 2],
      referenceNumbers: [1, 2, 2, 4],
      missingReferences: [3],
      uncitedReferences: [4],
      duplicateReferenceNumbers: [2],
      referencesInNumericOrder: true,
    });
  });

  it('detecta referencias IEEE fuera de orden numerico', () => {
    const audit = auditIeeeReferenceConsistency([
      { type: 'Paragraph', text: 'Texto [2], luego [1].' },
      { type: 'Reference', text: '[2] B. Author, "Second," 2024.' },
      { type: 'Reference', text: '[1] A. Author, "First," 2023.' },
    ]);

    expect(audit.referencesInNumericOrder).toBe(false);
  });

  it('mantiene todas las herramientas y skills disponibles en IEEE para que el modelo decida', () => {
    const tools = getAvailableToolDeclarations({ citationStyle: 'ieee' });
    const names = tools.map(tool => tool.name);
    const correctReferences = tools.find(tool => tool.name === 'correct_references');
    const correctCitations = tools.find(tool => tool.name === 'correct_in_text_citations');
    const verifyReference = tools.find(tool => tool.name === 'verify_reference_content_APA7');

    expect(names).toContain('enforce_parenthetical_citations');
    expect(names).toContain('skill_Especialista_APA7');
    expect(names).toContain('skill_Gestor_de_Referencias_Especializadas');
    expect(names).toContain('skill_Especialista_IEEE');
    expect(correctReferences?.description).toContain('IEEE');
    expect(correctReferences?.description).toContain('encabezado bibliográfico');
    expect(correctReferences?.description).not.toContain('APA 7');
    expect(correctCitations?.description).toContain('[n]');
    expect(verifyReference?.description).toContain('nombre interno conserva APA7 por compatibilidad');
  });

  it('mantiene las skills cruzadas en el planificador IEEE para que el modelo elija', () => {
    const prompt = buildPlanningPrompt(
      'Revisa el documento.',
      'Documento',
      '', '', [], [], undefined, undefined, false,
      [{
        metadata: {
          name: 'Especialista_APA7',
          description: 'Revisa decisiones editoriales y bibliográficas complejas.',
          plannerHints: 'Úsala cuando una tarea IEEE pueda beneficiarse de la revisión editorial cruzada.',
        },
        body: '',
        path: 'Especialista_APA7.md',
      }],
      'ieee',
    );

    expect(prompt).toContain('Especialista_APA7');
    expect(prompt).toContain('Úsala cuando una tarea IEEE pueda beneficiarse de la revisión editorial cruzada.');
  });

  it('adapta el manual de herramientas de modo texto al estilo IEEE', () => {
    const tools = getAvailableToolDeclarations({ citationStyle: 'ieee' });
    const textModePrompt = buildTextToolDescriptions(tools, 'ieee');

    expect(textModePrompt).toContain('Estilo bibliografico activo: IEEE');
    expect(textModePrompt).toContain('citas numericas [n]');
    expect(textModePrompt).toContain('calcula el orden por primera aparicion');
    expect(textModePrompt).toContain('El runtime solo aplica esa secuencia');
    expect(textModePrompt).not.toContain('normas APA');
    expect(textModePrompt).not.toContain('ordenar alfabeticamente la bibliografia');
  });

  it('construye un contrato IEEE nativo sin heredar el manual estático APA', () => {
    const prompt = buildMainEditorPrompt({
      webContext: 'Fuente verificada con URL.',
      verifyContext: '',
      doiContext: '',
      skillContext: '',
      longFormContext: '',
      longFormDraftContext: '',
      intentMessage: 'Corrige las referencias.',
      effectiveMessage: 'Corrige las referencias.',
      hasDocument: true,
      sectionInfo: null,
      editScope: 'references',
      blocksJson: null,
      blocks: [{ type: 'Paragraph', text: 'Texto [1].' }, { type: 'Reference', text: '[1] A. Author, "Title," 2024.' }],
      agentRole: 'editor',
      singleLoopMode: true,
      citationStyle: 'ieee',
    });

    expect(prompt).toContain('Estilo bibliográfico activo: IEEE');
    expect(prompt).toContain('ESTILO BIBLIOGRAFICO ACTIVO: IEEE');
    expect(prompt).toContain('Este contrato IEEE es la única fuente de reglas bibliográficas');
    expect(prompt).toContain('REGLAS DE BLOQUES IEEE — CONTRATO AUTORITATIVO MODELO → INTÉRPRETE');
    expect(prompt).toContain('El JSON del modelo es la fuente de verdad');
    expect(prompt).toContain('metadata.documentPresentation.layout.columns');
    expect(prompt).toContain('typography.fontFamily');
    expect(prompt).toContain('typography.fontSizePt');
    expect(prompt).toContain('typography.lineHeight');
    expect(prompt).toContain('word.columns');
    expect(prompt).toContain('IEEE no implica automáticamente dos columnas');
    expect(prompt).not.toContain('"columns":2');
    expect(prompt).toContain('declara su encabezado literal con type:"ReferenceHeading"');
    expect(prompt).toContain('citas [n]');
    expect(prompt).toContain('correct_references**: corregir SOLO referencias existentes al formato IEEE numerado');
    expect(prompt).toContain('referencia explícitamente declarada y coherente');
    expect(prompt).not.toContain('Reglas de bloques APA 7:');
    expect(prompt).not.toContain('REGLAS CRÍTICAS para referencias (APA 7)');
    expect(prompt).not.toContain('APASeventhEdition.xsl');
    expect(prompt).not.toContain('ORDEN ALFABÉTICO:');
    expect(prompt).not.toContain('Citas intratextuales por defecto: formato parentético');
    expect(prompt).not.toContain('FORMATO APA 7 de referencias existentes');
    expect(prompt).not.toContain('bloque Reference APA 7');
  });

  it('deja al modelo elegir citas APA narrativas o parentéticas y mantiene contratos separados', () => {
    const base = {
      webContext: '', verifyContext: '', doiContext: '', skillContext: '',
      longFormContext: '', longFormDraftContext: '',
      intentMessage: 'Revisa únicamente las citas.',
      effectiveMessage: 'Revisa únicamente las citas.',
      hasDocument: true, sectionInfo: null, editScope: 'full' as const,
      blocksJson: null,
      blocks: [{ type: 'Paragraph', text: 'La evidencia disponible requiere revisión.' }],
      agentRole: 'editor', singleLoopMode: true,
    };

    // Construir ambos en el mismo proceso cubre también que la caché no mezcle estilos.
    const ieee = buildMainEditorPrompt({ ...base, citationStyle: 'ieee' });
    const apa = buildMainEditorPrompt({ ...base, citationStyle: 'apa7' });

    expect(apa).toContain('Reglas de bloques APA 7:');
    expect(apa).toContain('El modelo decide si cada cita autor-fecha es narrativa, parentética o combinada');
    expect(apa).toContain('El modelo elige y escribe literalmente la forma narrativa, parentética o combinada');
    expect(apa).toContain('metadata.documentPresentation.layout.columns');
    expect(apa).toContain('typography.fontFamily');
    expect(apa).toContain('typography.fontSizePt');
    expect(apa).toContain('typography.lineHeight');
    expect(apa).toContain('metadata.documentPresentation.word.columns');
    expect(apa).not.toContain('Citas intratextuales por defecto: formato parentético');
    expect(apa).not.toContain('REGLAS DE BLOQUES IEEE — CONTRATO AUTORITATIVO MODELO → INTÉRPRETE');
    expect(ieee).toContain('REGLAS DE BLOQUES IEEE — CONTRATO AUTORITATIVO MODELO → INTÉRPRETE');
    expect(ieee).not.toContain('Reglas de bloques APA 7:');

    const ieeeClaude = buildMainEditorPrompt({ ...base, citationStyle: 'ieee', promptVariant: 'claude' });
    expect(ieeeClaude).toContain('<output_format>');
    expect(ieeeClaude).toContain('</output_format>');
  });

  it('deja al modelo decidir la estructura y preserva la intención del usuario', () => {
    const prompt = buildMainEditorPrompt({
      webContext: '', verifyContext: '', doiContext: '', skillContext: '',
      longFormContext: '', longFormDraftContext: '',
      intentMessage: 'Corrige únicamente una palabra pegada.',
      effectiveMessage: 'Corrige únicamente una palabra pegada.',
      hasDocument: true, sectionInfo: null, editScope: 'full', blocksJson: null,
      blocks: [{ type: 'Paragraph', text: 'Contenido original.' }], agentRole: 'editor',
      singleLoopMode: true, citationStyle: 'apa7',
    });

    expect(prompt).toContain('CONTRATO DE AUTONOMÍA Y PRESERVACIÓN');
    expect(prompt).toContain('no una orden de inventar, eliminar o reordenar contenido');
    expect(prompt).toContain('Conserva texto, metadatos, comentarios, imágenes y bloques semánticos existentes');
    expect(prompt).toContain('no conviertas una tarea de contenido en una reestructuración total');
  });

  it('adapta la creación desde lienzo al estilo activo sin imponer APA', async () => {
    const { buildDocumentPromptContext } = await import('../src/lib/prompts');
    const ieee = buildDocumentPromptContext({
      hasDocument: false, documentCreationRequested: true, sectionInfo: null,
      editScope: 'full', blocksJson: null, citationStyle: 'ieee',
    });
    expect(ieee).toContain('IEEE');
    expect(ieee).toContain('no impone contenido, secciones ni decisiones');
    expect(ieee).not.toContain('estructura APA 7 completa');

    const apa = buildDocumentPromptContext({
      hasDocument: false, documentCreationRequested: true, sectionInfo: null,
      editScope: 'full', blocksJson: null, citationStyle: 'apa7',
    });
    expect(apa).toContain('SRS IEEE 830 o ISO/IEC/IEEE 29148');
    expect(apa).toContain('aunque el estilo bibliográfico activo sea APA 7');
    expect(apa).toContain('No añadas una plantilla SRS si no fue solicitada');
  });

  it('mantiene la guía semántica de portada sin forzarla en el prompt estático', () => {
    const prompt = buildMainEditorPrompt({
      webContext: '', verifyContext: '', doiContext: '', skillContext: '',
      longFormContext: '', longFormDraftContext: '',
      intentMessage: 'Escribe una nota breve.', effectiveMessage: 'Escribe una nota breve.',
      hasDocument: false, documentCreationRequested: true, sectionInfo: null,
      editScope: 'full', blocksJson: null, agentRole: 'writer', citationStyle: 'apa7',
    });

    expect(prompt).toContain('úsalo cuando el documento o la petición requiera una portada académica');
    expect(prompt).not.toContain('TitlePage: OBLIGATORIO para la portada de cualquier documento nuevo');
    expect(prompt).not.toContain('SIEMPRE inicia con un bloque TitlePage');
    expect(prompt).toContain('no conviertas un Heading1 o Paragraph en portada');
  });

  it('aplica normalizacion local de citas IEEE en una lista de bloques', () => {
    const blocks = [
      { type: 'Paragraph', text: 'Resultados [3, 1, 2, 2].' },
      { type: 'Reference', text: '[1] Ref 1.' },
      { type: 'Paragraph', text: 'Sin cambios en esta cita [4].' },
      { type: 'Table', text: 'Tabla', metadata: { note: 'Notas [3, 2, 1]' } }
    ];

    const result = correctIeeeInTextCitations(blocks);

    expect(result.modifiedBlocks).toBe(2);
    expect(result.modifiedCitations).toBe(2);
    expect(result.blocks[0].text).toBe('Resultados [1], [2], [3].');
    expect(result.blocks[2].text).toBe('Sin cambios en esta cita [4].');
    expect(result.blocks[3].metadata.note).toBe('Notas [1], [2], [3]');
  });
});
