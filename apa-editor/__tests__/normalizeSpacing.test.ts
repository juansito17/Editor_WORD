import { describe, expect, it } from 'vitest';
import { normalizeBlocksSpacingForTest, normalizeDocumentSpacingBlocksForTest, normalizeDocumentSpacingTextForTest, normalizeSpacingForTest } from '@/lib/document-ops/applyOps';
import { normalizeSpacingForProvider } from '@/lib/normalizeSpacing';
import { cleanAnswerText } from '@/lib/chat-edit/agentResponse';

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

  it('keeps APA year suffixes attached to the year', () => {
    expect(normalizeSpacingForTest('(El País, 2026a).')).toBe('(El País, 2026a).');
    expect(normalizeSpacingForTest('(El País, 2026 a).')).toBe('(El País, 2026a).');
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

  it('preserves colon in time patterns and ratios (no space after colon between digits)', () => {
    expect(normalizeSpacingForTest('11:00am')).toBe('11:00 am');
    expect(normalizeSpacingForTest('11:00 am')).toBe('11:00 am');
    expect(normalizeSpacingForTest('a las 3:00pm')).toBe('a las 3:00 pm');
    expect(normalizeSpacingForTest('ratio 3:1')).toBe('ratio 3:1');
    expect(normalizeSpacingForTest('Hora:11:00pm')).toBe('Hora: 11:00 pm');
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

  it('preserves single-letter + digit model designations (upper and lower case)', () => {
    expect(normalizeSpacingForTest('S25')).toBe('S25');
    expect(normalizeSpacingForTest('I5')).toBe('I5');
    expect(normalizeSpacingForTest('i5')).toBe('i5');
    expect(normalizeSpacingForTest('i5-12450H')).toBe('i5-12450H');
    expect(normalizeSpacingForTest('S25 Ultra')).toBe('S25 Ultra');
    expect(normalizeSpacingForTest('Core i5')).toBe('Core i5');
    expect(normalizeSpacingForTest('X1 Carbon')).toBe('X1 Carbon');
  });

  it('adds space between years in multiple citations', () => {
    expect(normalizeSpacingForTest('(Autor, 2024,2025)')).toBe('(Autor, 2024, 2025)');
    expect(normalizeSpacingForTest('2024,2025')).toBe('2024, 2025');
    expect(normalizeSpacingForTest('(Cámara Colombiana de Comercio Electrónico, 2024,2025)')).toBe('(Cámara Colombiana de Comercio Electrónico, 2024, 2025)');
  });

  it('normalizes mixed review text without touching line breaks', () => {
    const input = '###1. DATOS\nFalta razón social.En2025 no aparece.';
    expect(normalizeSpacingForTest(input)).toBe('###1. DATOS\nFalta razón social. En 2025 no aparece.');
  });

  it('preserves abbreviations like S.A.S or U.S.A. without adding spaces', () => {
    expect(normalizeSpacingForTest('S.A.S')).toBe('S.A.S');
    expect(normalizeSpacingForTest('U.S.A.')).toBe('U.S.A.');
    expect(normalizeSpacingForTest('La empresa S.A.S. es grande')).toBe('La empresa S.A.S. es grande');
  });

  it('adds sentence spaces after dotted abbreviations without corrupting the abbreviation', () => {
    expect(normalizeSpacingForTest('La empresa S.A.S.Es grande')).toBe('La empresa S.A.S. Es grande');
    expect(normalizeSpacingForTest('El informe cita a EE.UU.El dato es relevante')).toBe('El informe cita a EE.UU. El dato es relevante');
    expect(normalizeSpacingForTest('Bogotá D.C.Colombia')).toBe('Bogotá D.C. Colombia');
    expect(normalizeSpacingForTest('Cuenta con Ph.D.El perfil aplica')).toBe('Cuenta con Ph.D. El perfil aplica');
    expect(normalizeSpacingForTest('Comparó Apple Inc. y Google L.L.C.Como muestra principal.')).toBe('Comparó Apple Inc. y Google L.L.C. Como muestra principal.');
    expect(normalizeSpacingForTest('Incluye ejemplos, p.ej.El comercio digital.')).toBe('Incluye ejemplos, p.ej. El comercio digital.');
  });
  it('normalizes decimal comma spacing for percentages and money only', () => {
    expect(normalizeDocumentSpacingTextForTest('96, 02% y 13, 5%')).toBe('96,02% y 13,5%');
    expect(normalizeDocumentSpacingTextForTest('$145, 4 billones y 684, 6 millones')).toBe('$145,4 billones y 684,6 millones');
    expect(normalizeDocumentSpacingTextForTest('7, 3 habitantes y 5, 2 kg')).toBe('7,3 habitantes y 5,2 kg');
    expect(normalizeDocumentSpacingTextForTest('resultado (12, 8)')).toBe('resultado (12,8)');
    expect(normalizeDocumentSpacingTextForTest('lista 1, 2 y 3')).toBe('lista 1, 2 y 3');
    expect(normalizeDocumentSpacingTextForTest('lista 1, 2, 3')).toBe('lista 1, 2, 3');
  });

  it('preserves numeric values and URLs while normalizing decimal comma spacing', () => {
    expect(normalizeDocumentSpacingTextForTest('Z =2,054; Z = 2, 054')).toBe('Z =2,054; Z = 2,054');
    const url = 'https://example.com/path?x=1, 2';
    expect(normalizeDocumentSpacingTextForTest(`Fuente: ${url} y 7, 3 %`)).toBe(`Fuente: ${url} y 7,3 %`);
  });

  it('preserves block type fields in normalizeBlocksSpacing (regression: Heading1 → Heading 1)', () => {
    const blocks = [
      { type: 'Heading1', text: 'Estudio de Mercado' },
      { type: 'Heading2', text: 'Sector Económico' },
      { type: 'Heading3', text: 'Método' },
      { type: 'Heading4', text: 'Participantes.' },
      { type: 'Heading5', text: 'Instrumento.' },
      { type: 'Paragraph', text: 'Texto normal con 1, 5 % y 3, 2 %.' },
      { type: 'Title', text: 'Título Principal' },
      { type: 'TitlePage', metadata: { title: 'Portada' } },
    ];
    const result = normalizeBlocksSpacingForTest(blocks);
    expect(result[0].type).toBe('Heading1');
    expect(result[1].type).toBe('Heading2');
    expect(result[2].type).toBe('Heading3');
    expect(result[3].type).toBe('Heading4');
    expect(result[4].type).toBe('Heading5');
    expect(result[5].type).toBe('Paragraph');
    expect(result[6].type).toBe('Title');
    expect(result[7].type).toBe('TitlePage');
  });

  it('preserves provider output verbatim; spacing normalization is an explicit editing operation', () => {
    const blocks = [{ type: 'Paragraph', text: 'Texto2026a y para2026.' }];

    expect(normalizeBlocksSpacingForTest(blocks, 'deepseek')[0].text).toBe('Texto2026a y para2026.');
    expect(normalizeBlocksSpacingForTest(blocks, 'gemini-api')[0].text).toBe('Texto2026a y para2026.');
  });

  it('preserves block type fields in normalizeDocumentSpacingBlocks', () => {
    const result = normalizeDocumentSpacingBlocksForTest([
      { type: 'Heading1', text: 'Estudio de Mercado' },
      { type: 'Heading2', text: 'Sector Económico' },
      { type: 'Paragraph', text: 'Cifra: 97, 2 %.' },
    ]);
    expect(result.blocks[0].type).toBe('Heading1');
    expect(result.blocks[1].type).toBe('Heading2');
    expect(result.blocks[2].type).toBe('Paragraph');
  });

  it('normalizes decimal comma spacing across safe block fields', () => {
    const result = normalizeDocumentSpacingBlocksForTest([
      { type: 'Paragraph', text: 'PSE concentrÃ³ el 97, 2 %.' },
      { type: 'Reference', text: 'Disponible en https://example.com/a?x=1, 2', metadata: { url: 'https://example.com/a?x=1, 2' } },
    ]);
    expect(result.changedCount).toBe(1);
    expect(result.blocks[0].text).toBe('PSE concentrÃ³ el 97,2 %.');
    expect(result.blocks[1].metadata.url).toBe('https://example.com/a?x=1, 2');
  });

  it('preserves HTML tags and their attributes from corruption', () => {
    const input = 'El valor está en <span id="sec1" class="format2026" style="font-weight:bold;font-size:12px;color:#333;">Sección 1</span> y <sup id="fn1">1</sup>.';
    expect(normalizeSpacingForTest(input)).toBe(input);
  });

  it('normalizes spaces around markdown bold, italic, and strikethrough styling tags', () => {
    expect(normalizeSpacingForTest('**importante.**Este')).toBe('**importante.** Este');
    expect(normalizeSpacingForTest('digitalización**96,4%**')).toBe('digitalización **96,4%**');
    expect(normalizeSpacingForTest('*DANE* (2026)')).toBe('*DANE* (2026)');
    expect(normalizeSpacingForTest('*42,1%***importante.**Este')).toBe('*42,1%* **importante.** Este');
    expect(normalizeSpacingForTest('(***bold***)')).toBe('(***bold***)');
  });

  it('handles academic abbreviations and acronyms followed by letters or digits', () => {
    // Mixed case and lowercase academic abbreviations
    expect(normalizeSpacingForTest('Ing.Sr.como')).toBe('Ing. Sr. como');
    expect(normalizeSpacingForTest('Ph.D.en')).toBe('Ph.D. en');
    expect(normalizeSpacingForTest('etc.y')).toBe('etc. y');
    expect(normalizeSpacingForTest('p.ej.de')).toBe('p.ej. de');
    expect(normalizeSpacingForTest('p.15 y pp.20')).toBe('p. 15 y pp. 20');
    expect(normalizeSpacingForTest('vol.3, ed.4')).toBe('vol. 3, ed. 4');

    // Capitalized acronyms
    expect(normalizeSpacingForTest('W.C.A.G.para')).toBe('W.C.A.G. para');
    expect(normalizeSpacingForTest('C.V.S.centralizado')).toBe('C.V.S. centralizado');
    expect(normalizeSpacingForTest('D.B.A.sénior')).toBe('D.B.A. sénior');
    expect(normalizeSpacingForTest('P.M.P.certificado')).toBe('P.M.P. certificado');
    expect(normalizeSpacingForTest('C.I./C.D.El')).toBe('C.I./C.D. El');

    // Make sure domain names and files are preserved
    expect(normalizeSpacingForTest('visita google.com ahora')).toBe('visita google.com ahora');
    expect(normalizeSpacingForTest('abre app.js o main.ts')).toBe('abre app.js o main.ts');
  });

  it('normalizes spaces after percent signs followed by letters', () => {
    expect(normalizeSpacingForTest('45,2%de')).toBe('45,2% de');
    expect(normalizeSpacingForTest('96,4%y')).toBe('96,4% y');
  });

  it('preserves decimal commas of 4-digit numbers while correcting year lists', () => {
    expect(normalizeSpacingForTest('1250,5')).toBe('1250,5');
    expect(normalizeSpacingForTest('2024,2025')).toBe('2024, 2025');
  });

  it('normalizes spacing after markdown link closing parenthesis', () => {
    expect(normalizeSpacingForTest('[DANE 2025](https://www.dane.gov.co)final')).toBe('[DANE 2025](https://www.dane.gov.co) final');
  });
});

describe('normalizeSpacingForProvider', () => {
  it('repairs glued words only for the providers that produce them', () => {
    expect(normalizeSpacingForProvider('para2026', 'zai')).toBe('para 2026');
    expect(normalizeSpacingForProvider('para2026', 'deepseek')).toBe('para 2026');
  });

  it('leaves the text of other providers untouched', () => {
    const text = 'El documento identifica mT5 como encoder,y GPT4o.';
    expect(normalizeSpacingForProvider(text, 'openai-codex')).toBe(text);
    expect(normalizeSpacingForProvider(text, 'anthropic')).toBe(text);
    expect(normalizeSpacingForProvider(text, undefined)).toBe(text);
    expect(cleanAnswerText(text, 'openai-codex')).toBe(text);
  });
});
