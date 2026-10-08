/**
 * textHighlight.ts — Resalta un fragmento de texto dentro de bloques del lienzo usando la
 * CSS Custom Highlight API. No modifica el DOM renderizado por React, así que sobrevive al
 * formato inline (negritas, enlaces) y no interfiere con la edición.
 */

export const ANALYSIS_HIGHLIGHT_NAME = 'analysis-finding';

type CharPosition = { node: Text; offset: number };

const normalizeChar = (char: string) => {
  if (/\s/.test(char)) return ' ';
  if (/[“”«»„]/.test(char)) return '"';
  if (/[‘’‚]/.test(char)) return "'";
  if (/[–—]/.test(char)) return '-';
  return char.toLowerCase();
};

/** Texto visible del elemento con espacios colapsados y su mapa carácter → (nodo, offset). */
function flattenText(root: Element): { text: string; positions: CharPosition[] } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  const positions: CharPosition[] = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const value = node.nodeValue ?? '';
    for (let i = 0; i < value.length; i += 1) {
      const char = normalizeChar(value[i]);
      if (char === ' ' && (text.length === 0 || text.endsWith(' '))) continue;
      text += char;
      positions.push({ node, offset: i });
    }
  }
  return { text, positions };
}

export function normalizeExcerpt(excerpt: string): string {
  return Array.from(excerpt.trim())
    .map(normalizeChar)
    .join('')
    .replace(/ +/g, ' ')
    .replace(/^["'.…\s]+|["'.…\s]+$/g, '')
    .trim();
}

/** Busca el fragmento; si el modelo lo citó con ligeras diferencias, prueba con prefijos más cortos. */
export function findExcerptRange(text: string, excerpt: string): [number, number] | null {
  const needle = normalizeExcerpt(excerpt);
  if (needle.length < 3) return null;
  const exact = text.indexOf(needle);
  if (exact >= 0) return [exact, exact + needle.length];
  for (const length of [80, 50, 30]) {
    if (needle.length <= length) continue;
    const prefix = needle.slice(0, length).trim();
    const at = text.indexOf(prefix);
    if (at >= 0) return [at, Math.min(text.length, at + needle.length)];
  }
  return null;
}

export function supportsTextHighlight(): boolean {
  return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
}

// El parser CSS del build (Lightning CSS) aún no reconoce `::highlight()`, así que la regla se
// inyecta en tiempo de ejecución en lugar de vivir en globals.css.
const HIGHLIGHT_STYLE_ID = 'analysis-finding-highlight-style';

function ensureHighlightStyle() {
  if (document.getElementById(HIGHLIGHT_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = HIGHLIGHT_STYLE_ID;
  style.textContent = `::highlight(${ANALYSIS_HIGHLIGHT_NAME}) {
  background-color: rgba(139, 92, 246, 0.28);
  text-decoration: underline 2px rgba(124, 58, 237, 0.85);
  text-underline-offset: 3px;
}`;
  document.head.appendChild(style);
}

export function clearAnalysisHighlight() {
  if (supportsTextHighlight()) CSS.highlights.delete(ANALYSIS_HIGHLIGHT_NAME);
}

/** Devuelve true si encontró y resaltó el fragmento en alguno de los bloques. */
export function highlightExcerptInBlocks(blockIndices: number[], excerpt: string): boolean {
  if (!supportsTextHighlight()) return false;
  const ranges: Range[] = [];
  for (const blockIndex of blockIndices) {
    const element = document.getElementById(`block-${blockIndex}`);
    if (!element) continue;
    const { text, positions } = flattenText(element);
    const match = findExcerptRange(text, excerpt);
    if (!match) continue;
    const start = positions[match[0]];
    const end = positions[match[1] - 1];
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + 1);
    ranges.push(range);
  }
  if (ranges.length === 0) {
    clearAnalysisHighlight();
    return false;
  }
  ensureHighlightStyle();
  CSS.highlights.set(ANALYSIS_HIGHLIGHT_NAME, new Highlight(...ranges));
  return true;
}
