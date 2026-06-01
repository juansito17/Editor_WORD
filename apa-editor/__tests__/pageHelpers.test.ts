import { describe, expect, it } from 'vitest';

import { buildOllamaModelOptions, paginateBlocksWithHeights } from '../src/app/editor/pageHelpers';
import { estimateDocumentPageMetrics } from '../src/lib/documentPageMetrics';

describe('buildOllamaModelOptions', () => {
  it('preserva el modelo actual cuando no aparece en la deteccion', () => {
    expect(buildOllamaModelOptions('llama3.3', ['deepseek-r1:14b', 'qwen2.5:7b'])).toEqual([
      'llama3.3',
      'deepseek-r1:14b',
      'qwen2.5:7b',
    ]);
  });

  it('no duplica el modelo actual si ya fue detectado', () => {
    expect(buildOllamaModelOptions('llama3.3', ['llama3.3', 'deepseek-r1:14b'])).toEqual([
      'llama3.3',
      'deepseek-r1:14b',
    ]);
  });

  it('filtra vacios y duplicados de la deteccion', () => {
    expect(buildOllamaModelOptions('', [' llama3.3 ', '', 'llama3.3', 'gemma4'])).toEqual([
      'llama3.3',
      'gemma4',
    ]);
  });
});

describe('paginateBlocksWithHeights', () => {
  it('mantiene tabla de ilustraciones y lista de cuadros en paginas propias', () => {
    const blocks = [
      { type: 'TableOfFigures', text: 'Tabla de ilustraciones' },
      { type: 'Paragraph', text: 'Desarrollar e implementar un marketplace multivendedor.' },
      { type: 'TableOfTables', text: 'Lista de cuadros' },
      { type: 'Heading1', text: 'Objetivos' },
    ];

    const pages = paginateBlocksWithHeights(blocks, [220, 64, 260, 32]);

    expect(pages[0].map(block => block.type)).toEqual(['TableOfFigures']);
    expect(pages[1].map(block => block.type)).toEqual(['Paragraph']);
    expect(pages[2].map(block => block.type)).toEqual(['TableOfTables']);
    expect(pages[3].map(block => block.type)).toEqual(['Heading1']);
  });
});

describe('estimateDocumentPageMetrics', () => {
  it('separa paginas de cuerpo de portada e indices', () => {
    const bodyText = Array(360).fill('contenido').join(' ');
    const metrics = estimateDocumentPageMetrics([
      { type: 'TitlePage', metadata: { title: 'Trabajo' } },
      { type: 'TableOfContents', text: 'Tabla de contenido' },
      { type: 'Heading1', text: 'Desarrollo' },
      { type: 'Paragraph', text: bodyText },
      { type: 'Reference', text: 'Autor, A. (2024). Titulo. URL' },
    ]);

    expect(metrics.estimatedTotalPages).toBeGreaterThan(metrics.estimatedBodyPages);
    expect(metrics.estimatedBodyPages).toBeGreaterThanOrEqual(1);
    expect(metrics.bodyTargetWordsPerPage).toBe(330);
  });
});
