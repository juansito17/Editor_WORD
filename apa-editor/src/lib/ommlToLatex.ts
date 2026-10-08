/**
 * ommlToLatex.ts
 * Converts Office Math (OMML, the <m:oMath> markup Word stores equations in) to LaTeX,
 * so a chat attachment exposes formulas to the model instead of dropping them.
 *
 * Covers the OMML structures Word's equation editor produces: fractions, scripts,
 * radicals, n-ary operators, delimiters, functions, limits, accents, bars, group
 * characters, boxes, matrices and equation arrays. Unknown elements degrade to the
 * conversion of their children, so no text is lost.
 *
 * The output never contains a raw `|` (it uses \vert / \Vert), so it can be placed
 * inside a Markdown table cell unchanged.
 */

export const OMML_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const SYMBOLS: Record<string, string> = {
    // Greek
    'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\varepsilon', 'ϵ': '\\epsilon',
    'ζ': '\\zeta', 'η': '\\eta', 'θ': '\\theta', 'ϑ': '\\vartheta', 'ι': '\\iota', 'κ': '\\kappa',
    'λ': '\\lambda', 'μ': '\\mu', 'ν': '\\nu', 'ξ': '\\xi', 'π': '\\pi', 'ϖ': '\\varpi', 'ρ': '\\rho',
    'ϱ': '\\varrho', 'σ': '\\sigma', 'ς': '\\varsigma', 'τ': '\\tau', 'υ': '\\upsilon', 'φ': '\\varphi',
    'ϕ': '\\phi', 'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega',
    'Γ': '\\Gamma', 'Δ': '\\Delta', 'Θ': '\\Theta', 'Λ': '\\Lambda', 'Ξ': '\\Xi', 'Π': '\\Pi',
    'Σ': '\\Sigma', 'Υ': '\\Upsilon', 'Φ': '\\Phi', 'Ψ': '\\Psi', 'Ω': '\\Omega',
    // Operators and relations
    '×': '\\times', '÷': '\\div', '±': '\\pm', '∓': '\\mp', '·': '\\cdot', '⋅': '\\cdot', '∗': '\\ast',
    '∘': '\\circ', '•': '\\bullet', '−': '-', '≤': '\\leq', '≥': '\\geq', '≠': '\\neq', '≈': '\\approx',
    '≡': '\\equiv', '≅': '\\cong', '∼': '\\sim', '≃': '\\simeq', '∝': '\\propto', '≪': '\\ll', '≫': '\\gg',
    '≔': '\\coloneqq', '≜': '\\triangleq', '⊥': '\\perp', '∥': '\\parallel', '∣': '\\mid',
    // Sets and logic
    '∈': '\\in', '∉': '\\notin', '∋': '\\ni', '⊂': '\\subset', '⊃': '\\supset', '⊆': '\\subseteq',
    '⊇': '\\supseteq', '∪': '\\cup', '∩': '\\cap', '∅': '\\emptyset', '∀': '\\forall', '∃': '\\exists',
    '∄': '\\nexists', '¬': '\\neg', '∧': '\\wedge', '∨': '\\vee', '⊕': '\\oplus', '⊗': '\\otimes',
    '∖': '\\setminus',
    // Arrows
    '→': '\\to', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow', '⇐': '\\Leftarrow',
    '⇔': '\\Leftrightarrow', '↦': '\\mapsto', '↑': '\\uparrow', '↓': '\\downarrow',
    '⟶': '\\longrightarrow', '⟹': '\\Longrightarrow',
    // Calculus and misc
    '∞': '\\infty', '∂': '\\partial', '∇': '\\nabla', '√': '\\surd', '∠': '\\angle', '△': '\\triangle',
    '…': '\\ldots', '⋯': '\\cdots', '⋮': '\\vdots', '⋱': '\\ddots', '′': "'", '″': "''", '°': '^{\\circ}',
    'ℓ': '\\ell', 'ℏ': '\\hbar', 'ℜ': '\\Re', 'ℑ': '\\Im', 'ℵ': '\\aleph',
    'ℝ': '\\mathbb{R}', 'ℕ': '\\mathbb{N}', 'ℤ': '\\mathbb{Z}', 'ℚ': '\\mathbb{Q}', 'ℂ': '\\mathbb{C}',
    '‖': '\\Vert', '|': '\\vert', '⟨': '\\langle', '⟩': '\\rangle',
    // Characters that are special in LaTeX
    '{': '\\{', '}': '\\}', '#': '\\#', '$': '\\$', '%': '\\%', '&': '\\&', '_': '\\_',
    '\\': '\\backslash', '~': '\\sim', '^': '\\hat{}',
    ' ': '~', ' ': '\\,', ' ': '\\;', ' ': '\\quad',
};

const NARY: Record<string, string> = {
    '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint',
    '∮': '\\oint', '∯': '\\oiint', '⋃': '\\bigcup', '⋂': '\\bigcap', '⋁': '\\bigvee', '⋀': '\\bigwedge',
    '⨁': '\\bigoplus', '⨂': '\\bigotimes',
};

const ACCENTS: Record<string, string> = {
    '̂': '\\hat', '̃': '\\tilde', '̄': '\\bar', '̅': '\\bar', '⃗': '\\vec',
    '̇': '\\dot', '̈': '\\ddot', '⃛': '\\dddot', '́': '\\acute', '̀': '\\grave',
    '̆': '\\breve', '̌': '\\check', '⃖': '\\overleftarrow', '⃡': '\\overleftrightarrow',
};

const DELIMITERS: Record<string, string> = {
    '(': '(', ')': ')', '[': '[', ']': ']', '{': '\\{', '}': '\\}', '|': '\\vert', '‖': '\\Vert',
    '⟨': '\\langle', '⟩': '\\rangle', '⌈': '\\lceil', '⌉': '\\rceil', '⌊': '\\lfloor', '⌋': '\\rfloor',
    '〈': '\\langle', '〉': '\\rangle', '': '.',
};

const FUNCTIONS = new Set([
    'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'coth',
    'log', 'ln', 'lg', 'exp', 'lim', 'liminf', 'limsup', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker',
    'deg', 'gcd', 'arg', 'Pr', 'hom',
]);

function children(node: Element): Element[] {
    return Array.from(node.children);
}

function child(node: Element, name: string): Element | undefined {
    return children(node).find(c => c.namespaceURI === OMML_NS && c.localName === name);
}

/** Value of `<m:xPr><m:prop m:val="…"/></m:xPr>`; null when the property is absent. */
function prop(node: Element, prName: string, name: string): string | null {
    const pr = child(node, prName);
    const el = pr && child(pr, name);
    if (!el) return null;
    return el.getAttributeNS(OMML_NS, 'val') ?? el.getAttribute('m:val') ?? '';
}

function isOn(value: string | null): boolean {
    return value !== null && value !== '0' && value !== 'off' && value !== 'false';
}

/** Mathematical alphanumeric symbols (𝑥, 𝐀…) are styled letters: keep the base letter. */
function normalizeChar(ch: string): string {
    const code = ch.codePointAt(0) ?? 0;
    return code >= 0x1D400 && code <= 0x1D7FF ? ch.normalize('NFKC') : ch;
}

function escapeText(text: string, inTextMode: boolean): string {
    let out = '';
    for (const raw of Array.from(text)) {
        const ch = inTextMode ? raw : normalizeChar(raw);
        if (inTextMode) {
            out += /[{}#$%&_\\]/.test(ch) ? (ch === '\\' ? '\\textbackslash{}' : `\\${ch}`) : ch;
            continue;
        }
        const mapped = SYMBOLS[ch];
        // A trailing space keeps a command from swallowing the next letter (\alpha x, not \alphax).
        out += mapped ? (/^\\[A-Za-z]+$/.test(mapped) ? `${mapped} ` : mapped) : ch;
    }
    return out;
}

function group(latex: string): string {
    const trimmed = latex.trim();
    return `{${trimmed}}`;
}

/** Wraps a base in braces only when it is more than one token, so `x^{2}` stays readable. */
function base(latex: string): string {
    const trimmed = latex.trim();
    return /^(?:[A-Za-z0-9]|\\[A-Za-z]+)$/.test(trimmed) ? trimmed : `{${trimmed}}`;
}

function run(node: Element): string {
    let text = '';
    for (const c of children(node)) {
        if (c.localName === 't') text += c.textContent ?? '';
        else if (c.localName === 'tab') text += ' ';
        else if (c.localName === 'br') text += ' \\\\ ';
    }
    if (!text) return '';
    // m:nor marks "normal text" typed inside the equation.
    if (isOn(prop(node, 'rPr', 'nor'))) return `\\text{${escapeText(text, true)}}`;
    const style = prop(node, 'rPr', 'sty');
    const scr = prop(node, 'rPr', 'scr');
    let latex = escapeText(text, false);
    if (FUNCTIONS.has(text.trim())) return `\\${text.trim()} `;
    if (style === 'p' && /^[A-Za-z]{2,}$/.test(text)) latex = `\\mathrm{${text}}`;
    else if (style === 'b' || style === 'bi') latex = `\\mathbf{${latex}}`;
    if (scr === 'double-struck') latex = `\\mathbb{${latex}}`;
    else if (scr === 'script') latex = `\\mathcal{${latex}}`;
    else if (scr === 'fraktur') latex = `\\mathfrak{${latex}}`;
    return latex;
}

function content(node: Element | undefined): string {
    if (!node) return '';
    return children(node).map(convert).join('');
}

function delimiter(ch: string | null, fallback: string): string {
    const value = ch === null ? fallback : ch;
    return DELIMITERS[value] ?? escapeText(value, false).trim();
}

function convert(node: Element): string {
    if (node.namespaceURI === W_NS) {
        // A plain Word run inside an equation (text typed outside math mode).
        if (node.localName === 'r') {
            const text = Array.from(node.getElementsByTagNameNS(W_NS, 't')).map(t => t.textContent ?? '').join('');
            return text ? `\\text{${escapeText(text, true)}}` : '';
        }
        return content(node);
    }
    if (node.namespaceURI !== OMML_NS) return content(node);
    const name = node.localName;
    if (name.endsWith('Pr')) return '';

    switch (name) {
        case 'r':
            return run(node);
        case 'f': {
            const num = content(child(node, 'num'));
            const den = content(child(node, 'den'));
            const type = prop(node, 'fPr', 'type');
            if (type === 'lin') return `${base(num)}/${base(den)}`;
            if (type === 'noBar') return `\\genfrac{}{}{0pt}{}${group(num)}${group(den)}`;
            return `\\frac${group(num)}${group(den)}`;
        }
        case 'sSup':
            return `${base(content(child(node, 'e')))}^${group(content(child(node, 'sup')))}`;
        case 'sSub':
            return `${base(content(child(node, 'e')))}_${group(content(child(node, 'sub')))}`;
        case 'sSubSup':
            return `${base(content(child(node, 'e')))}_${group(content(child(node, 'sub')))}^${group(content(child(node, 'sup')))}`;
        case 'sPre':
            return `{}_${group(content(child(node, 'sub')))}^${group(content(child(node, 'sup')))}${base(content(child(node, 'e')))}`;
        case 'rad': {
            const deg = content(child(node, 'deg')).trim();
            const e = content(child(node, 'e'));
            return deg && !isOn(prop(node, 'radPr', 'degHide')) ? `\\sqrt[${deg}]${group(e)}` : `\\sqrt${group(e)}`;
        }
        case 'nary': {
            const chr = prop(node, 'naryPr', 'chr') ?? '∫';
            const op = NARY[chr] ?? escapeText(chr, false).trim();
            const sub = isOn(prop(node, 'naryPr', 'subHide')) ? '' : content(child(node, 'sub')).trim();
            const sup = isOn(prop(node, 'naryPr', 'supHide')) ? '' : content(child(node, 'sup')).trim();
            const limits = prop(node, 'naryPr', 'limLoc') === 'undOvr' && /int/.test(op) ? '\\limits' : '';
            return `${op}${limits}${sub ? `_${group(sub)}` : ''}${sup ? `^${group(sup)}` : ''} ${content(child(node, 'e'))}`;
        }
        case 'd': {
            const open = delimiter(prop(node, 'dPr', 'begChr'), '(');
            const close = delimiter(prop(node, 'dPr', 'endChr'), ')');
            const sepChr = prop(node, 'dPr', 'sepChr');
            const separator = sepChr === null ? '\\vert' : delimiter(sepChr, '|');
            const parts = children(node).filter(c => c.namespaceURI === OMML_NS && c.localName === 'e').map(content);
            const body = parts.join(` \\middle${separator === '.' ? '.' : separator} `);
            return `\\left${open} ${body} \\right${close}`;
        }
        case 'func': {
            const fn = content(child(node, 'fName')).trim();
            const plain = fn.replace(/^\\mathrm\{(.+)\}$/, '$1');
            const head = FUNCTIONS.has(plain) ? `\\${plain}` : /^[A-Za-z]{2,}$/.test(plain) ? `\\operatorname{${plain}}` : fn;
            return `${head} ${content(child(node, 'e'))}`;
        }
        case 'limLow': {
            const e = content(child(node, 'e')).trim();
            const lim = content(child(node, 'lim'));
            const plain = e.replace(/^\\mathrm\{(.+)\}$/, '$1').replace(/^\\/, '');
            return FUNCTIONS.has(plain) ? `\\${plain}_${group(lim)}` : `\\underset${group(lim)}${group(e)}`;
        }
        case 'limUpp':
            return `\\overset${group(content(child(node, 'lim')))}${group(content(child(node, 'e')))}`;
        case 'acc': {
            const chr = prop(node, 'accPr', 'chr') ?? '̂';
            return `${ACCENTS[chr] ?? '\\hat'}${group(content(child(node, 'e')))}`;
        }
        case 'bar':
            return `${prop(node, 'barPr', 'pos') === 'top' ? '\\overline' : '\\underline'}${group(content(child(node, 'e')))}`;
        case 'groupChr': {
            const chr = prop(node, 'groupChrPr', 'chr') ?? '⏟';
            const top = prop(node, 'groupChrPr', 'pos') === 'top' || chr === '⏞';
            const e = group(content(child(node, 'e')));
            if (chr === '⏟' || chr === '⏞') return top ? `\\overbrace${e}` : `\\underbrace${e}`;
            if (chr === '→') return `\\overrightarrow${e}`;
            if (chr === '←') return `\\overleftarrow${e}`;
            return `${top ? '\\overset' : '\\underset'}{${escapeText(chr, false).trim()}}${e}`;
        }
        case 'borderBox':
            return `\\boxed${group(content(child(node, 'e')))}`;
        case 'm': {
            const rows = children(node).filter(c => c.namespaceURI === OMML_NS && c.localName === 'mr')
                .map(row => children(row).filter(c => c.namespaceURI === OMML_NS && c.localName === 'e').map(cell => content(cell).trim()).join(' & '));
            return `\\begin{matrix} ${rows.join(' \\\\ ')} \\end{matrix}`;
        }
        case 'eqArr': {
            const rows = children(node).filter(c => c.namespaceURI === OMML_NS && c.localName === 'e').map(e => content(e).trim());
            return `\\begin{aligned} ${rows.join(' \\\\ ')} \\end{aligned}`;
        }
        case 'phant':
            return isOn(prop(node, 'phantPr', 'show')) || prop(node, 'phantPr', 'show') === null ? content(child(node, 'e')) : '';
        case 'oMathPara':
            return children(node).filter(c => c.localName === 'oMath').map(c => content(c).trim()).join(' \\\\ ');
        default:
            // oMath, e, num, den, sub, sup, deg, lim, fName, box and anything unknown.
            return content(node);
    }
}

/** Collapses the whitespace left by command separators. */
function tidy(latex: string): string {
    return latex.replace(/\s+/g, ' ').replace(/\s+([}^_)\]])/g, '$1').replace(/([{(\[])\s+/g, '$1').trim();
}

/** Converts an `<m:oMath>` or `<m:oMathPara>` element to LaTeX (without `$` delimiters). */
export function ommlElementToLatex(node: Element): string {
    return tidy(convert(node));
}

// ─── Linear text for the editor's inline marks ───────────────────────────────

/** Letters in an equation are italic unless the run is upright (functions, units). */
function textRun(node: Element): string {
    const text = Array.from(children(node)).filter(c => c.localName === 't').map(c => c.textContent ?? '').join('');
    const chars = Array.from(text).map(normalizeChar).join('').replace(/\*/g, '∗');
    if (!chars) return '';
    if (isOn(prop(node, 'rPr', 'nor')) || prop(node, 'rPr', 'sty') === 'p' || FUNCTIONS.has(chars.trim())) return chars;
    return chars.replace(/\p{L}+/gu, letters => `*${letters}*`);
}

function textContent(node: Element | undefined): string {
    if (!node) return '';
    return children(node).map(toText).join('');
}

/** Groups a part in parentheses when it is more than one symbol, as in a linear formula. */
function textGroup(text: string): string {
    const plain = text.replace(/\*/g, '');
    return Array.from(plain).length <= 1 || /^[\p{L}\p{N}]+$/u.test(plain) ? text : `(${text})`;
}

function toText(node: Element): string {
    if (node.namespaceURI === W_NS) {
        return node.localName === 'r' ? Array.from(node.getElementsByTagNameNS(W_NS, 't')).map(t => t.textContent ?? '').join('') : textContent(node);
    }
    if (node.namespaceURI !== OMML_NS) return textContent(node);
    const name = node.localName;
    if (name.endsWith('Pr')) return '';
    const e = () => textContent(child(node, 'e'));
    switch (name) {
        case 'r': return textRun(node);
        case 'f': return `${textGroup(textContent(child(node, 'num')))}/${textGroup(textContent(child(node, 'den')))}`;
        case 'sSup': return `${e()}<sup>${textContent(child(node, 'sup'))}</sup>`;
        case 'sSub': return `${e()}<sub>${textContent(child(node, 'sub'))}</sub>`;
        case 'sSubSup': return `${e()}<sub>${textContent(child(node, 'sub'))}</sub><sup>${textContent(child(node, 'sup'))}</sup>`;
        case 'sPre': return `<sub>${textContent(child(node, 'sub'))}</sub><sup>${textContent(child(node, 'sup'))}</sup>${e()}`;
        case 'rad': {
            const deg = textContent(child(node, 'deg')).trim();
            const root = deg === '3' ? '∛' : deg === '4' ? '∜' : '√';
            return `${deg && root === '√' && !isOn(prop(node, 'radPr', 'degHide')) ? `<sup>${deg}</sup>` : ''}${root}${textGroup(e())}`;
        }
        case 'nary': {
            const chr = prop(node, 'naryPr', 'chr') ?? '∫';
            const sub = isOn(prop(node, 'naryPr', 'subHide')) ? '' : textContent(child(node, 'sub'));
            const sup = isOn(prop(node, 'naryPr', 'supHide')) ? '' : textContent(child(node, 'sup'));
            return `${chr}${sub ? `<sub>${sub}</sub>` : ''}${sup ? `<sup>${sup}</sup>` : ''} ${e()}`;
        }
        case 'd': {
            const open = prop(node, 'dPr', 'begChr') ?? '(';
            const close = prop(node, 'dPr', 'endChr') ?? ')';
            const separator = prop(node, 'dPr', 'sepChr') ?? '|';
            const parts = children(node).filter(c => c.namespaceURI === OMML_NS && c.localName === 'e').map(textContent);
            return `${open}${parts.join(separator)}${close}`;
        }
        case 'func': return `${textContent(child(node, 'fName'))} ${e()}`;
        case 'limLow': return `${e()}<sub>${textContent(child(node, 'lim'))}</sub>`;
        case 'limUpp': return `${e()}<sup>${textContent(child(node, 'lim'))}</sup>`;
        case 'acc': return `${e()}${prop(node, 'accPr', 'chr') ?? '\u0302'}`;
        case 'm':
            return `[${children(node).filter(c => c.localName === 'mr').map(row => children(row).filter(c => c.localName === 'e').map(textContent).join(', ')).join('; ')}]`;
        case 'eqArr':
            return children(node).filter(c => c.localName === 'e').map(textContent).join('; ');
        case 'oMathPara':
            return children(node).filter(c => c.localName === 'oMath').map(textContent).join('; ');
        default:
            return textContent(node);
    }
}

/** Linear form of an equation using the editor's inline marks (*italic*, <sup>, <sub>). */
export function ommlElementToText(node: Element): string {
    return toText(node).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}
