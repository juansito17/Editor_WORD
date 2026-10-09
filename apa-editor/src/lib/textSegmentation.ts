/**
 * Language-neutral word segmentation.
 *
 * Text is split on anything that is not a letter, mark or digit of any script.
 * Tokens in scripts written without spaces between words (CJK, Thai…) are
 * further segmented with Intl.Segmenter, so they do not count as one word.
 */

/** Scripts written without spaces between words. */
export const UNSPACED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

let wordSegmenter: Intl.Segmenter | null | undefined;

function getWordSegmenter(): Intl.Segmenter | null {
    if (wordSegmenter === undefined) {
        wordSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
            ? new Intl.Segmenter(undefined, { granularity: 'word' })
            : null;
    }
    return wordSegmenter;
}

/** Words of a token written in a script without spaces. */
function segmentUnspaced(token: string): string[] {
    const segmenter = getWordSegmenter();
    if (!segmenter) return Array.from(token);
    const words: string[] = [];
    for (const segment of segmenter.segment(token)) if (segment.isWordLike) words.push(segment.segment);
    return words.length > 0 ? words : [token];
}

/**
 * Words of `text` in any script. `keepHyphens` keeps codes such as "lsc-54"
 * as one token.
 */
export function segmentWords(text: string, options: { keepHyphens?: boolean } = {}): string[] {
    const separator = options.keepHyphens ? /[^\p{L}\p{M}\p{N}-]+/u : /[^\p{L}\p{M}\p{N}]+/u;
    return text
        .split(separator)
        .flatMap(token => (UNSPACED_SCRIPT_RE.test(token) ? segmentUnspaced(token) : [token]))
        .filter(Boolean);
}

/**
 * Whitespace-separated words; tokens in scripts without spaces are segmented
 * so a CJK or Thai paragraph is not counted as one word.
 */
export function countWords(value: unknown): number {
    if (typeof value !== 'string') return 0;
    let count = 0;
    for (const token of value.split(/\s+/)) {
        if (!token) continue;
        count += UNSPACED_SCRIPT_RE.test(token) ? segmentUnspaced(token).length : 1;
    }
    return count;
}
