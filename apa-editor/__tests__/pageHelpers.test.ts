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

  it('mantiene un apéndice en la posición elegida y lo inicia en una página nueva', () => {
    const blocks = [
      { type: 'Paragraph', text: 'Contenido previo.' },
      { type: 'Appendix', text: 'Instrumento de recolección.' },
      { type: 'Paragraph', text: 'Contenido propio del apéndice.' },
    ];

    const pages = paginateBlocksWithHeights(blocks, [32, 64, 32]);

    expect(pages.map(page => page.map(block => block.type))).toEqual([
      ['Paragraph'],
      ['Appendix', 'Paragraph'],
    ]);
  });

  it('no inventa una sección de referencias cuando el modelo no eligió su encabezado', () => {
    const blocks = [
      { type: 'Paragraph', text: 'Contenido previo.' },
      { type: 'Reference', text: 'Autor, A. (2024). Fuente.' },
    ];

    const pages = paginateBlocksWithHeights(blocks, [32, 32]);

    expect(pages).toHaveLength(1);
    expect(pages[0].map(block => block.type)).toEqual(['Paragraph', 'Reference']);
  });

  it('no parte un marcador [Completar: …] al dividir un párrafo entre páginas', () => {
    const marker = '[Completar: métricas seleccionadas, umbrales aprobados y procedimiento temporal]';
    // Shifting the text by a few characters moves the page cut across every position of a marker.
    for (let shift = 0; shift < 90; shift += 1) {
      const text = `${'a'.repeat(shift)} ${Array(400).fill(`texto del requisito ${marker}`).join(' ')}`;
      const pages = paginateBlocksWithHeights([{ type: 'Heading2', text: 'Rendimiento' }, { type: 'Paragraph', text }], [32, 20000]);
      const fragments = pages.flat().filter(block => block.type === 'Paragraph').map(block => String(block.text));
      expect(fragments.length).toBeGreaterThan(1);
      for (const fragment of fragments) {
        expect(fragment.split('[').length).toBe(fragment.split(']').length);
      }
    }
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
