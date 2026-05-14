export function normalizeSpacing(text: string): string {
    const URL_REGEX = /https?:\/\/\S+/g;
    const placeholders: string[] = [];
    const withPlaceholders = text.replace(URL_REGEX, (match) => {
        const idx = placeholders.length;
        placeholders.push(match);
        return `\uE000${idx}\uE001`;
    });

    let result = withPlaceholders;
    result = result.replace(/(\p{L}{2,})(\d)/gu, '$1 $2');
    result = result.replace(/(\d)(\p{L}{2,}|\p{Ll})/gu, '$1 $2');
    result = result.replace(/(?<!\b\p{Lu})([.!?])(\p{Lu})/gu, '$1 $2');
    result = result.replace(/((?<!\d):|;)(\p{L}|\d)/gu, '$1 $2');
    result = result.replace(/,(\p{L})/gu, ', $1');
    result = result.replace(/(\p{L}),(\d)/gu, '$1, $2');
    result = result.replace(/(\d{4,}),(\d)/gu, '$1, $2');
    result = result.replace(/([)\]}])(\p{L}|\d)/gu, '$1 $2');
    result = result.replace(/(\p{L}|\d)([\[{(])/gu, '$1 $2');
    result = result.replace(/([;:])(\uE000)/gu, '$1 $2');

    return result.replace(/\uE000(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)] ?? '');
}

export function normalizeDecimalCommaSpacing(text: string): string {
    const URL_REGEX = /https?:\/\/\S+/g;
    const placeholders: string[] = [];
    let result = text.replace(URL_REGEX, (match) => {
        const idx = placeholders.length;
        placeholders.push(match);
        return `\uE000${idx}\uE001`;
    });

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

export function normalizeAllSpacing(text: string): string {
    return normalizeDecimalCommaSpacing(normalizeSpacing(text));
}
