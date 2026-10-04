/**
 * Inline formatting grammar shared by the Canvas and the Word exporter.
 *
 * Both renderers used to carry their own parser (the Canvas understood
 * `***x***`, `_x_` and bare URLs, Word only `**`, `*` and `^`), so the same
 * text could look different in the editor and in the exported file. A block's
 * `text` stays a plain string, which keeps it searchable and patchable, and
 * this module is the only place that gives the marks a meaning.
 *
 * Marks:
 *   ***x***  bold + italic          **x**  bold            *x*  italic
 *   ^x^      superscript            <sup>x</sup>  superscript   <sub>x</sub>  subscript
 *   <u>x</u> underline              <s>x</s>  strikethrough     <mark>x</mark>  highlight
 *   <span style="color:#RRGGBB;background-color:#RRGGBB">x</span>
 *   [label](https://…)  link        https://…  bare link (trailing punctuation excluded)
 *
 * Marks nest (`<u>**x**</u>`, `[**x**](https://…)`). Anything that does not
 * form a complete mark stays literal text.
 */

export type InlineMarks = {
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
    superscript?: boolean;
    subscript?: boolean;
    /** `true` = default highlighter yellow, otherwise a hex colour without `#`. */
    highlight?: true | string;
    /** Text colour as hex without `#`. */
    color?: string;
    href?: string;
};

export type InlineSegment = { text: string } & InlineMarks;

type Match = { index: number; length: number; inner: string; marks: InlineMarks; recurse: boolean };
type Pattern = { re: RegExp; build: (m: RegExpExecArray) => Omit<Match, 'index' | 'length'> | null };

const MAX_NESTING = 6;
const TRAILING_URL_PUNCTUATION = /[.,:;!?]+$/;

function normalizeHex(value: string): string | undefined {
    const hex = value.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(hex)) return hex.toUpperCase();
    if (/^[0-9a-f]{3}$/i.test(hex)) return hex.split('').map(ch => ch + ch).join('').toUpperCase();
    return undefined;
}

function marksFromStyle(style: string): InlineMarks {
    const marks: InlineMarks = {};
    for (const declaration of style.split(';')) {
        const [rawKey, ...rest] = declaration.split(':');
        const key = rawKey?.trim().toLowerCase();
        const hex = normalizeHex(rest.join(':'));
        if (!hex) continue;
        if (key === 'color') marks.color = hex;
        if (key === 'background-color' || key === 'background') marks.highlight = hex;
    }
    return marks;
}

const TAG_MARKS: Record<string, InlineMarks> = {
    u: { underline: true },
    sub: { subscript: true },
    sup: { superscript: true },
    s: { strike: true },
    del: { strike: true },
    mark: { highlight: true },
};

const PATTERNS: Pattern[] = [
    { re: /\*\*\*([^*]+)\*\*\*/g, build: m => ({ inner: m[1], marks: { bold: true, italic: true }, recurse: false }) },
    { re: /\*\*([^*]+)\*\*/g, build: m => ({ inner: m[1], marks: { bold: true }, recurse: true }) },
    { re: /\*([^*\n]+)\*/g, build: m => ({ inner: m[1], marks: { italic: true }, recurse: true }) },
    { re: /\^([^^]+)\^/g, build: m => ({ inner: m[1], marks: { superscript: true }, recurse: false }) },
    {
        re: /<(u|sub|sup|s|del|mark)>([\s\S]*?)<\/\1>/gi,
        build: m => ({ inner: m[2], marks: TAG_MARKS[m[1].toLowerCase()], recurse: true }),
    },
    {
        re: /<span\s+style="([^"]*)">([\s\S]*?)<\/span>/gi,
        build: m => {
            const marks = marksFromStyle(m[1]);
            return Object.keys(marks).length > 0 ? { inner: m[2], marks, recurse: true } : null;
        },
    },
    {
        re: /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
        build: m => ({ inner: m[1], marks: { href: m[2] }, recurse: true }),
    },
    {
        re: /https?:\/\/[^\s;)>\]<]+/g,
        build: m => {
            const url = m[0].replace(TRAILING_URL_PUNCTUATION, '');
            return url.length > 'https://'.length ? { inner: url, marks: { href: url }, recurse: false } : null;
        },
    },
];

function mergeMarks(base: InlineMarks, extra: InlineMarks): InlineMarks {
    return { ...base, ...extra };
}

function findNextMatch(text: string, from: number): Match | null {
    let best: Match | null = null;
    for (const pattern of PATTERNS) {
        pattern.re.lastIndex = from;
        let m: RegExpExecArray | null;
        // A pattern whose build() rejects a candidate must not hide a later valid one.
        while ((m = pattern.re.exec(text)) !== null) {
            if (best && m.index >= best.index) break;
            const built = pattern.build(m);
            if (built) {
                // A bare URL match may be shortened by trimming punctuation.
                const length = built.marks.href && !built.recurse && m[0].startsWith('http')
                    ? built.inner.length
                    : m[0].length;
                best = { index: m.index, length, ...built };
                break;
            }
            if (m[0].length === 0) pattern.re.lastIndex++;
        }
    }
    return best;
}

function parseInto(text: string, inherited: InlineMarks, out: InlineSegment[], depth: number): void {
    let position = 0;
    while (position < text.length) {
        const match = findNextMatch(text, position);
        if (!match) {
            out.push({ text: text.slice(position), ...inherited });
            return;
        }
        if (match.index > position) out.push({ text: text.slice(position, match.index), ...inherited });
        const marks = mergeMarks(inherited, match.marks);
        if (match.recurse && depth < MAX_NESTING) parseInto(match.inner, marks, out, depth + 1);
        else out.push({ text: match.inner, ...marks });
        position = match.index + match.length;
    }
}

/** Splits `text` into runs of uniform formatting. Empty input yields no segments. */
export function parseInlineMarks(text: string): InlineSegment[] {
    if (!text) return [];
    const segments: InlineSegment[] = [];
    parseInto(text, {}, segments, 0);
    return segments.filter(segment => segment.text.length > 0);
}

/** The visible text with every mark removed (what a reader sees). */
export function stripInlineMarks(text: string): string {
    return parseInlineMarks(text).map(segment => segment.text).join('');
}

export function hasInlineFormatting(segments: InlineSegment[]): boolean {
    return segments.some(segment => Object.keys(segment).length > 1);
}
