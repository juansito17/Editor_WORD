import { describe, expect, it } from 'vitest';

import { buildAnalysisDocument, normalizeDocumentAnalysis } from '../src/lib/documentAnalysis';

describe('análisis inteligente del documento', () => {
  it('numera los bloques, omite vacíos y recorta textos largos', () => {
    const text = buildAnalysisDocument([
      { index: 0, type: 'Heading1', text: 'Introducción' },
      { index: 1, type: 'Paragraph', text: '   ' },
      { index: 2, type: 'Paragraph', text: 'a'.repeat(2000) },
    ]);

    expect(text).toContain('[0] (Heading1) Introducción');
    expect(text).not.toContain('[1]');
    expect(text).toContain('[2] (Paragraph) ');
    expect(text.endsWith('…')).toBe(true);
  });

  it('normaliza severidades, categorías, índices y ordena por gravedad', () => {
    const analysis = normalizeDocumentAnalysis({
      score: 140,
      verdict: 'Buen borrador',
      strengths: ['Estructura clara', 42],
      findings: [
        { severity: 'suggestion', category: 'Redacción', title: 'Frase larga', detail: 'Cuesta leerla.', blockIndices: [2] },
        { severity: 'CRITICAL', category: 'citas', title: 'Cita huérfana', suggestion: 'Agrega la referencia.', blockIndices: [1, 99, 'x'] },
        { severity: 'warning', title: '', detail: 'sin título' },
        null,
      ],
    }, new Set([0, 1, 2]));

    expect(analysis.score).toBe(100);
    expect(analysis.strengths).toEqual(['Estructura clara']);
    expect(analysis.findings.map(finding => finding.title)).toEqual(['Cita huérfana', 'Hallazgo', 'Frase larga']);
    expect(analysis.findings[0]).toMatchObject({ severity: 'critical', category: 'citas', blockIndices: [1] });
    expect(analysis.findings[2]).toMatchObject({ severity: 'suggestion', category: 'redaccion' });
  });

  it('tolera respuestas vacías o mal formadas', () => {
    expect(normalizeDocumentAnalysis(null, new Set())).toEqual({ score: 0, verdict: '', summary: '', strengths: [], findings: [] });
  });
});
