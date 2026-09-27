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
  const flattenReactText = (node: any): string => {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(flattenReactText).join('');
    if (React.isValidElement(node)) return flattenReactText((node.props as any).children);
    return '';
  };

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

  it('renders TableOfTables from table blocks with leaders-ready labels', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const blocks = [
      { type: 'TableOfTables', text: 'Lista de cuadros' },
      {
        type: 'Table',
        text: '| A | B |\n|---|---|\n| 1 | 2 |',
        metadata: { presentation: { caption: { label: 'Tabla', number: 'auto', title: 'Maquinaria y equipo' } } },
      },
    ];

    const rendered = renderDocumentBlock({
      block: blocks[0],
      index: 0,
      allBlocks: blocks,
      blockHeights: [792, 120],
    }) as React.ReactElement;

    const text = flattenReactText(rendered);
    expect(text).toContain('Lista de cuadros');
    expect(text).toContain('Tabla 1');
    expect(text).toContain('Maquinaria y equipo');
  });

  it('renders APA body paragraphs explicitly left-aligned with first-line indentation', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const rendered = renderDocumentBlock({
      block: { type: 'Paragraph', text: 'Texto del cuerpo.' },
      index: 0,
      allBlocks: [],
      blockHeights: [],
    }) as React.ReactElement;

    expect((rendered.props as any).style).toMatchObject({ textAlign: 'left', textIndent: '0.5in' });
  });

  it('renders an APA introduction heading even when a legacy marker is present', async () => {
    const { renderDocumentBlock } = await import('../src/app/editor/renderDocumentBlock');
    const rendered = renderDocumentBlock({
      block: { type: 'Heading1', text: 'Introducción', __apaSuppressed: true },
      index: 0,
      allBlocks: [],
      blockHeights: [],
    });

    expect(flattenReactText(rendered)).toContain('Introducción');
  });
});
