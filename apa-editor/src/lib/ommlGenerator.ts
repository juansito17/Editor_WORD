/**
 * ommlGenerator.ts
 * Converts a simple LaTeX-like math string to OMML (Office Math Markup Language)
 * and builds the full OOXML fragment for an APA 7 equation block.
 *
 * Supported LaTeX subset:
 *   Variables:        x, y, n  (single letters → italic by default)
 *   Greek:            \alpha \beta \gamma \delta \epsilon \theta \lambda \mu
 *                     \nu \xi \pi \rho \sigma \tau \phi \chi \psi \omega
 *                     \Gamma \Delta \Theta \Lambda \Pi \Sigma \Phi \Psi \Omega
 *   Operators:        + - = < > \times \div \pm \leq \geq \neq \approx \infty \cdot
 *   Fractions:        \frac{num}{den}
 *   Superscript:      x^{exp}  or  x^e
 *   Subscript:        x_{sub}  or  x_s
 *   Sub+Sup:          x_{sub}^{sup}
 *   Square root:      \sqrt{expr}
 *   N-ary:            \sum_{lo}^{hi} \prod_{lo}^{hi} \int_{lo}^{hi}
 *   Delimiters:       \left( \right)  \left[ \right]  \left\{ \right\}
 *   Text (upright):   \text{...}
 *   Spacing:          \,  \;  \quad  (converted to thin/medium/em space)
 *   Bold:             \mathbf{...}
 */

// ─── OMML namespace ───────────────────────────────────────────────────────────


// ─── Greek + special character map ────────────────────────────────────────────

const GREEK: Record<string, string> = {
    alpha: '\u03B1', beta: '\u03B2', gamma: '\u03B3', delta: '\u03B4',
    epsilon: '\u03B5', zeta: '\u03B6', eta: '\u03B7', theta: '\u03B8',
    iota: '\u03B9', kappa: '\u03BA', lambda: '\u03BB', mu: '\u03BC',
    nu: '\u03BD', xi: '\u03BE', pi: '\u03C0', rho: '\u03C1',
    sigma: '\u03C3', tau: '\u03C4', phi: '\u03C6', chi: '\u03C7',
    psi: '\u03C8', omega: '\u03C9',
    Gamma: '\u0393', Delta: '\u0394', Theta: '\u0398', Lambda: '\u039B',
    Pi: '\u03A0', Sigma: '\u03A3', Phi: '\u03A6', Psi: '\u03A8', Omega: '\u03A9',
    varepsilon: '\u03B5', varphi: '\u03C6', varsigma: '\u03C2',
};

const OPERATORS: Record<string, string> = {
    times: '\u00D7', div: '\u00F7', pm: '\u00B1', mp: '\u2213',
    leq: '\u2264', geq: '\u2265', neq: '\u2260', approx: '\u2248',
    infty: '\u221E', cdot: '\u22C5', ldots: '\u2026', cdots: '\u22EF',
    to: '\u2192', rightarrow: '\u2192', leftarrow: '\u2190',
    Rightarrow: '\u21D2', Leftarrow: '\u21D0', leftrightarrow: '\u2194',
    partial: '\u2202', nabla: '\u2207', forall: '\u2200', exists: '\u2203',
    in: '\u2208', notin: '\u2209', subset: '\u2282', subseteq: '\u2286',
    cup: '\u222A', cap: '\u2229', emptyset: '\u2205',
    sim: '\u223C', cong: '\u2245', equiv: '\u2261',
    circ: '\u2218', bullet: '\u2219', ast: '\u2217',
    lfloor: '\u230A', rfloor: '\u230B', lceil: '\u2308', rceil: '\u2309',
    hat: '\u0302', bar: '\u0305', vec: '\u20D7',
    prime: '\u2032', dagger: '\u2020',
};

// ─── Tokenizer ────────────────────────────────────────────────────────────────

type Token =
    | { type: 'cmd'; value: string }    // \frac, \alpha, etc.
    | { type: 'lbrace' }               // {
    | { type: 'rbrace' }               // }
    | { type: 'sup' }                  // ^
    | { type: 'sub' }                  // _
    | { type: 'char'; value: string }  // any other character

function tokenize(latex: string): Token[] {
    const tokens: Token[] = [];
    let i = 0;
    while (i < latex.length) {
        const ch = latex[i];
        if (ch === '\\') {
            // Read command name (letters only) or single char
            let j = i + 1;
            if (j < latex.length && /[a-zA-Z]/.test(latex[j])) {
                while (j < latex.length && /[a-zA-Z]/.test(latex[j])) j++;
                tokens.push({ type: 'cmd', value: latex.slice(i + 1, j) });
            } else if (j < latex.length) {
                tokens.push({ type: 'cmd', value: latex[j] });
                j++;
            }
            i = j;
        } else if (ch === '{') {
            tokens.push({ type: 'lbrace' });
            i++;
        } else if (ch === '}') {
            tokens.push({ type: 'rbrace' });
            i++;
        } else if (ch === '^') {
            tokens.push({ type: 'sup' });
            i++;
        } else if (ch === '_') {
            tokens.push({ type: 'sub' });
            i++;
        } else if (ch === ' ' || ch === '\t' || ch === '\n') {
            // Ignore whitespace between tokens (LaTeX ignores it)
            i++;
        } else {
            tokens.push({ type: 'char', value: ch });
            i++;
        }
    }
    return tokens;
}

// ─── AST ─────────────────────────────────────────────────────────────────────

type MathNode =
    | { kind: 'run'; text: string; style: 'i' | 'b' | 'p' | 'bi' }
    | { kind: 'frac'; num: MathNode[]; den: MathNode[] }
    | { kind: 'sqrt'; content: MathNode[] }
    | { kind: 'sup'; base: MathNode; exp: MathNode[] }
    | { kind: 'sub'; base: MathNode; sub: MathNode[] }
    | { kind: 'subsup'; base: MathNode; sub: MathNode[]; sup: MathNode[] }
    | { kind: 'nary'; chr: string; limLoc: 'subSup' | 'undOvr'; sub?: MathNode[]; sup?: MathNode[]; content: MathNode[] }
    | { kind: 'delim'; open: string; close: string; content: MathNode[] }
    | { kind: 'acc'; chr: string; content: MathNode[] }  // accent (\hat, \bar)
    | { kind: 'group'; children: MathNode[] };

// ─── Parser ───────────────────────────────────────────────────────────────────

class Parser {
    private pos = 0;
    constructor(private tokens: Token[]) { }

    peek(): Token | undefined { return this.tokens[this.pos]; }
    consume(): Token { return this.tokens[this.pos++]; }
    expect(type: Token['type']): Token {
        const t = this.consume();
        if (t.type !== type) throw new Error(`Expected ${type}, got ${t.type}`);
        return t;
    }

    /** Parse a group {...} or single token */
    parseGroup(): MathNode[] {
        const t = this.peek();
        if (!t) return [];
        if (t.type === 'lbrace') {
            this.consume(); // {
            const nodes: MathNode[] = [];
            while (this.peek() && this.peek()!.type !== 'rbrace') {
                nodes.push(...this.parseOne());
            }
            if (this.peek()?.type === 'rbrace') this.consume(); // }
            return nodes;
        }
        return this.parseOne();
    }

    /** Parse a single node (may produce multiple if followed by sub/sup) */
    parseOne(): MathNode[] {
        const t = this.peek();
        if (!t) return [];

        let base: MathNode | null = null;

        if (t.type === 'cmd') {
            this.consume();
            base = this.parseCommand(t.value);
        } else if (t.type === 'char') {
            this.consume();
            // Digits and operators are upright; letters are italic
            const style: 'i' | 'p' = /[a-zA-Z]/.test(t.value) ? 'i' : 'p';
            base = { kind: 'run', text: t.value, style };
        } else if (t.type === 'lbrace') {
            const children = this.parseGroup();
            base = { kind: 'group', children };
        } else {
            this.consume();
            return [];
        }

        if (!base) return [];

        // Check for sub/sup after base
        let sub: MathNode[] | undefined;
        let sup: MathNode[] | undefined;

        if (this.peek()?.type === 'sub') {
            this.consume();
            sub = this.parseGroup();
        }
        if (this.peek()?.type === 'sup') {
            this.consume();
            sup = this.parseGroup();
        }
        // Also handle sub after sup
        if (sup && !sub && this.peek()?.type === 'sub') {
            this.consume();
            sub = this.parseGroup();
        }

        if (sub && sup) return [{ kind: 'subsup', base, sub, sup }];
        if (sub) return [{ kind: 'sub', base, sub }];
        if (sup) return [{ kind: 'sup', base, exp: sup }];
        return [base];
    }

    parseCommand(cmd: string): MathNode {
        // Greek letters
        if (GREEK[cmd]) return { kind: 'run', text: GREEK[cmd], style: 'i' };
        // Operators / symbols
        if (OPERATORS[cmd]) return { kind: 'run', text: OPERATORS[cmd], style: 'p' };

        switch (cmd) {
            case 'frac': {
                const num = this.parseGroup();
                const den = this.parseGroup();
                return { kind: 'frac', num, den };
            }
            case 'sqrt': {
                const content = this.parseGroup();
                return { kind: 'sqrt', content };
            }
            case 'text':
            case 'mathrm':
            case 'operatorname': {
                const content = this.parseGroup();
                const text = content.map(n => n.kind === 'run' ? n.text : '').join('');
                return { kind: 'run', text, style: 'p' };
            }
            case 'mathbf':
            case 'boldsymbol': {
                const content = this.parseGroup();
                const text = content.map(n => n.kind === 'run' ? n.text : '').join('');
                return { kind: 'run', text, style: 'b' };
            }
            case 'mathit': {
                const content = this.parseGroup();
                const text = content.map(n => n.kind === 'run' ? n.text : '').join('');
                return { kind: 'run', text, style: 'i' };
            }
            case 'hat':
            case 'bar':
            case 'tilde':
            case 'vec': {
                const accMap: Record<string, string> = {
                    hat: '\u0302', bar: '\u0305', tilde: '\u0303', vec: '\u20D7',
                };
                const content = this.parseGroup();
                return { kind: 'acc', chr: accMap[cmd] ?? '\u0302', content };
            }
            case 'sum': return this.parseNary('\u2211', 'subSup');
            case 'prod': return this.parseNary('\u220F', 'subSup');
            case 'int': return this.parseNary('\u222B', 'subSup');
            case 'oint': return this.parseNary('\u222E', 'subSup');
            case 'iint': return this.parseNary('\u222C', 'subSup');
            case 'iiint': return this.parseNary('\u222D', 'subSup');
            case 'left': return this.parseDelim();
            case 'right': return { kind: 'run', text: '', style: 'p' }; // consumed by parseDelim
            case ',': return { kind: 'run', text: '\u2009', style: 'p' };  // thin space
            case ';': return { kind: 'run', text: '\u2005', style: 'p' };  // four-per-em
            case 'quad': return { kind: 'run', text: '\u2003', style: 'p' }; // em space
            case 'qquad': return { kind: 'run', text: '\u2003\u2003', style: 'p' };
            case ' ': return { kind: 'run', text: ' ', style: 'p' };
            case 'lvert': return { kind: 'run', text: '|', style: 'p' };
            case 'rvert': return { kind: 'run', text: '|', style: 'p' };
            case 'lVert': return { kind: 'run', text: '\u2016', style: 'p' };
            case 'rVert': return { kind: 'run', text: '\u2016', style: 'p' };
            case 'sin': case 'cos': case 'tan': case 'cot':
            case 'sec': case 'csc': case 'log': case 'ln':
            case 'exp': case 'max': case 'min': case 'lim':
            case 'det': case 'Pr':
                return { kind: 'run', text: cmd, style: 'p' };
            default:
                // Unknown command — render as plain text
                return { kind: 'run', text: '\\' + cmd, style: 'p' };
        }
    }

    parseNary(chr: string, limLoc: 'subSup' | 'undOvr'): MathNode {
        let sub: MathNode[] | undefined;
        let sup: MathNode[] | undefined;
        if (this.peek()?.type === 'sub') { this.consume(); sub = this.parseGroup(); }
        if (this.peek()?.type === 'sup') { this.consume(); sup = this.parseGroup(); }
        if (sup && !sub && this.peek()?.type === 'sub') { this.consume(); sub = this.parseGroup(); }
        // content: rest of expression (until end)
        const content = this.parseGroup();
        return { kind: 'nary', chr, limLoc, sub, sup, content };
    }

    parseDelim(): MathNode {
        // \left<delim> ... \right<delim>
        const openTok = this.peek();
        let open = '(';
        let close = ')';
        if (openTok?.type === 'char') { open = openTok.value; this.consume(); }
        else if (openTok?.type === 'cmd') {
            const map: Record<string, string> = { '[': '[', ']': ']', '{': '{', '}': '}', '(': '(', ')': ')' };
            open = map[openTok.value] ?? openTok.value;
            this.consume();
        }
        // Determine matching close
        const closeMap: Record<string, string> = { '(': ')', '[': ']', '{': '}', '|': '|', '\u2016': '\u2016' };
        close = closeMap[open] ?? ')';

        const content: MathNode[] = [];
        while (this.peek()) {
            const t = this.peek()!;
            if (t.type === 'cmd' && t.value === 'right') {
                this.consume(); // \right
                // Consume the closing delimiter token
                if (this.peek()?.type === 'char' || this.peek()?.type === 'cmd') this.consume();
                break;
            }
            content.push(...this.parseOne());
        }
        return { kind: 'delim', open, close, content };
    }

    parseAll(): MathNode[] {
        const nodes: MathNode[] = [];
        while (this.pos < this.tokens.length) {
            nodes.push(...this.parseOne());
        }
        return nodes;
    }
}

function parseLatex(latex: string): MathNode[] {
    const tokens = tokenize(latex);
    return new Parser(tokens).parseAll();
}

// ─── OMML Emitter ─────────────────────────────────────────────────────────────

function xmlEsc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function emitNodes(nodes: MathNode[]): string {
    return nodes.map(emitNode).join('');
}

function emitNode(n: MathNode): string {
    switch (n.kind) {
        case 'run': {
            const sty = n.style === 'p' ? '' : `<m:rPr><m:sty m:val="${n.style}"/></m:rPr>`;
            // Preserve spaces with xml:space
            const spaceAttr = n.text.includes(' ') ? ' xml:space="preserve"' : '';
            return `<m:r>${sty}<m:t${spaceAttr}>${xmlEsc(n.text)}</m:t></m:r>`;
        }
        case 'group':
            return emitNodes(n.children);
        case 'frac':
            return `<m:f><m:fPr><m:type m:val="bar"/></m:fPr><m:num>${emitNodes(n.num)}</m:num><m:den>${emitNodes(n.den)}</m:den></m:f>`;
        case 'sqrt':
            return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${emitNodes(n.content)}</m:e></m:rad>`;
        case 'sup':
            return `<m:sSup><m:e>${emitNode(n.base)}</m:e><m:sup>${emitNodes(n.exp)}</m:sup></m:sSup>`;
        case 'sub':
            return `<m:sSub><m:e>${emitNode(n.base)}</m:e><m:sub>${emitNodes(n.sub)}</m:sub></m:sSub>`;
        case 'subsup':
            return `<m:sSubSup><m:e>${emitNode(n.base)}</m:e><m:sub>${emitNodes(n.sub)}</m:sub><m:sup>${emitNodes(n.sup)}</m:sup></m:sSubSup>`;
        case 'nary': {
            const subXml = n.sub ? `<m:sub>${emitNodes(n.sub)}</m:sub>` : '<m:sub/>';
            const supXml = n.sup ? `<m:sup>${emitNodes(n.sup)}</m:sup>` : '<m:sup/>';
            return `<m:nary><m:naryPr><m:chr m:val="${xmlEsc(n.chr)}"/><m:limLoc m:val="${n.limLoc}"/><m:subHide m:val="${n.sub ? '0' : '1'}"/><m:supHide m:val="${n.sup ? '0' : '1'}"/></m:naryPr>${subXml}${supXml}<m:e>${emitNodes(n.content)}</m:e></m:nary>`;
        }
        case 'delim': {
            const begChr = n.open === '(' ? '' : ` m:val="${xmlEsc(n.open)}"`;
            const endChr = n.close === ')' ? '' : ` m:val="${xmlEsc(n.close)}"`;
            return `<m:d><m:dPr><m:begChr${begChr}/><m:endChr${endChr}/></m:dPr><m:e>${emitNodes(n.content)}</m:e></m:d>`;
        }
        case 'acc':
            return `<m:acc><m:accPr><m:chr m:val="${xmlEsc(n.chr)}"/></m:accPr><m:e>${emitNodes(n.content)}</m:e></m:acc>`;
        default:
            return '';
    }
}

/** Converts a LaTeX string to an OMML <m:oMath> inner content string */
/**
 * Pre-processes markdown-style formatting that the AI may emit before proper LaTeX parsing.
 * Converts **bold** → \mathbf{...} and *italic* → bare text (letters are italic by default in math).
 * Also handles common APA shortcuts like \cdot written as ⋅ or ×.
 */
function preprocessLatex(latex: string): string {
    // **bold** → \mathbf{content}
    let result = latex.replace(/\*\*([^*]+)\*\*/g, '\\mathbf{$1}');
    // *italic* → just the content (single letters are already italic in math mode)
    result = result.replace(/\*([^*\s][^*]*[^*\s]|\S)\*/g, '$1');
    // Lone * not part of ** or *...* → multiplication, render as \cdot
    result = result.replace(/(?<!\*)\*(?!\*)/g, '\\cdot ');
    return result;
}

export function latexToOmmlInner(latex: string): string {
    try {
        const preprocessed = preprocessLatex(latex.trim());
        const ast = parseLatex(preprocessed);
        return emitNodes(ast);
    } catch {
        // Fallback: render as plain text
        return `<m:r><m:t xml:space="preserve">${xmlEsc(latex)}</m:t></m:r>`;
    }
}

// ─── APA 7 equation XML builders ─────────────────────────────────────────────

// xmlns:m is injected into the <w:document> root by docxGenerator during post-processing.
// Child elements do NOT redeclare it — root-level declaration covers the whole document.
const SPACING_XML = `<w:spacing w:line="480" w:lineRule="auto" w:before="0" w:after="0"/>`;
const NO_BORDER_ATTRS = `w:val="none" w:sz="0" w:space="0" w:color="auto"`;
const NO_BORDERS_XML = `<w:tblBorders><w:top ${NO_BORDER_ATTRS}/><w:left ${NO_BORDER_ATTRS}/><w:bottom ${NO_BORDER_ATTRS}/><w:right ${NO_BORDER_ATTRS}/><w:insideH ${NO_BORDER_ATTRS}/><w:insideV ${NO_BORDER_ATTRS}/></w:tblBorders>`;
const NO_CELL_BORDERS_XML = `<w:tcBorders><w:top ${NO_BORDER_ATTRS}/><w:left ${NO_BORDER_ATTRS}/><w:bottom ${NO_BORDER_ATTRS}/><w:right ${NO_BORDER_ATTRS}/></w:tcBorders>`;

// Page text width in twips for a standard Letter/A4 page with 1-inch margins: ~9360 twips
// 3-column symmetric layout: left spacer = right number col → equation is truly centered on page
// left ≈ 12% (1123), center ≈ 76% (7114), right ≈ 12% (1123)
const COL_SIDE_TWIPS = 1123;
const COL_EQ_TWIPS = 7114;
const COL_NUM_TWIPS = 1123;

export const OMML_NAMESPACE = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

/**
 * Builds the full OOXML fragment (w:p or w:tbl) for an APA 7 equation.
 * - Numbered: 2-column invisible table — equation centered (88%) + (N) right-aligned (12%)
 * - Unnumbered: single centered paragraph with oMathPara
 *
 * Assumes xmlns:m is already declared on <w:document> root (injected by docxGenerator).
 */
export function buildEquationXml(latex: string, equationNumber?: number | null): string {
    const ommlContent = latexToOmmlInner(latex);

    const oMathPara = [
        `<m:oMathPara>`,
        `<m:oMathParaPr><m:jc m:val="centerGroup"/></m:oMathParaPr>`,
        `<m:oMath>${ommlContent}</m:oMath>`,
        `</m:oMathPara>`,
    ].join('');

    const eqParagraph = [
        `<w:p>`,
        `<w:pPr>${SPACING_XML}<w:jc w:val="center"/></w:pPr>`,
        oMathPara,
        `</w:p>`,
    ].join('');

    if (equationNumber == null) {
        return eqParagraph;
    }

    // Numbered: invisible 2-column table
    const numParagraph = [
        `<w:p>`,
        `<w:pPr>${SPACING_XML}<w:jc w:val="right"/></w:pPr>`,
        `<w:r><w:t xml:space="preserve">(${equationNumber})</w:t></w:r>`,
        `</w:p>`,
    ].join('');

    // 3-column symmetric table: [spacer | equation centered | number right]
    // spacer = same width as number column → equation is truly centered on the full text width
    const spacerParagraph = `<w:p><w:pPr>${SPACING_XML}</w:pPr></w:p>`;

    return [
        `<w:tbl>`,
        `<w:tblPr>`,
        `<w:tblW w:w="5000" w:type="pct"/>`,
        NO_BORDERS_XML,
        `</w:tblPr>`,
        `<w:tblGrid>`,
        `<w:gridCol w:w="${COL_SIDE_TWIPS}"/>`,
        `<w:gridCol w:w="${COL_EQ_TWIPS}"/>`,
        `<w:gridCol w:w="${COL_NUM_TWIPS}"/>`,
        `</w:tblGrid>`,
        `<w:tr>`,
        `<w:tc><w:tcPr><w:tcW w:w="600" w:type="pct"/>${NO_CELL_BORDERS_XML}<w:vAlign w:val="center"/></w:tcPr>`,
        spacerParagraph,
        `</w:tc>`,
        `<w:tc><w:tcPr><w:tcW w:w="3800" w:type="pct"/>${NO_CELL_BORDERS_XML}<w:vAlign w:val="center"/></w:tcPr>`,
        eqParagraph,
        `</w:tc>`,
        `<w:tc><w:tcPr><w:tcW w:w="600" w:type="pct"/>${NO_CELL_BORDERS_XML}<w:vAlign w:val="center"/></w:tcPr>`,
        numParagraph,
        `</w:tc>`,
        `</w:tr>`,
        `</w:tbl>`,
    ].join('');
}

/** Unique marker embedded in placeholder paragraphs during docx generation.
 *  Uses only ASCII-safe characters — null bytes (\x00) are invalid in XML. */
export const EQ_PLACEHOLDER_PREFIX = '__OMML_EQ_';

/** Builds the placeholder text for equation index */
export function eqPlaceholderText(index: number): string {
    return `${EQ_PLACEHOLDER_PREFIX}${index}__`;
}
