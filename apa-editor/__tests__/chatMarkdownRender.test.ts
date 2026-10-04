import { describe, expect, it } from 'vitest';
import { normalizeChatMarkdown } from '../src/app/editor/AssistantSidebar';

describe('normalizeChatMarkdown', () => {
  it('adds the missing space after markdown heading markers', () => {
    expect(normalizeChatMarkdown('###1. DATOS (PORTADA)')).toBe('### 1. DATOS (PORTADA)');
  });

  it('moves a heading to its own markdown block when it is glued to prior text', () => {
    expect(normalizeChatMarkdown('texto final.###2. OBJETIVOS')).toBe('texto final.\n\n### 2. OBJETIVOS');
  });

  it('moves a spaced heading to its own markdown block when it is glued to prior text', () => {
    expect(normalizeChatMarkdown('suprimida### URLs agregadas')).toBe(
      'suprimida\n\n### URLs agregadas',
    );
  });

  it('separates finding labels glued to numbered headings', () => {
    expect(normalizeChatMarkdown('###2. OBJETIVOSOmisiones:')).toBe('### 2. OBJETIVOS\n\nOmisiones:');
  });

  it('separates labels glued after a sentence', () => {
    expect(normalizeChatMarkdown('No aparece la razon social.Formato/Jerarquia:')).toBe(
      'No aparece la razon social.\n\nFormato/Jerarquia:',
    );
  });

  it('does not change already valid markdown headings', () => {
    const input = '### 1. DATOS (PORTADA)\n\nOmisión:\n\nFalta la razón social.';
    expect(normalizeChatMarkdown(input)).toBe(input);
  });

  it('does not alter markdown tables', () => {
    const input = '| N.º | Tipo | Sección |\n|---|---|---|\n|1|Omisión|Portada|';
    expect(normalizeChatMarkdown(input)).toBe(input);
  });

  it('moves a table glued to preceding text onto its own markdown block', () => {
    expect(normalizeChatMarkdown('URLs agregadas| Referencia | URL agregada |\n|---|---|')).toBe(
      'URLs agregadas\n\n| Referencia | URL agregada |\n|---|---|',
    );
  });

  it('compacts markdown tables broken by blank lines', () => {
    expect(normalizeChatMarkdown('|\n\n| Problema | Ubicación |\n\n|\n\n---|----------|-----------|\n\n|\n\n1 | Texto | Bloque 1 |')).toBe(
      '| N.º | Problema | Ubicación |\n| --- | --- | --- |\n| 1 | Texto | Bloque 1 |',
    );
  });

  it('repairs assistant tables split by standalone pipes', () => {
    expect(normalizeChatMarkdown('|\n\n| Problema | Ubicación |\n|\n---|----------|-----------|\n|\n1 | Horas con espacio extra | Encabezados 2 y 3 |')).toBe(
      '| N.º | Problema | Ubicación |\n| --- | --- | --- |\n| 1 | Horas con espacio extra | Encabezados 2 y 3 |',
    );
  });

  it('repairs APA audit tables with orphan pipe rows around the table', () => {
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
      '| --- |',
      '',
      'Lo que SÍ cumple',
    ].join('\n');

    expect(normalizeChatMarkdown(input)).toBe([
      'Lo que NO cumple APA 7',
      '| N.º | Problema | Ubicación |',
      '| --- | --- | --- |',
      '| 1 | Horas con espacio extra tras los dos puntos | Encabezados 2 y 3 |',
      'Lo que SÍ cumple',
    ].join('\n'));
  });

  it('separates known summary section titles glued to the next sentence', () => {
    expect(normalizeChatMarkdown('Corrección de formato en citaEn el bloque')).toBe(
      'Corrección de formato en cita\n\nEn el bloque',
    );
  });

  it('separates glued bullet list items', () => {
    expect(normalizeChatMarkdown('Amarillasdeuraba — suprimida- CINTEL (2025) — suprimida- Rappi (s.f.) — suprimida')).toBe(
      'Amarillasdeuraba — suprimida\n- CINTEL (2025) — suprimida\n- Rappi (s.f.) — suprimida',
    );
  });

  it('does not convert alphabetic order markers after a colon into bullets', () => {
    expect(normalizeChatMarkdown('APA 7:- A: Amarillasdeuraba, Andacol')).toBe(
      'APA 7:\nA: Amarillasdeuraba, Andacol',
    );
  });

  it('normalizes alphabetic order markers that already start on bullet lines', () => {
    expect(normalizeChatMarkdown('APA 7:-A: Amarillasdeuraba\n- B: Bloomberg Línea')).toBe(
      'APA 7:\nA: Amarillasdeuraba\nB: Bloomberg Línea',
    );
  });

  it('normalizes alphabetic reference summaries from assistant output', () => {
    expect(normalizeChatMarkdown('orden alfabético APA 7:- A: Amarillasdeuraba, Andacol\n\nB: Bloomberg Línea\nW: Wassabi, WebkulTodo en regla.')).toBe(
      'orden alfabético APA 7:\nA: Amarillasdeuraba, Andacol\n\nB: Bloomberg Línea\nW: Wassabi, Webkul\n\nTodo en regla.',
    );
  });

  it('normalizes alphabetic reference summaries with unicode dashes', () => {
    expect(normalizeChatMarkdown('APA 7:– A: Amarillasdeuraba\n– B: Bloomberg Línea')).toBe(
      'APA 7:\nA: Amarillasdeuraba\nB: Bloomberg Línea',
    );
  });

  it('separates the opening summary title glued to the first sentence', () => {
    expect(normalizeChatMarkdown('Correcciones aplicadasLa auditoria reviso citas')).toBe(
      'Correcciones aplicadas\n\nLa auditoria reviso citas',
    );
  });

  it('converts simple tabbed blocks into markdown tables', () => {
    expect(normalizeChatMarkdown('Referencia\tURL agregada\n**DANE (2025)**\thttps://example.com')).toBe(
      '| Referencia | URL agregada |\n| --- | --- |\n| **DANE (2025)** | [https://example.com](https://example.com) |',
    );
  });

  it('separates numbered list items glued to previous text', () => {
    expect(normalizeChatMarkdown('Pasos aplicados 1. Revisar citas 2. Corregir referencias')).toBe(
      'Pasos aplicados\n1. Revisar citas\n2. Corregir referencias',
    );
  });

  it('does not treat decimal section numbers as numbered lists', () => {
    expect(normalizeChatMarkdown('Conforme. √5.5 Quiénes no pueden usar el producto')).toBe(
      'Conforme. √5.5 Quiénes no pueden usar el producto',
    );
  });

  it('does not treat APA edition numbers as numbered lists', () => {
    expect(normalizeChatMarkdown('con el espacio tras la coma que exige APA 7.\n\nNo se encontraron citas')).toBe(
      'con el espacio tras la coma que exige APA 7.\n\nNo se encontraron citas',
    );
  });

  it('separates glued bold question blocks', () => {
    expect(normalizeChatMarkdown('documento.**¿Por qué entonces algunos títulos se ven sin negrita en Word?**La causa más probable')).toBe(
      'documento.\n\n**¿Por qué entonces algunos títulos se ven sin negrita en Word?**\n\nLa causa más probable',
    );
  });

  it('removes stray closing bold markers at the end of a line', () => {
    expect(normalizeChatMarkdown('6. ANÁLISIS DEL MERCADO**')).toBe('6. ANÁLISIS DEL MERCADO');
  });

  it('autolinks bare urls', () => {
    expect(normalizeChatMarkdown('Fuente: www.example.com y https://example.org/path')).toBe(
      'Fuente: [www.example.com](https://www.example.com) y [https://example.org/path](https://example.org/path)',
    );
  });

  it('separates glued bold texts and inline bold headers from trailing text', () => {
    expect(normalizeChatMarkdown('**Resumen del documento**El documento corresponde al plan...')).toBe(
      '**Resumen del documento** El documento corresponde al plan...',
    );
    expect(normalizeChatMarkdown('**Resumen del documento**\nEl documento corresponde al plan...')).toBe(
      '**Resumen del documento** El documento corresponde al plan...',
    );
    expect(normalizeChatMarkdown('**Resumen del documento**\r\nEl documento corresponde al plan...')).toBe(
      '**Resumen del documento** El documento corresponde al plan...',
    );
    expect(normalizeChatMarkdown('**1. Objetivos**Se plantea un objetivo general...')).toBe(
      '**1. Objetivos** Se plantea un objetivo general...',
    );
    expect(normalizeChatMarkdown('**1. Objetivos**\nSe plantea un objetivo general...')).toBe(
      '**1. Objetivos** Se plantea un objetivo general...',
    );
    expect(normalizeChatMarkdown('**1. Objetivos**\r\nSe plantea un objetivo general...')).toBe(
      '**1. Objetivos** Se plantea un objetivo general...',
    );
    expect(normalizeChatMarkdown('**2. Justificación**Expone la necesidad...')).toBe(
      '**2. Justificación** Expone la necesidad...',
    );
    expect(normalizeChatMarkdown('**2. Justificación**\nExpone la necesidad...')).toBe(
      '**2. Justificación** Expone la necesidad...',
    );
    expect(normalizeChatMarkdown('**2. Justificación**\r\nExpone la necesidad...')).toBe(
      '**2. Justificación** Expone la necesidad...',
    );
  });

  it('no fusiona los elementos de una lista cuyos textos van en negrita', () => {
    const input = [
      '¿Qué quieres que sea el producto descrito en la SRS?',
      '',
      '1. **Un sitio web biográfico sobre Elon Musk.**',
      '2. **Una aplicación móvil informativa sobre Elon Musk.**',
      '3. **Completar solamente los datos de autor.**',
      '4. **Otro producto relacionado con Elon Musk** — indica cuál.',
    ].join('\n');
    expect(normalizeChatMarkdown(input)).toBe(input);
    expect(normalizeChatMarkdown('- **Uno**\n- **Dos**')).toBe('- **Uno**\n- **Dos**');
    expect(normalizeChatMarkdown('**Resumen**\n## Detalle')).toContain('\n');
  });

  it('no mueve espacios dentro de negritas que no tienen texto pegado', () => {
    const input = 'Incorporé el **informe sobre el presidente**, en **Anexos**, sin alterar la estructura. Corte del **4 de octubre de 2026** y asumió el **7 de agosto de 2026**, en sustitución de otro.';
    expect(normalizeChatMarkdown(input)).toBe(input);
  });

  it('separa solo la negrita con texto pegado en una línea con varias', () => {
    expect(normalizeChatMarkdown('Un **dato**, otro **valor**final y **cierre**.')).toBe(
      'Un **dato**, otro **valor** final y **cierre**.',
    );
  });

  it('no vuelve a envolver las URL de enlaces markdown ya escritos', () => {
    const input = 'Fuente ([cidob.org](https://www.cidob.org/lider-politico/abelardo-espriella-otero)) y [https://a.com/x](https://a.com/x).';
    expect(normalizeChatMarkdown(input)).toBe(input);
  });

  it('sigue convirtiendo en enlace una URL suelta, también entre paréntesis', () => {
    expect(normalizeChatMarkdown('Ver https://a.com/x ahora')).toBe('Ver [https://a.com/x](https://a.com/x) ahora');
    expect(normalizeChatMarkdown('Ver (https://a.com/x) ahora')).toBe('Ver ([https://a.com/x](https://a.com/x)) ahora');
  });
});

