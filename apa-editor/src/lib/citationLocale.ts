/**
 * Author-date conventions that vary by language, used when citations and
 * references are matched as text (the declared `sourceId` contract needs none
 * of this).
 *
 * These are format data, not guesses about meaning: the word an author-date
 * style puts between two surnames, and the abbreviation for a work without a
 * date. Matching accepts every language at once, so a document is read the
 * same way whatever its locale; nothing here generates or translates text.
 */

/**
 * Word between two author surnames in a narrative citation ("García y López",
 * "Dupont et Martin", "Müller und Weber"…). Compared after diacritics are
 * stripped and the text is lower-cased.
 */
export const AUTHOR_CONJUNCTIONS = ['and', 'y', 'e', 'et', 'und', 'ed', 'en', 'och', 'og', 'ja', 've', 'и', 'και'] as const;

const LETTER_OR_DIGIT = '\\p{L}\\p{N}';

/** "et al." is an abbreviation, not the French conjunction "et". */
const CONJUNCTION_ALTERNATIVES = AUTHOR_CONJUNCTIONS
    .map(word => (word === 'et' ? `et(?!\\s+al(?![${LETTER_OR_DIGIT}]))` : word))
    .join('|');

/** A conjunction as a whole word, in any script. */
export const AUTHOR_CONJUNCTION_WORD_RE = new RegExp(
    `(?<![${LETTER_OR_DIGIT}])(?:${CONJUNCTION_ALTERNATIVES})(?![${LETTER_OR_DIGIT}])`,
    'giu',
);

/** A conjunction between spaces, used to split an author list. */
export const AUTHOR_CONJUNCTION_SEPARATOR_RE = new RegExp(`\\s+(?:${CONJUNCTION_ALTERNATIVES})\\s+`, 'giu');

/**
 * Regex source for "no date" in a reference or citation, with an optional
 * same-author suffix (s.f.-a): s.f. (es), n.d. (en), s.d. (fr, it, pt, nl),
 * o. J. (de), b.d. (pl). The less common forms require their periods so an
 * ordinary two-letter word is not read as a date.
 */
export const NO_DATE_PATTERN = '(?:[sS][./]?\\s*[fF]\\.?|[nN][./]?\\s*[dD]\\.?|[sS][./]\\s*[dD]\\.?|[oO]\\.\\s*[jJ]\\.|[bB]\\.\\s*[dD]\\.)(?:-[a-z])?';

/** Compact keys of the no-date forms (lower case, without spaces or periods). */
const NO_DATE_KEYS = ['sf', 'nd', 'sd', 'oj', 'bd'];

const NO_DATE_VALUE_RE = new RegExp(`^${NO_DATE_PATTERN}$`);

/** True when `value` is a "no date" abbreviation in any of the supported forms. */
export function isNoDateValue(value: unknown): boolean {
    return typeof value === 'string' && NO_DATE_VALUE_RE.test(value.trim());
}

/**
 * Every compact form of a no-date year key, so "s.f." in a reference matches
 * "n.d." or "s.d." in a citation (suffix letters are kept: sfa → nda, sda…).
 * Returns [] for an ordinary year.
 */
export function noDateKeyVariants(normalizedYear: string): string[] {
    const match = normalizedYear.match(/^(sf|nd|sd|oj|bd)([a-z]?)$/);
    if (!match) return [];
    return NO_DATE_KEYS.map(key => `${key}${match[2]}`);
}
