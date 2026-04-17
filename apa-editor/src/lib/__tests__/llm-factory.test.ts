import { describe, expect, it } from 'vitest';

import { createProvider } from '../llm/factory';

describe('createProvider legacy config normalization', () => {
  it('maps ollamaModelId/ollamaBaseUrl to internal modelId/baseUrl', () => {
    const provider = createProvider({
      type: 'ollama',
      ollamaBaseUrl: 'http://localhost:11434',
      ollamaModelId: 'gemma4:latest',
    }) as any;

    expect(provider.getBaseUrl()).toBe('http://localhost:11434');
    expect(provider.getModelId()).toBe('gemma4:latest');
  });

  it('preserves direct internal keys when present', () => {
    const provider = createProvider({
      type: 'ollama',
      baseUrl: 'http://localhost:11434',
      modelId: 'qwen2.5:7b',
    }) as any;

    expect(provider.getBaseUrl()).toBe('http://localhost:11434');
    expect(provider.getModelId()).toBe('qwen2.5:7b');
  });
});
