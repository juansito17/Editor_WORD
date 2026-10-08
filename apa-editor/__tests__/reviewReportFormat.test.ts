import { describe, expect, it } from 'vitest';
import { formatReviewReportForChat } from '@/lib/chat-edit/responseFormatting';

describe('formatReviewReportForChat', () => {
  it('normalizes newlines, trims the response, and collapses excessive blanks', () => {
    const input = '  Intro\r\n\r\n\r\nDetalle\r\n  ';

    expect(formatReviewReportForChat(input)).toBe('Intro\n\nDetalle');
  });

  it('leaves review prose unchanged instead of applying content heuristics', () => {
    const input = [
      '1. DATOS (PORTADA)',
      'Etiqueta:',
      'Falta razon social.',
      'Estado. ---',
      '###2. TITULOEtiqueta:',
    ].join('\n');

    expect(formatReviewReportForChat(input)).toBe(input);
  });

  it('does not convert tab-separated content into markdown tables', () => {
    const input = [
      'RESUMEN DE HALLAZGOS PRINCIPALES',
      'N.\u00ba\tClase\tZona\tDetalle',
      '1\tA\tPrimera\tDetalle uno',
      '2\tB\tSegunda\tDetalle dos',
    ].join('\n');

    expect(formatReviewReportForChat(input)).toBe(input);
  });

  it('repairs malformed pipe tables using only table structure', () => {
    const input = [
      'Lo que NO cumple APA 7',
      '|',
      '',
      '| Problema | Ubicacion |',
      '|',
      '',
      '--- | --- | --- |',
      '',
      '|',
      '',
      '1 | Horas con espacio extra tras los dos puntos | Encabezados 2 y 3 |',
      '',
      '|',
      '',
      '2 | Encabezados numerados | Bloques 4,6,13,20 |',
      '',
      'Lo que SI cumple',
      'La jerarquia de encabezados es correcta.',
    ].join('\n');

    expect(formatReviewReportForChat(input)).toBe([
      'Lo que NO cumple APA 7',
      '',
      '| N.\u00ba | Problema | Ubicacion |',
      '| --- | --- | --- |',
      '| 1 | Horas con espacio extra tras los dos puntos | Encabezados 2 y 3 |',
      '| 2 | Encabezados numerados | Bloques 4,6,13,20 |',
      '',
      'Lo que SI cumple',
      'La jerarquia de encabezados es correcta.',
    ].join('\n'));
  });

  it('repairs inline markdown table rows separated by doubled pipes', () => {
    const input = 'Antes\nA | B || 1 | 2\nDespues';

    expect(formatReviewReportForChat(input)).toBe([
      'Antes',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      'Despues',
    ].join('\n'));
  });
});
