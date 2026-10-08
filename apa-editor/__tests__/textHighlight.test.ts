import { describe, expect, it } from 'vitest';

import { findExcerptRange, normalizeExcerpt } from '../src/app/editor/textHighlight';

describe('resaltado de fragmentos del análisis', () => {
  it('normaliza comillas tipográficas, espacios, mayúsculas y puntos suspensivos', () => {
    expect(normalizeExcerpt('  “Según  Gómez (2021)…”  ')).toBe('según gómez (2021)');
  });

  it('encuentra el fragmento exacto dentro del texto aplanado', () => {
    const text = 'el turismo regional, según gómez (2021), creció un 20 %.';
    const range = findExcerptRange(text, 'Según Gómez (2021)');
    expect(range).not.toBeNull();
    expect(text.slice(...range!)).toBe('según gómez (2021)');
  });

  it('cae a un prefijo cuando el modelo cita con diferencias al final', () => {
    const text = 'la propuesta de urabágo contempla rutas ecoturísticas en el golfo de urabá y alianzas locales.';
    const excerpt = 'La propuesta de UrabáGo contempla rutas ecoturísticas en el golfo de Urabá con alianzas comunitarias';
    const range = findExcerptRange(text, excerpt);
    expect(range?.[0]).toBe(0);
  });

  it('no resalta fragmentos demasiado cortos o ausentes', () => {
    expect(findExcerptRange('texto cualquiera', '..')).toBeNull();
    expect(findExcerptRange('texto cualquiera', 'otra cosa distinta')).toBeNull();
  });
});
