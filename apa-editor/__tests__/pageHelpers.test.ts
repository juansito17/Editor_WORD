import { describe, expect, it } from 'vitest';

import { buildOllamaModelOptions } from '../src/app/editor/pageHelpers';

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
