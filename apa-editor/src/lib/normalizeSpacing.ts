export function normalizeSpacing(text: string): string {
    const URL_REGEX = /https?:\/\/\S+/g;
    const placeholders: string[] = [];
    const withPlaceholders = text.replace(URL_REGEX, (match) => {
        const idx = placeholders.length;
        placeholders.push(match);
        return `\uE000${idx}\uE001`;
    });

    let result = withPlaceholders;
    result = result.replace(/(\p{L})(\d)/gu, '$1 $2');
    result = result.replace(/(\d)(\p{L})/gu, '$1 $2');
    result = result.replace(/([.!?])(\p{Lu})/gu, '$1 $2');
    result = result.replace(/([;:])(\p{L}|\d)/gu, '$1 $2');
    result = result.replace(/,(\p{L})/gu, ', $1');
    result = result.replace(/(\p{L}),(\d)/gu, '$1, $2');
    result = result.replace(/([)\]}])(\p{L}|\d)/gu, '$1 $2');
    result = result.replace(/(\p{L}|\d)([\[{(])/gu, '$1 $2');
    result = result.replace(/([;:])(\uE000)/gu, '$1 $2');

    return result.replace(/\uE000(\d+)\uE001/g, (_, idx) => placeholders[Number(idx)] ?? '');
}
