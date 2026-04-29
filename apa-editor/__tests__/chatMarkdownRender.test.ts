import { describe, expect, it } from 'vitest';
import { normalizeChatMarkdown } from '../src/app/editor/AssistantSidebar';

describe('normalizeChatMarkdown', () => {
  it('adds the missing space after markdown heading markers', () => {
    expect(normalizeChatMarkdown('###1. DATOS (PORTADA)')).toBe('### 1. DATOS (PORTADA)');
  });

  it('moves a heading to its own markdown block when it is glued to prior text', () => {
    expect(normalizeChatMarkdown('texto final.###2. OBJETIVOS')).toBe('texto final.\n\n### 2. OBJETIVOS');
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
});
