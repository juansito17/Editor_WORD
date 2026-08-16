import { describe, expect, it } from 'vitest';
import { applyApaReferenceYearSuffixes, normalizeApaLayoutBlocks, validateFormatting } from '../src/lib/formatValidation';
import { applyIeeeReferenceNumbering, formatIeeeReferenceText, normalizeIeeeCitationText } from '../src/lib/ieeeReferences';

describe('deterministic APA/IEEE normalization', () => {
  it('renumbers IEEE references and body/table citations from the same map', () => {
    const blocks = [
      { type: 'Paragraph', text: 'El método fue validado [2].' },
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

  it('uses individual IEEE citations, never compact ranges', () => {
    expect(normalizeIeeeCitationText('Véanse [1]-[3] y [5, 4].')).toBe('Véanse [1], [2], [3] y [4], [5].');
  });

  it('converts an unambiguous author-date citation to IEEE', () => {
    const normalized = applyIeeeReferenceNumbering([
      { type: 'Paragraph', text: 'La evidencia coincide con (Smith, 2023).' },
      { type: 'Reference', text: '[1] J. Smith, "Evidence," 2023.', metadata: { ieeeNumber: 1, author: 'Smith, J.', year: '2023', title: 'Evidence' } },
    ], 'ieee');
    expect(normalized[0].text).toBe('La evidencia coincide con [1].');
  });

  it('formats structured IEEE journal references deterministically', () => {
    expect(formatIeeeReferenceText({ metadata: {
      author: 'Smith, J.',
      title: 'A useful paper',
      type: 'JournalArticle',
      journal: 'Journal of Tests',
      volume: '12',
      issue: '3',
      pages: '10-20',
      year: '2024',
    } }, 4)).toBe('[4] J. Smith, "A useful paper,", Journal of Tests, vol. 12, no. 3, pp. 10-20, 2024.');
  });

  it('adds APA same-author/year suffixes to references', () => {
    const normalized = applyApaReferenceYearSuffixes([
      { type: 'Reference', text: 'Smith, J. (2023). Zeta.', metadata: { author: 'Smith, J.', year: '2023', title: 'Zeta' } },
      { type: 'Reference', text: 'Smith, J. (2023). Alpha.', metadata: { author: 'Smith, J.', year: '2023', title: 'Alpha' } },
    ]);
    expect(normalized[0].metadata.year).toBe('2023b');
    expect(normalized[1].metadata.year).toBe('2023a');
    expect(normalized[0].text).toContain('(2023b)');
    expect(normalized[1].text).toContain('(2023a)');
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

  it('requires a running head in professional APA mode', () => {
    const result = validateFormatting([
      { type: 'TitlePage', metadata: { title: 'Paper' } },
      { type: 'Paragraph', text: 'Body.' },
    ], { citationStyle: 'apa7', apaPaperType: 'professional' });
    expect(result.issues.some(issue => issue.code === 'APA_RUNNING_HEAD_MISSING')).toBe(true);
  });

  it('marks APA template placeholders and suppresses the redundant introduction heading', () => {
    const blocks = [
      { type: 'TitlePage', metadata: { title: 'Trabajo' } },
      { type: 'Abstract', text: '[Escribe aquí un resumen de entre 150 y 250 palabras.]' },
      { type: 'Heading1', text: 'Introducción' },
      { type: 'Paragraph', text: '[Material provisional de esta sección y sus datos aún no están completos.]' },
    ];

    const normalized = normalizeApaLayoutBlocks(blocks, 'apa7');
    expect(normalized[2].__apaSuppressed).toBe(true);

    const validation = validateFormatting(normalized, { citationStyle: 'apa7', apaPaperType: 'student' });
    expect(validation.status).toBe('with-warnings');
    expect(validation.issues.some(issue => issue.code === 'APA_PLACEHOLDER_CONTENT')).toBe(true);
    expect(validation.issues.some(issue => issue.code === 'APA_INTRODUCTION_HEADING_REDUNDANT')).toBe(false);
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
