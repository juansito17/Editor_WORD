/**
 * Providers whose models tend to glue words together in their output (Z.ai/GLM,
 * DeepSeek). Only their text gets the spacing repair: on other models it would
 * break correct tokens such as "mT5" or "GPT4o".
 */
export const MERGED_WORDS_PROVIDERS: ReadonlySet<string> = new Set(['zai', 'deepseek']);

export function providerGluesWords(provider: unknown): boolean {
    return MERGED_WORDS_PROVIDERS.has(String(provider ?? ''));
}

/** Repairs glued words only for the providers that produce them; other text is returned as is. */
export function normalizeSpacingForProvider(text: string, provider: unknown): string {
    return providerGluesWords(provider) ? normalizeSpacing(text) : text;
}

export function normalizeSpacing(text: string): string {
    const CODE_BLOCK_REGEX = /```[\s\S]*?```/g;
    const DISPLAY_MATH_REGEX = /\$\$[\s\S]*?\$\$/g;
    const INLINE_MATH_REGEX = /(?<!\$)\$[^\$\n]+\$(?!\$)/g;
    const HTML_TAG_REGEX = /<[a-zA-Z\/][^>]*>/g;
    const INLINE_CODE_REGEX = /`[^`\n]+`/g;
    const URL_REGEX = /https?:\/\/[^\s()]+(?:\([\s\S]*?\)|\b)/g;
    const APA_YEAR_SUFFIX_WITH_SPACING_REGEX = /(?<!\d)(\d{4})\s+([a-z])\b/gi;
    const APA_YEAR_SUFFIX_REGEX = /(?<!\d)\d{4}[a-z]\b/gi;

    const placeholders: string[] = [];
    const mask = (val: string, regex: RegExp): string => {
        return val.replace(regex, (match) => {
            const idx = placeholders.length;
            placeholders.push(match);
            return `\uE000${idx}\uE001`;
        });
    };

    let result = text;
    result = mask(result, CODE_BLOCK_REGEX);
    result = mask(result, DISPLAY_MATH_REGEX);
    result = mask(result, INLINE_MATH_REGEX);
    result = mask(result, HTML_TAG_REGEX);
    result = mask(result, INLINE_CODE_REGEX);
    result = mask(result, URL_REGEX);

    // APA 7 escribe los sufijos de año unidos: 2026a, no 2026 a.
    // La regla genérica inferior que separa dígitos y letras convertiría
    // incorrectamente "2026a" en "2026 a", así que primero normalizamos
    // y luego protegemos estos tokens durante el resto del proceso.
    result = result.replace(APA_YEAR_SUFFIX_WITH_SPACING_REGEX, '$1$2');
    result = result.replace(/(\p{L})(?=\d{4}[a-z]\b)/gu, '$1 ');
    result = mask(result, APA_YEAR_SUFFIX_REGEX);

    const dottedAbbreviationDot = '\uE002';
    result = result.replace(/(?<![.\p{L}])(?:\p{Lu}{1,4}\.)+\p{Lu}{1,4}\b(?!\.)/gu, (match) => match.replace(/\./g, dottedAbbreviationDot));
    result = result.replace(/(?<![.\p{L}])(?:\p{Ll}{1,4}\.)+(?:ej|etc)\b(?!\.)/gu, (match) => match.replace(/\./g, dottedAbbreviationDot));
    result = result.replace(/\b(?:\p{L}{1,4}\.){2,}/gu, (match) => {
        const parts = match.split('.').filter(Boolean);
        if (parts.every(part => part.length >= 2 && /^\p{Lu}\p{Ll}/u.test(part))) {
            return match;
        }
        let seenDots = 0;
        const totalDots = (match.match(/\./g) ?? []).length;
        return match.replace(/\./g, () => {
            seenDots++;
            return seenDots < totalDots ? dottedAbbreviationDot : '.';
        });
    });
    result = result.replace(/(\p{L}{2,})(\d)/gu, '$1 $2');
    result = result.replace(/(\d)(\p{L}{2,}|\p{Ll})/gu, '$1 $2');
    result = result.replace(/([.!?])(\p{Lu})/gu, '$1 $2');
    result = result.replace(/((?<!\d):|;)(\p{L}|\d)/gu, '$1 $2');
    result = result.replace(/,(\p{L})/gu, ', $1');
    result = result.replace(/(\p{L}),(\d)/gu, '$1, $2');
    result = result.replace(/\b(\d{4,}),(\d{4,})\b/gu, '$1, $2');
    result = result.replace(/([)\]}])(\p{L}|\d)/gu, '$1 $2');
    result = result.replace(/(\p{L}|\d)([\[{(])/gu, '$1 $2');
    result = result.replace(/([;:])(\uE000)/gu, '$1 $2');

    // Normalize spacing after acronyms and academic abbreviations followed by a letter or digit
    // (run before restoring dottedAbbreviationDot so inner dots are protected)
    const CAPS_ACRONYM_REGEX = /(?<!\p{L})(?:\p{Lu}{1,4}\uE002)+\p{Lu}{1,4}\.(?=\p{Ll}|\p{Lu}\p{Ll}|\p{Lu}{2,}(?!\.)|\d)/gu;
    result = result.replace(CAPS_ACRONYM_REGEX, '$& ');

    const ACADEMIC_ABBREV_REGEX = /(?:\b\p{Lu}\p{Ll}{1,4}|\b(?:p|pp|vol|ed|eds|etc|eg|ie)|(?:\p{L}{1,4}\uE002)+\p{L}{1,4})\.(?=\p{L}|\d)/gu;
    result = result.replace(ACADEMIC_ABBREV_REGEX, '$& ');

    result = result.replace(new RegExp(dottedAbbreviationDot, 'g'), '.');

    // Add space after percent signs followed by a letter
    result = result.replace(/%(\p{L})/gu, '% $1');

    // Normalize spacing around markdown styled blocks (bold, italic, strikethrough)
    const MD_STYLE_REGEX = /(\*\*\*|___|\*\*|__|\*|_|~~)(?!\s)([\s\S]*?)(?<!\s)\1/g;
    result = result.replace(MD_STYLE_REGEX, (match, p1, p2, offset, string) => {
        const charBefore = string[offset - 1];
        const charAfter = string[offset + match.length];
        let prefix = '';
        let suffix = '';
        if (charBefore && /[\p{L}\d)\]}]/u.test(charBefore)) {
            prefix = ' ';
        }
        if (charAfter && /[\p{L}\d([_~*]/u.test(charAfter)) {
            suffix = ' ';
        }
        return prefix + match + suffix;
    });

    return result.replace(/\uE000(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)] ?? '');
}

export function normalizeDecimalCommaSpacing(text: string): string {
    const CODE_BLOCK_REGEX = /```[\s\S]*?```/g;
    const DISPLAY_MATH_REGEX = /\$\$[\s\S]*?\$\$/g;
    const INLINE_MATH_REGEX = /(?<!\$)\$[^\$\n]+\$(?!\$)/g;
    const HTML_TAG_REGEX = /<[a-zA-Z\/][^>]*>/g;
    const INLINE_CODE_REGEX = /`[^`\n]+`/g;
    const URL_REGEX = /https?:\/\/[^\s()]+(?:\([\s\S]*?\)|\b)/g;

    const placeholders: string[] = [];
    const mask = (val: string, regex: RegExp): string => {
        return val.replace(regex, (match) => {
            const idx = placeholders.length;
            placeholders.push(match);
            return `\uE000${idx}\uE001`;
        });
    };

    let result = text;
    result = mask(result, CODE_BLOCK_REGEX);
    result = mask(result, DISPLAY_MATH_REGEX);
    result = mask(result, INLINE_MATH_REGEX);
    result = mask(result, HTML_TAG_REGEX);
    result = mask(result, INLINE_CODE_REGEX);
    result = mask(result, URL_REGEX);

    result = result.replace(/((?:[$€£¥]\s*)?\d+),\s+(\d+)(?=\s*(?:%|[$€£¥]|\p{L}{2,}|[)\]}]))/gu, '$1,$2');
    result = result.replace(/(=\s*\d+),\s+(\d+)/g, '$1,$2');

    return result.replace(/\uE000(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)] ?? '');
}

function escapeRegExpLiteral(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildDecimalCommaFlexibleRegex(search: string, flags = 'gi'): RegExp | null {
    if (!/\d,\s*\d/u.test(search)) return null;

    let pattern = '';
    for (let i = 0; i < search.length; i++) {
        const ch = search[i];
        const prev = search[i - 1];
        const next = search[i + 1];

        if (ch === ',' && /\d/u.test(prev ?? '') && /\d/u.test(next ?? '')) {
            pattern += ',\\s*';
        } else if (/\s/u.test(ch)) {
            while (i + 1 < search.length && /\s/u.test(search[i + 1])) i++;
            pattern += '\\s+';
        } else {
            pattern += escapeRegExpLiteral(ch);
        }
    }

    try {
        return new RegExp(pattern, flags);
    } catch {
        return null;
    }
}
