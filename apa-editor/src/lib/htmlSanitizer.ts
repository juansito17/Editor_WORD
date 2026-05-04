// Ported from openclaw web-fetch-visibility.ts — removes hidden/invisible elements
// before passing HTML to Readability or regex extraction.

const HTML_VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

const HIDDEN_STYLE_PATTERNS: Array<[string, RegExp]> = [
  ["display", /^\s*none\s*$/i],
  ["visibility", /^\s*hidden\s*$/i],
  ["opacity", /^\s*0\s*$/],
  ["font-size", /^\s*0(px|em|rem|pt|%)?\s*$/i],
  ["text-indent", /^\s*-\d{4,}px\s*$/],
  ["color", /^\s*transparent\s*$/i],
  ["color", /^\s*rgba\s*\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)\s*$/i],
  ["color", /^\s*hsla\s*\(\s*[\d.]+\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*0(?:\.0+)?\s*\)\s*$/i],
];

const HIDDEN_CLASS_NAMES = new Set([
  "sr-only", "visually-hidden", "d-none", "hidden", "invisible",
  "screen-reader-only", "offscreen",
]);

function hasHiddenClass(className: string): boolean {
  const classes = className.toLowerCase().split(/\s+/);
  return classes.some((cls) => HIDDEN_CLASS_NAMES.has(cls));
}

function isStyleHidden(style: string): boolean {
  for (const [prop, pattern] of HIDDEN_STYLE_PATTERNS) {
    const escapedProp = prop.replace(/-/g, "\\-");
    const match = style.match(new RegExp(`(?:^|;)\\s*${escapedProp}\\s*:\\s*([^;]+)`, "i"));
    if (match && pattern.test(match[1]!)) return true;
  }

  const clipPath = style.match(/(?:^|;)\s*clip-path\s*:\s*([^;]+)/i);
  if (clipPath && !/^\s*none\s*$/i.test(clipPath[1]!)) {
    if (/inset\s*\(\s*(?:0*\.\d+|[1-9]\d*(?:\.\d+)?)%/i.test(clipPath[1]!)) return true;
  }

  const transform = style.match(/(?:^|;)\s*transform\s*:\s*([^;]+)/i);
  if (transform) {
    if (/scale\s*\(\s*0\s*\)/i.test(transform[1]!)) return true;
    if (/translateX\s*\(\s*-\d{4,}px\s*\)/i.test(transform[1]!)) return true;
    if (/translateY\s*\(\s*-\d{4,}px\s*\)/i.test(transform[1]!)) return true;
  }

  const width = style.match(/(?:^|;)\s*width\s*:\s*([^;]+)/i);
  const height = style.match(/(?:^|;)\s*height\s*:\s*([^;]+)/i);
  const overflow = style.match(/(?:^|;)\s*overflow\s*:\s*([^;]+)/i);
  if (
    width && /^\s*0(px)?\s*$/i.test(width[1]!) &&
    height && /^\s*0(px)?\s*$/i.test(height[1]!) &&
    overflow && /^\s*hidden\s*$/i.test(overflow[1]!)
  ) return true;

  const left = style.match(/(?:^|;)\s*left\s*:\s*([^;]+)/i);
  if (left && /^\s*-\d{4,}px\s*$/i.test(left[1]!)) return true;
  const top = style.match(/(?:^|;)\s*top\s*:\s*([^;]+)/i);
  if (top && /^\s*-\d{4,}px\s*$/i.test(top[1]!)) return true;

  return false;
}

function readAttribute(attrs: string, name: string): string | undefined {
  const escapedName = name.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  const unquotedAttributeValue = "[^\\s\"'=<>`]+";
  const match = attrs.match(
    new RegExp(
      `(?:^|\\s)${escapedName}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|(${unquotedAttributeValue})))?`,
      "i",
    ),
  );
  if (!match) return undefined;
  return match[1] ?? match[2] ?? match[3] ?? "";
}

function shouldRemoveElement(tagNameRaw: string, attrs: string): boolean {
  const tagName = tagNameRaw.toLowerCase();

  if (["meta", "template", "svg", "canvas", "iframe", "object", "embed"].includes(tagName)) {
    return true;
  }

  if (tagName === "input" && (readAttribute(attrs, "type") ?? "").toLowerCase() === "hidden") {
    return true;
  }

  if ((readAttribute(attrs, "aria-hidden") ?? "").toLowerCase() === "true") return true;
  if (readAttribute(attrs, "hidden") !== undefined) return true;

  const className = readAttribute(attrs, "class") ?? "";
  if (hasHiddenClass(className)) return true;

  const style = readAttribute(attrs, "style") ?? "";
  if (style && isStyleHidden(style)) return true;

  return false;
}

function findTagEnd(html: string, start: number): number {
  let quote: '"' | "'" | undefined;
  for (let index = start + 1; index < html.length; index += 1) {
    const char = html[index];
    if (quote) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === ">") return index;
  }
  return -1;
}

function readTagName(source: string, start: number): { tagName: string; end: number } | null {
  let end = start;
  while (end < source.length) {
    const code = source.charCodeAt(end);
    const isNameChar =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      source[end] === "-" || source[end] === "_" || source[end] === ":";
    if (!isNameChar) break;
    end += 1;
  }
  if (end === start) return null;
  return { tagName: source.slice(start, end).toLowerCase(), end };
}

function popDroppedElement(dropStack: string[], tagName: string): void {
  const index = dropStack.lastIndexOf(tagName);
  if (index >= 0) dropStack.length = index;
}

/**
 * Remove hidden, invisible, and non-content elements from HTML.
 * Reduces HTML size significantly before passing to Readability or regex extraction.
 */
export function sanitizeHtml(html: string): string {
  let output = "";
  let cursor = 0;
  const dropStack: string[] = [];

  while (cursor < html.length) {
    const tagStart = html.indexOf("<", cursor);
    if (tagStart < 0) {
      if (dropStack.length === 0) output += html.slice(cursor);
      break;
    }

    if (dropStack.length === 0) output += html.slice(cursor, tagStart);

    // Skip comments
    if (html.startsWith("<!--", tagStart)) {
      const commentEnd = html.indexOf("-->", tagStart + 4);
      cursor = commentEnd < 0 ? html.length : commentEnd + 3;
      continue;
    }

    const tagEnd = findTagEnd(html, tagStart);
    if (tagEnd < 0) {
      if (dropStack.length === 0) output += html.slice(tagStart);
      break;
    }

    const token = html.slice(tagStart, tagEnd + 1);
    const inner = token.slice(1, -1).trim();
    if (!inner || inner.startsWith("!") || inner.startsWith("?")) {
      if (dropStack.length === 0) output += token;
      cursor = tagEnd + 1;
      continue;
    }

    let tagInner = inner;
    const closing = tagInner.startsWith("/");
    if (closing) tagInner = tagInner.slice(1).trimStart();

    const name = readTagName(tagInner, 0);
    if (!name) {
      if (dropStack.length === 0) output += token;
      cursor = tagEnd + 1;
      continue;
    }

    const attrs = closing ? "" : tagInner.slice(name.end);

    if (dropStack.length > 0) {
      if (closing) {
        popDroppedElement(dropStack, name.tagName);
      } else if (!token.endsWith("/>") && !HTML_VOID_ELEMENTS.has(name.tagName)) {
        dropStack.push(name.tagName);
      }
      cursor = tagEnd + 1;
      continue;
    }

    if (closing) {
      output += token;
    } else if (shouldRemoveElement(name.tagName, attrs)) {
      if (!token.endsWith("/>") && !HTML_VOID_ELEMENTS.has(name.tagName)) {
        dropStack.push(name.tagName);
      }
    } else {
      output += token;
    }
    cursor = tagEnd + 1;
  }

  return output;
}

// Zero-width and invisible Unicode characters used in prompt injection attacks
const INVISIBLE_UNICODE_RE =
  /[​-‏‪-‮⁠-⁤⁪-⁯﻿\u{E0000}-\u{E007F}]/gu;

export function stripInvisibleUnicode(text: string): string {
  return text.replace(INVISIBLE_UNICODE_RE, "");
}

/** Normalize whitespace: collapse tabs/spaces, limit newlines to max 2 consecutive */
export function normalizeWhitespace(s: string): string {
  return s
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function stripTags(value: string): string {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gi, (_, dec) => String.fromCharCode(Number.parseInt(dec, 10)));
}

/**
 * Convert HTML to markdown-like text using regex-based extraction.
 * Preserves links, headings, lists — much better than plain tag stripping.
 * Based on openclaw's htmlToMarkdown.
 */
export function htmlToMarkdown(html: string): { text: string; title?: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? normalizeWhitespace(stripTags(titleMatch[1]!)) : undefined;

  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, "");

  // Links: <a href="url">label</a> → [label](url)
  text = text.replace(
    /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_, href, body) => {
      const label = normalizeWhitespace(stripTags(body));
      return label ? `[${label}](${href})` : href;
    },
  );

  // Headings: <h1>-<h6> → # Title
  text = text.replace(
    /<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_, level, body) => {
      const prefix = "#".repeat(Math.max(1, Math.min(6, Number.parseInt(level, 10))));
      const label = normalizeWhitespace(stripTags(body));
      return `\n${prefix} ${label}\n`;
    },
  );

  // List items: <li>text</li> → - text
  text = text.replace(
    /<li[^>]*>([\s\S]*?)<\/li>/gi,
    (_, body) => {
      const label = normalizeWhitespace(stripTags(body));
      return label ? `\n- ${label}` : "";
    },
  );

  // Block elements → newlines
  text = text
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|header|footer|table|tr|ul|ol)>/gi, "\n");

  text = stripTags(text);
  return { text: normalizeWhitespace(text), title };
}
