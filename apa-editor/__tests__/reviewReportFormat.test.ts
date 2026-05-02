import { describe, expect, it } from 'vitest';
import { formatReviewReportForChat } from '../src/app/api/chat-edit/route';

describe('formatReviewReportForChat', () => {
  it('separates a glued report title from the introduction', () => {
    const input = 'INFORME DE REVISIÓN: DOCUMENTO URABÁGO vs. GUÍA DE FORMULACIÓN DE PROYECTOSA continuación se enumeran hallazgos.';
    expect(formatReviewReportForChat(input)).toBe(
      'INFORME DE REVISIÓN: DOCUMENTO URABÁGO vs. GUÍA DE FORMULACIÓN DE PROYECTOS\n\nA continuación se enumeran hallazgos.',
    );
  });

  it('turns plain numbered main sections into markdown headings', () => {
    expect(formatReviewReportForChat('1. DATOS (PORTADA)\nOmisión:\nFalta razón social.')).toBe(
      '### 1. DATOS (PORTADA)\n**Omisión:**\n\nFalta razón social.',
    );
  });

  it('separates labels glued to headings', () => {
    expect(formatReviewReportForChat('###2. OBJETIVOSOmisiones:\nNo incluye AR.')).toBe(
      '### 2. OBJETIVOS\n\n**Omisiones:**\n\nNo incluye AR.',
    );
  });

  it('removes glued horizontal separators after conformance marks', () => {
    expect(formatReviewReportForChat('Conforme. ✓---\n3. JUSTIFICACIÓN')).toBe(
      'Conforme. ✓\n\n### 3. JUSTIFICACIÓN',
    );
  });

  it('converts tab-separated summary rows into a markdown table', () => {
    const input = [
      'RESUMEN DE HALLAZGOS PRINCIPALES',
      'N.º\tTipo\tSección\tDescripción',
      '1\tOmisión\tPortada\tFalta la razón social',
      '2\tFormato\tTodo el documento\tAusencia de numeración',
    ].join('\n');

    expect(formatReviewReportForChat(input)).toBe([
      'RESUMEN DE HALLAZGOS PRINCIPALES',
      '| N.º | Tipo | Sección | Descripción |',
      '|---|---|---|---|',
      '| 1 | Omisión | Portada | Falta la razón social |',
      '| 2 | Formato | Todo el documento | Ausencia de numeración |',
    ].join('\n'));
  });

  it('repairs malformed pipe tables before formatting the review report', () => {
    const input = [
      'Lo que NO cumple APA 7',
      '|',
      '',
      '| Problema | Ubicación |',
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
      'Lo que SÍ cumple',
      'La jerarquía de encabezados es correcta.',
    ].join('\n');

    expect(formatReviewReportForChat(input)).toBe([
      'Lo que NO cumple APA 7',
      '',
      '| N.º | Problema | Ubicación |',
      '| --- | --- | --- |',
      '| 1 | Horas con espacio extra tras los dos puntos | Encabezados 2 y 3 |',
      '| 2 | Encabezados numerados | Bloques 4,6,13,20 |',
      '',
      'Lo que SÍ cumple',
      'La jerarquía de encabezados es correcta.',
    ].join('\n'));
  });
});
