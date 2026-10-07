import { describe, expect, it } from 'vitest';
import { applyApaReferenceYearSuffixes, normalizeApaLayoutBlocks, validateFormatting } from '../src/lib/formatValidation';
import {
  applyIeeeReferenceNumbering,
  collectIeeeCitationNumbers,
  correctIeeeInTextCitations,
  formatIeeeReferenceText,
  normalizeIeeeCitationText,
} from '../src/lib/ieeeReferences';
import { isReferenceSemanticBlock } from '../src/lib/semanticBlockType';

describe('deterministic APA/IEEE normalization', () => {
  it('renumbers IEEE references and body/table citations from the same map', () => {
    const blocks = [
      { type: 'Paragraph', text: 'El método fue validado [2].', metadata: { documentPresentation: { numbering: { reference: 'auto' } } } },
      { type: 'Table', text: '| Campo | Valor |', metadata: { note: 'Fuente: [2]-[3]' } },
      { type: 'Reference', text: '[1] A. Author, "First," 2020.', metadata: { ieeeNumber: 1, title: 'First' } },
      { type: 'Reference', text: '[2] B. Author, "Second," 2021.', metadata: { ieeeNumber: 2, title: 'Second' } },
      { type: 'Reference', text: '[3] C. Author, "Third," 2022.', metadata: { ieeeNumber: 3, title: 'Third' } },
    ];

    const normalized = applyIeeeReferenceNumbering(blocks, 'ieee');
    expect(normalized[0].text).toBe('El método fue validado [1].');
    expect(normalized[1].metadata.note).toBe('Fuente: [1], [2]');
    expect(normalized[2].text).toMatch(/^\[1\]/);
    expect(normalized[3].text).toMatch(/^\[2\]/);
    expect(normalized[4].text).toMatch(/^\[3\]/);
  });

  it('writes one bracket per citation and an en-dash range for three or more consecutive numbers', () => {
    expect(normalizeIeeeCitationText('Véanse [1]-[3] y [5, 4].')).toBe('Véanse [1]–[3] y [4], [5].');
  });

  it('leaves oversized IEEE ranges literal and bounded', () => {
    const text = 'No expandir [1-999999999] ni [1]-[999999999].';

    expect(normalizeIeeeCitationText(text)).toBe(text);
    expect(collectIeeeCitationNumbers([{ type: 'Paragraph', text }])).toEqual([]);
  });

  it('normalizes only declared citation spans and keeps their offsets and source IDs synchronized', () => {
    const result = correctIeeeInTextCitations([{
      type: 'Paragraph',
      text: 'A [3-1]; B [5]. Extra [8-9].',
      metadata: {
        presentation: {
          citations: [
            { text: '[3-1]', start: 2, sourceIds: ['range-source'] },
            { text: '[5]', start: 11, sourceIds: ['single-source'] },
          ],
        },
      },
    }]);

    expect(result.blocks[0].text).toBe('A [1]–[3]; B [5]. Extra [8-9].');
    expect(result.blocks[0].metadata.presentation.citations).toEqual([
      { text: '[1]–[3]', start: 2, sourceIds: ['range-source'] },
      { text: '[5]', start: 13, sourceIds: ['single-source'] },
    ]);
    expect(result.modifiedBlocks).toBe(1);
    expect(result.modifiedCitations).toBe(1);
  });

  it('treats an explicitly empty citation contract as an opt-out from regex normalization', () => {
    const blocks = [{
      type: 'Paragraph',
      text: 'Una matriz [3-1] que no es una cita declarada.',
      metadata: { presentation: { citations: [] } },
    }];

    expect(correctIeeeInTextCitations(blocks)).toEqual({
      blocks,
      modifiedBlocks: 0,
      modifiedCitations: 0,
    });
    expect(collectIeeeCitationNumbers(blocks)).toEqual([]);
  });

  it('renumbers visible IEEE literals and their explicit citation contract atomically', () => {
    const normalized = applyIeeeReferenceNumbering([
      {
        type: 'Paragraph',
        text: 'Prior [2], then [1]. Matrix [9-10].',
        metadata: {
          documentPresentation: { numbering: { reference: 'auto' } },
          presentation: {
            citations: [
              { text: '[2]', start: 6, sourceIds: ['source-b'] },
              { text: '[1]', start: 16, sourceIds: ['source-a'] },
            ],
          },
        },
      },
      { type: 'Reference', text: '[1] A. Author.', metadata: { sourceId: 'source-a' } },
      { type: 'Reference', text: '[2] B. Author.', metadata: { sourceId: 'source-b' } },
    ], 'ieee');

    expect(normalized[0].text).toBe('Prior [1], then [2]. Matrix [9-10].');
    expect(normalized[0].metadata.presentation.citations).toEqual([
      { text: '[1]', start: 6, sourceIds: ['source-b'] },
      { text: '[2]', start: 16, sourceIds: ['source-a'] },
    ]);
    expect(normalized[1]).toMatchObject({ text: '[1] B. Author.', metadata: { sourceId: 'source-b', ieeeNumber: 1 } });
    expect(normalized[2]).toMatchObject({ text: '[2] A. Author.', metadata: { sourceId: 'source-a', ieeeNumber: 2 } });
  });

  it('synchronizes a declared citation rendered from nested presentation metadata', () => {
    const normalized = applyIeeeReferenceNumbering([
      {
        type: 'Table',
        text: '| Metric | Value |',
        metadata: {
          documentPresentation: { numbering: { reference: 'auto' } },
          presentation: {
            caption: { text: 'Evidence [2]' },
            citations: [{ text: '[2]', sourceIds: ['source-b'] }],
          },
        },
      },
      { type: 'Reference', text: '[1] A. Author.', metadata: { sourceId: 'source-a' } },
      { type: 'Reference', text: '[2] B. Author.', metadata: { sourceId: 'source-b' } },
    ], 'ieee');

    expect(normalized[0].metadata.presentation.caption.text).toBe('Evidence [1]');
    expect(normalized[0].metadata.presentation.citations).toEqual([
      { text: '[1]', sourceIds: ['source-b'] },
    ]);
  });

  it('converts an unambiguous author-date citation to IEEE', () => {
    const normalized = applyIeeeReferenceNumbering([
      { type: 'Paragraph', text: 'La evidencia coincide con (Smith, 2023).', metadata: { documentPresentation: { numbering: { reference: 'auto' } } } },
      { type: 'Reference', text: '[1] J. Smith, "Evidence," 2023.', metadata: { ieeeNumber: 1, author: 'Smith, J.', year: '2023', title: 'Evidence' } },
    ], 'ieee');
    expect(normalized[0].text).toBe('La evidencia coincide con [1].');
  });

  it('preserves a model-declared IEEE reference literal in any language', () => {
    expect(formatIeeeReferenceText({ metadata: {
      presentation: {
        reference: {
          text: '[9] 田中 太郎『多言語の参考文献』第12巻第3号、10–20頁、2024年。',
        },
      },
    } }, 4)).toBe('[4] 田中 太郎『多言語の参考文献』第12巻第3号、10–20頁、2024年。');
  });

  it('synchronizes numbered model literals so Canvas and DOCX see the same IEEE reference', () => {
    const normalized = applyIeeeReferenceNumbering([
      { type: 'Paragraph', text: 'La evidencia está documentada [2].', metadata: { documentPresentation: { numbering: { reference: 'auto' } } } },
      {
        type: 'Reference',
        text: '',
        metadata: {
          ieeeNumber: 2,
          formattedText: '[2] Müller, A. Eine Quelle.',
          presentation: { reference: { text: '[2] Müller, A. Eine Quelle.' } },
        },
      },
    ], 'ieee');

    expect(normalized[1].text).toBe('[1] Müller, A. Eine Quelle.');
    expect(normalized[1].metadata.formattedText).toBe('[1] Müller, A. Eine Quelle.');
    expect(normalized[1].metadata.presentation.reference.text).toBe('[1] Müller, A. Eine Quelle.');
  });

  it('adds APA same-author/year suffixes to references', () => {
    const normalized = applyApaReferenceYearSuffixes([
      { type: 'Reference', text: 'Smith, J. (2023). Zeta.', metadata: { author: 'Smith, J.', year: '2023', title: 'Zeta', documentPresentation: { numbering: { referenceYearSuffix: 'auto' } } } },
      { type: 'Reference', text: 'Smith, J. (2023). Alpha.', metadata: { author: 'Smith, J.', year: '2023', title: 'Alpha' } },
    ]);
    expect(normalized[0].metadata.year).toBe('2023b');
    expect(normalized[1].metadata.year).toBe('2023a');
    expect(normalized[0].text).toContain('(2023b)');
    expect(normalized[1].text).toContain('(2023a)');
  });

  it('preserves IEEE numbers and APA year literals when automatic numbering is not declared', () => {
    const ieee = applyIeeeReferenceNumbering([
      { type: 'Paragraph', text: 'Modelo [2].' },
      { type: 'Reference', text: '[2] Fuente literal.', metadata: { ieeeNumber: 2 } },
    ], 'ieee');
    const apa = applyApaReferenceYearSuffixes([
      { type: 'Reference', text: 'Smith, J. (2023). A.', metadata: { author: 'Smith, J.', year: '2023', title: 'A' } },
      { type: 'Reference', text: 'Smith, J. (2023). B.', metadata: { author: 'Smith, J.', year: '2023', title: 'B' } },
    ]);

    expect(ieee[0].text).toBe('Modelo [2].');
    expect(ieee[1].text).toBe('[2] Fuente literal.');
    expect(apa.map(block => block.metadata.year)).toEqual(['2023', '2023']);
  });

  it('returns warnings without deleting incomplete or unmatched data', () => {
    const result = validateFormatting([
      { type: 'Paragraph', text: 'Resultado [4].' },
      { type: 'Reference', text: 'Fuente incompleta.' },
    ], { citationStyle: 'ieee' });
    expect(result.status).toBe('with-warnings');
    expect(result.issues.some(issue => issue.code === 'IEEE_MISSING_REFERENCE')).toBe(true);
    expect(result.issues.some(issue => issue.code === 'IEEE_REFERENCE_NUMBER_MISSING')).toBe(true);
  });

  it('validates explicit Unicode citation-source links without requiring ASCII IEEE brackets', () => {
    const result = validateFormatting([
      {
        type: 'Paragraph',
        text: 'تؤكد الدراسة 〔١〕 النتيجة.',
        metadata: { presentation: { citations: [{ text: '〔١〕', sourceIds: ['arabic-study'] }] } },
      },
      {
        type: 'Reference',
        metadata: {
          sourceId: 'arabic-study',
          formattedText: '〔١〕 أحمد علي، «مرجع يختاره النموذج»، ٢٠٢٦.',
        },
      },
    ], { citationStyle: 'ieee' });

    expect(result.issues.some(issue => issue.code === 'IEEE_REFERENCE_NUMBER_MISSING')).toBe(false);
    expect(result.issues.some(issue => issue.code === 'IEEE_CITATION_SOURCE_MISSING')).toBe(false);
    expect(result.issues.some(issue => issue.code === 'IEEE_AUTHOR_DATE_CITATION')).toBe(false);
  });

  it('preserves model-defined semantic blocks as a warning rather than an error', () => {
    const result = validateFormatting([
      { type: 'RequirementMatrix', text: 'RF-01: El sistema valida credenciales.', metadata: { rows: [{ id: 'RF-01' }] } },
    ], { citationStyle: 'apa7' });

    expect(result.status).toBe('with-warnings');
    expect(result.issues).toContainEqual(expect.objectContaining({
      code: 'CUSTOM_BLOCK_TYPE',
      severity: 'warning',
    }));
  });

  it('requires an explicit bibliographic role for custom semantic blocks', () => {
    expect(isReferenceSemanticBlock({
      type: 'RequirementMatrix',
      text: 'RF-01',
      metadata: { sourceType: 'integration' },
    })).toBe(false);
    expect(isReferenceSemanticBlock({
      type: 'LegalAuthority',
      text: 'Example v. Sample.',
      metadata: { role: 'reference', sourceType: 'Case' },
    })).toBe(true);
  });

  it('requires a running head in professional APA mode', () => {
    const result = validateFormatting([
      { type: 'TitlePage', metadata: { title: 'Paper' } },
      { type: 'Paragraph', text: 'Body.' },
    ], { citationStyle: 'apa7', apaPaperType: 'professional' });
    expect(result.issues.some(issue => issue.code === 'APA_RUNNING_HEAD_MISSING')).toBe(true);
  });

  it('audits the required student title-page metadata', () => {
    const result = validateFormatting([
      { type: 'TitlePage', metadata: { title: 'Paper', author: ['A. Author'] } },
      { type: 'Paragraph', text: 'Body.' },
    ], { citationStyle: 'apa7', apaPaperType: 'student' });

    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'APA_AFFILIATION_MISSING',
      'APA_COURSE_MISSING',
      'APA_INSTRUCTOR_MISSING',
      'APA_DATE_MISSING',
    ]));
    expect(result.issues.some(issue => issue.code === 'APA_TITLE_MISSING')).toBe(false);
    expect(result.issues.some(issue => issue.code === 'APA_AUTHOR_MISSING')).toBe(false);
  });

  it('does not require student-only fields for professional APA papers', () => {
    const result = validateFormatting([
      { type: 'TitlePage', metadata: { title: 'Paper', author: 'A. Author', institution: 'University', runningHead: 'PAPER' } },
      { type: 'Paragraph', text: 'Body.' },
    ], { citationStyle: 'apa7', apaPaperType: 'professional' });

    expect(result.issues).toEqual([]);
  });

  it('marks APA template placeholders and warns about a redundant introduction without suppressing it', () => {
    const blocks = [
      { type: 'TitlePage', metadata: { title: 'Trabajo' } },
      { type: 'Abstract', text: '[Escribe aquí un resumen de entre 150 y 250 palabras.]' },
      { type: 'Heading1', text: 'Introducción' },
      { type: 'Paragraph', text: '[Material provisional de esta sección y sus datos aún no están completos.]' },
    ];

    const normalized = normalizeApaLayoutBlocks(blocks, 'apa7');
    expect(normalized).toBe(blocks);

    const validation = validateFormatting(normalized, { citationStyle: 'apa7', apaPaperType: 'student' });
    expect(validation.status).toBe('with-warnings');
    expect(validation.issues.some(issue => issue.code === 'APA_PLACEHOLDER_CONTENT')).toBe(true);
    expect(validation.issues.some(issue => issue.code === 'APA_INTRODUCTION_HEADING_REDUNDANT')).toBe(true);
  });

  it('warns when an old APA document still contains an unnormalized introduction heading', () => {
    const validation = validateFormatting([
      { type: 'Heading1', text: 'Introducción' },
      { type: 'Paragraph', text: 'Contenido.' },
    ], { citationStyle: 'apa7' });

    expect(validation.issues.some(issue => issue.code === 'APA_INTRODUCTION_HEADING_REDUNDANT')).toBe(true);
  });

  it('preserves APA keywords while keeping the generic layout normalizer style-aware', () => {
    const normalized = normalizeApaLayoutBlocks([
      { type: 'Abstract', text: 'Resumen.', metadata: { label: 'Resumen', keywords: ['ciencia', 'datos'], keywordsLabel: 'Palabras clave:' } },
      { type: 'Keywords', text: 'ciencia, datos', metadata: {} },
    ], 'apa7');

    expect(normalized[0].metadata).toEqual({ label: 'Resumen', keywords: ['ciencia', 'datos'], keywordsLabel: 'Palabras clave:' });
    expect(normalized[1].__apaSuppressed).toBeUndefined();
    expect(normalizeApaLayoutBlocks([
      { type: 'Abstract', text: 'Abstract.', metadata: { keywords: ['systems'] } },
    ], 'ieee')[0].metadata.keywords).toEqual(['systems']);
  });
});
