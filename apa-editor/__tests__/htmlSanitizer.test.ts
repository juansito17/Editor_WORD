import { describe, expect, it } from 'vitest';
import { sanitizeHtml, stripInvisibleUnicode, normalizeWhitespace, htmlToMarkdown } from '../src/lib/htmlSanitizer';

describe('sanitizeHtml', () => {
    it('should pass through visible content unchanged', () => {
        const html = `<html>
<head><title>Test</title></head>
<body><p>content</p></body></html>`;
        const result = sanitizeHtml(html);
        expect(result).toContain('<p>content</p>');
        expect(result).toContain('<title>Test</title>');
    });

    // sanitizeHtml does NOT strip script/style/noscript — that happens
    // downstream in htmlToMarkdown or the Readability extraction phase.
    it('should leave script and style tags for downstream extraction', () => {
        const html = '<script>console.log("x")</script><style>.x{}</style><p>safe</p>';
        const result = sanitizeHtml(html);
        expect(result).toContain('<p>safe</p>');
        expect(result).toContain('<script>');
        expect(result).toContain('<style>');
    });

    it('should remove hidden elements by class name', () => {
        const html = '<div class="sr-only">hidden text</div><p>visible</p>';
        const result = sanitizeHtml(html);
        expect(result).toContain('<p>visible</p>');
        expect(result).not.toContain('sr-only');
    });

    it('should remove elements with aria-hidden="true"', () => {
        const html = '<span aria-hidden="true">hidden</span><p>visible</p>';
        const result = sanitizeHtml(html);
        expect(result).toContain('<p>visible</p>');
        expect(result).not.toContain('aria-hidden');
    });

    it('should remove elements with hidden attribute', () => {
        const html = '<div hidden>secret</div><p>shown</p>';
        const result = sanitizeHtml(html);
        expect(result).toContain('<p>shown</p>');
        expect(result).not.toContain('secret');
    });

    it('should remove svg, canvas, iframe, meta, template, object, embed', () => {
        const html = `<html>
<body>
<svg><rect width="10" height="10"/></svg>
<canvas id="c"></canvas>
<iframe src="https://example.com"></iframe>
<template><p>clone</p></template>
<object data="x.pdf"></object>
<embed src="y.swf"/>
<article>real content</article>
</body></html>`;
        const result = sanitizeHtml(html);
        expect(result).toContain('<article>real content</article>');
        expect(result).not.toContain('<svg>');
        expect(result).not.toContain('<canvas');
        expect(result).not.toContain('<iframe');
        expect(result).not.toContain('<template');
        expect(result).not.toContain('<object');
        expect(result).not.toContain('<embed');
    });

    it('should remove elements with display:none inline style', () => {
        const html = '<div style="display:none">hidden</div><p>visible</p>';
        const result = sanitizeHtml(html);
        expect(result).toContain('<p>visible</p>');
        expect(result).not.toContain('display:none');
    });

    it('should remove HTML comments', () => {
        const html = '<!-- nav --><p>real content</p><!-- footer -->';
        const result = sanitizeHtml(html);
        expect(result).toContain('<p>real content</p>');
        expect(result).not.toContain('<!--');
    });

    it('should remove input[type=hidden]', () => {
        const html = '<form><input type="hidden" name="csrf" value="token"/><input type="text" name="q"/></form>';
        const result = sanitizeHtml(html);
        expect(result).toContain('<input type="text"');
        expect(result).not.toContain('type="hidden"');
    });

    it('should significantly reduce HTML size for pages with many hidden elements', () => {
        const hiddenDivs = Array.from({ length: 100 }, (_, i) =>
            `<div class="d-none" style="display:none">hidden content ${i} with lots of text here</div>`
        ).join('\n');
        const html = `<html><body>${hiddenDivs}<p>actual visible content</p></body></html>`;
        const result = sanitizeHtml(html);
        expect(result).toContain('<p>actual visible content</p>');
        expect(result).not.toContain('hidden content');
        expect(result.length).toBeLessThan(html.length * 0.5);
    });
});

describe('stripInvisibleUnicode', () => {
    it('should remove zero-width and invisible Unicode characters', () => {
        const text = 'hello​world‌test﻿';
        const result = stripInvisibleUnicode(text);
        expect(result).toBe('helloworldtest');
    });

    it('should not remove normal text', () => {
        const text = 'Normal text with spaces and punctuation!';
        expect(stripInvisibleUnicode(text)).toBe(text);
    });
});

describe('normalizeWhitespace', () => {
    it('should collapse multiple spaces to one', () => {
        expect(normalizeWhitespace('hello    world')).toBe('hello world');
    });

    it('should collapse 3+ newlines to 2', () => {
        expect(normalizeWhitespace('line1\n\n\n\nline2')).toBe('line1\n\nline2');
    });

    it('should trim leading and trailing whitespace', () => {
        expect(normalizeWhitespace('  text  ')).toBe('text');
    });

    it('should strip carriage returns', () => {
        expect(normalizeWhitespace('hello\r\nworld')).toBe('hello\nworld');
    });
});

describe('htmlToMarkdown', () => {
    it('should extract title', () => {
        const html = '<html><head><title>Test Page</title></head><body>content</body></html>';
        const result = htmlToMarkdown(html);
        expect(result.title).toBe('Test Page');
    });

    it('should convert links to markdown', () => {
        const html = '<a href="https://example.com">Example Site</a>';
        const result = htmlToMarkdown(html);
        expect(result.text).toContain('[Example Site](https://example.com)');
    });

    it('should convert headings', () => {
        const html = '<h1>Main Title</h1><h2>Subtitle</h2><p>text</p>';
        const result = htmlToMarkdown(html);
        expect(result.text).toContain('# Main Title');
        expect(result.text).toContain('## Subtitle');
    });

    it('should convert list items', () => {
        const html = '<ul><li>first</li><li>second</li></ul>';
        const result = htmlToMarkdown(html);
        expect(result.text).toContain('- first');
        expect(result.text).toContain('- second');
    });

    it('should strip script and style content', () => {
        const html = '<script>alert("xss")</script><p>safe</p><style>.x{}</style>';
        const result = htmlToMarkdown(html);
        expect(result.text).toContain('safe');
        expect(result.text).not.toContain('alert');
        expect(result.text).not.toContain('.x{}');
    });

    it('should produce clean text from large messy HTML', () => {
        const html = `
<html>
<head><title>A Page</title><script>var x=1;</script></head>
<body>
<nav class="sr-only"><ul><li>Skip to content</li></ul></nav>
<main>
<h1>Article Title</h1>
<p>First paragraph with <a href="/ref">a reference</a> inside.</p>
<p style="display:none">hidden ad</p>
<p>Second paragraph.</p>
<ul><li>Point one</li><li>Point two</li></ul>
</main>
<footer aria-hidden="true"><p>hidden footer</p></footer>
</body></html>`;
        // Sanitize first, then convert
        const cleaned = sanitizeHtml(html);
        const result = htmlToMarkdown(cleaned);
        expect(result.title).toBe('A Page');
        expect(result.text).toContain('# Article Title');
        expect(result.text).toContain('[a reference](/ref)');
        expect(result.text).toContain('- Point one');
        expect(result.text).not.toContain('hidden ad');
        expect(result.text).not.toContain('hidden footer');
        expect(result.text).not.toContain('Skip to content');
    });

    it('should handle empty HTML gracefully', () => {
        const result = htmlToMarkdown('');
        expect(result.text).toBe('');
        expect(result.title).toBeUndefined();
    });
});
