import { describe, expect, it } from 'vitest';
import { normalizeSpacingForTest } from '../src/app/api/chat-edit/route';

describe('normalizeSpacing', () => {
  it('adds missing spaces between letters and numbers', () => {
    expect(normalizeSpacingForTest('para2026')).toBe('para 2026');
    expect(normalizeSpacingForTest('en9 países')).toBe('en 9 países');
    expect(normalizeSpacingForTest('NivelHeading1')).toBe('NivelHeading 1');
  });

  it('adds missing spaces between numbers and letters', () => {
    expect(normalizeSpacingForTest('9países')).toBe('9 países');
    expect(normalizeSpacingForTest('2025según DANE')).toBe('2025 según DANE');
    expect(normalizeSpacingForTest('216encuestas')).toBe('216 encuestas');
  });

  it('adds spaces after punctuation when followed by text or digits', () => {
    expect(normalizeSpacingForTest('Apartadó,2025')).toBe('Apartadó, 2025');
    expect(normalizeSpacingForTest('Objetivo:Definir mercado')).toBe('Objetivo: Definir mercado');
    expect(normalizeSpacingForTest('Uno;dos')).toBe('Uno; dos');
  });

  it('adds spaces around brackets when adjacent to text or digits', () => {
    expect(normalizeSpacingForTest('texto(2025)final')).toBe('texto (2025) final');
    expect(normalizeSpacingForTest('bloque[12]cumple')).toBe('bloque [12] cumple');
    expect(normalizeSpacingForTest('lista{a}2')).toBe('lista {a} 2');
  });

  it('preserves already-correct spacing', () => {
    const input = 'El mercado objetivo incluye 216 encuestas, 96 % de confianza y margen de error 7 %.';
    expect(normalizeSpacingForTest(input)).toBe(input);
  });

  it('does not alter decimal punctuation that is already correct', () => {
    expect(normalizeSpacingForTest('n = 215.310')).toBe('n = 215.310');
    expect(normalizeSpacingForTest('Z = 2.054')).toBe('Z = 2.054');
  });

  it('preserves comma decimals and money decimals', () => {
    expect(normalizeSpacingForTest('3,97 %')).toBe('3,97 %');
    expect(normalizeSpacingForTest('$145,4 billones')).toBe('$145,4 billones');
  });

  it('preserves URLs exactly', () => {
    const url = 'https://www.dane.gov.co/index.php/estadisticas-por-tema/demografia-y-poblacion?x=1,2';
    expect(normalizeSpacingForTest(`Fuente:${url}`)).toBe(`Fuente: ${url}`);
  });

  it('preserves DOI URLs exactly', () => {
    const url = 'https://doi.org/10.1080/02699931.2024.1234567';
    expect(normalizeSpacingForTest(`DOI:${url}`)).toBe(`DOI: ${url}`);
  });

  it('does not corrupt markdown links', () => {
    const input = '[DANE 2025](https://www.dane.gov.co/reloj-de-poblacion)';
    expect(normalizeSpacingForTest(input)).toBe(input);
  });

  it('keeps markdown tables structurally parseable', () => {
    const input = '| N.º | Tipo | Sección |\n|---|---|---|\n|1|Omisión|Portada|';
    expect(normalizeSpacingForTest(input)).toBe('| N.º | Tipo | Sección |\n|---|---|---|\n|1|Omisión|Portada|');
  });

  it('normalizes mixed review text without touching line breaks', () => {
    const input = '###1. DATOS\nFalta razón social.En2025 no aparece.';
    expect(normalizeSpacingForTest(input)).toBe('###1. DATOS\nFalta razón social. En 2025 no aparece.');
  });
});
