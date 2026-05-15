import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('katex', () => ({
  default: {
    renderToString: vi.fn(() => {
      throw new Error('invalid latex');
    }),
  },
}));

describe('renderDocumentBlock', () => {
  it('escapes equation fallback HTML before injecting it', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');

    const rendered = renderDocumentBlock({
      block: { type: 'Equation', text: '<img src=x onerror=alert(1)>' },
      index: 0,
      allBlocks: [],
      blockHeights: [],
    }) as React.ReactElement;

    const props = rendered.props as { children: React.ReactElement[] };
    const equationHtmlNode = props.children[0] as React.ReactElement<{ dangerouslySetInnerHTML: { __html: string } }>;
    const html = equationHtmlNode.props.dangerouslySetInnerHTML.__html;

    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
  });
});
