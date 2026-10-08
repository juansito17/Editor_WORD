import { JSDOM } from 'jsdom';
import { OMML_NS, ommlElementToLatex, ommlElementToText } from '@/lib/ommlToLatex';

/**
 * Word equations (OMML) are invisible to Mammoth. Before conversion each one is
 * replaced in document.xml by a text placeholder (⟦EQ:n⟧ inline, ⟦EQD:n⟧ display)
 * that survives into the HTML; callers then turn the placeholder into what they
 * need: LaTeX for the model, an Equation block or inline text for the editor.
 */

export interface ExtractedEquation {
    latex: string;
    /** Linear text with the editor's inline marks, for equations inside running text. */
    text: string;
    display: boolean;
    /** The original OMML, kept only when it uses no namespace besides m: and w: (safe to re-emit). */
    omml?: string;
}

export const EQUATION_PLACEHOLDER = /⟦EQ(D?):(\d+)⟧/g;

function placeholderRun(display: boolean, index: number): string {
    return `<w:r><w:t>⟦EQ${display ? 'D' : ''}:${index}⟧</w:t></w:r>`;
}

/** Whether the position sits inside an open <w:p> (equations may also be direct body children). */
function isInsideParagraph(xml: string, offset: number): boolean {
    const before = xml.slice(Math.max(0, offset - 200000), offset);
    return Math.max(before.lastIndexOf('<w:p>'), before.lastIndexOf('<w:p ')) > before.lastIndexOf('</w:p>');
}

function usesOnlyMathAndWordPrefixes(fragment: string): boolean {
    const prefixes = new Set([...fragment.matchAll(/<\/?([A-Za-z][\w-]*):|\s([A-Za-z][\w-]*):[\w-]+=/g)].map(m => m[1] ?? m[2]));
    return [...prefixes].every(prefix => prefix === 'm' || prefix === 'w' || prefix === 'xml');
}

/** Replaces every equation in document.xml with a placeholder run; returns each equation. */
export function extractEquations(documentXml: string): { xml: string; equations: ExtractedEquation[] } {
    const equations: ExtractedEquation[] = [];
    if (!documentXml.includes('oMath')) return { xml: documentXml, equations };
    // Fragments are parsed alone, so they need the prefixes the document root declares.
    const rootTag = documentXml.match(/<w:document\b[^>]*>/)?.[0] ?? '';
    const declarations = rootTag.match(/\sxmlns(?::[\w-]+)?="[^"]*"/g)?.join('') ?? ` xmlns:m="${OMML_NS}"`;
    const replace = (fragment: string, display: boolean, inParagraph: boolean) => {
        let equation: ExtractedEquation | null = null;
        try {
            const dom = new JSDOM(`<root${declarations}>${fragment}</root>`, { contentType: 'text/xml' });
            const node = dom.window.document.documentElement.firstElementChild;
            const latex = node ? ommlElementToLatex(node) : '';
            if (node && latex) equation = { latex, text: ommlElementToText(node), display, ...(usesOnlyMathAndWordPrefixes(fragment) ? { omml: fragment } : {}) };
        } catch {
            equation = null;
        }
        if (!equation) return fragment;
        equations.push(equation);
        const run = placeholderRun(display, equations.length - 1);
        return inParagraph ? run : `<w:p>${run}</w:p>`;
    };
    // Display equations first (each <m:oMathPara> wraps one or more <m:oMath>), then inline ones.
    let xml = documentXml.replace(/<m:oMathPara\b[\s\S]*?<\/m:oMathPara>/g, (match, offset: number, whole: string) =>
        replace(match, true, isInsideParagraph(whole, offset)));
    xml = xml.replace(/<m:oMath\b[^>]*>[\s\S]*?<\/m:oMath>/g, (match, offset: number, whole: string) =>
        replace(match, false, isInsideParagraph(whole, offset)));
    return { xml, equations };
}

export function replaceEquationPlaceholders(text: string, equations: ExtractedEquation[], render: (equation: ExtractedEquation) => string): string {
    return text.replace(EQUATION_PLACEHOLDER, (match, _display: string, index: string) => {
        const equation = equations[Number(index)];
        return equation ? render(equation) : match;
    });
}

type Block = { type: string; text?: string; metadata?: Record<string, unknown> };

const ONLY_EQUATIONS = /^((?:⟦EQD?:\d+⟧\s*)+)(?:#?\s*\(\s*(\d+)\s*\))?$/;

/** The equation(s) and number of a text made only of equation placeholders plus an optional "(n)". */
function standaloneEquation(text: string, equations: ExtractedEquation[]): { latex: string; omml?: string; number?: number } | null {
    const match = ONLY_EQUATIONS.exec(text.trim());
    if (!match) return null;
    const found = [...match[1].matchAll(EQUATION_PLACEHOLDER)].map(m => equations[Number(m[2])]).filter(Boolean);
    if (!found.length) return null;
    let latex = found.map(eq => eq.latex).join(' \\quad ');
    let number = match[2] ? Number(match[2]) : undefined;
    // Word's own numbering syntax: "…#(1)" typed at the end of the equation.
    const hashNumber = /\s*\\#\s*\\?\(\s*(\d+)\s*\\?\)\s*$/.exec(latex) ?? /\s*\\#\s*\\left\(\s*(\d+)\s*\\right\)\s*$/.exec(latex);
    if (hashNumber) {
        latex = latex.slice(0, hashNumber.index).trim();
        number ??= Number(hashNumber[1]);
    }
    return { latex, ...(found.length === 1 && found[0].omml && !hashNumber ? { omml: found[0].omml } : {}), ...(number !== undefined ? { number } : {}) };
}

function equationBlock(found: { latex: string; omml?: string; number?: number }): Block {
    const metadata: Record<string, unknown> = {};
    if (found.number !== undefined) metadata.number = found.number;
    // The exporter re-emits the original OMML while the LaTeX is still the imported one.
    if (found.omml) Object.assign(metadata, { omml: found.omml, ommlLatex: found.latex });
    return { type: 'Equation', text: found.latex, ...(Object.keys(metadata).length ? { metadata } : {}) };
}

/** Cells of a one-row table laid out as "equation | (n)" (with optional empty spacer cells). */
function tableEquation(text: string, equations: ExtractedEquation[]) {
    const rows = text.split('\n').filter(line => !/^\|\s*(?:---\s*\|\s*)+$/.test(line));
    if (rows.length !== 1) return null;
    const cells = rows[0].replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim()).filter(Boolean);
    if (cells.length < 1 || cells.length > 2) return null;
    const numberCell = cells.length === 2 ? /^\(\s*(\d+)\s*\)$/.exec(cells[1]) : null;
    if (cells.length === 2 && !numberCell) return null;
    return standaloneEquation(`${cells[0]}${numberCell ? ` (${numberCell[1]})` : ''}`, equations);
}

/**
 * Turns placeholders in imported blocks into equations, one block in → one block out
 * (block indices stay valid for comment anchors). A paragraph or a layout table holding
 * only an equation becomes an Equation block; an equation inside text becomes inline text.
 */
export function applyEquationsToBlocks(blocks: Block[], equations: ExtractedEquation[]): Block[] {
    if (!equations.length) return blocks;
    const inline = (text: string, inTable: boolean) => replaceEquationPlaceholders(text, equations, eq => inTable ? eq.text.replace(/\|/g, '\\|') : eq.text);
    return blocks.map(block => {
        if (typeof block.text !== 'string' || !block.text.includes('⟦EQ')) return block;
        const standalone = block.type === 'Paragraph' ? standaloneEquation(block.text, equations)
            : block.type === 'Table' ? tableEquation(block.text, equations) : null;
        if (standalone) return equationBlock(standalone);
        return {
            ...block,
            text: inline(block.text, block.type === 'Table'),
            ...(block.metadata ? { metadata: Object.fromEntries(Object.entries(block.metadata).map(([key, value]) => [key, typeof value === 'string' ? inline(value, false) : value])) } : {}),
        };
    });
}
