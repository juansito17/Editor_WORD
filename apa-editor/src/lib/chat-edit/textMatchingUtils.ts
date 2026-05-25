export function normalizeTextForMatching(value: string): string {
    const normalized = value.normalize('NFD').toLowerCase();
    let interim = '';

    for (const char of normalized) {
        const code = char.charCodeAt(0);
        if (code >= 0x0300 && code <= 0x036f) continue;

        const isAlphaNum = (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
        const isWhitespace = char === ' ' || char === '\n' || char === '\t' || char === '\r';
        interim += isAlphaNum || isWhitespace ? char : ' ';
    }

    const compact: string[] = [];
    let previousWasSpace = true;
    for (const char of interim) {
        if (char === ' ') {
            if (!previousWasSpace) compact.push(' ');
            previousWasSpace = true;
        } else {
            compact.push(char);
            previousWasSpace = false;
        }
    }

    return compact.join('').trim();
}

export function countWords(text: string): number {
    const trimmed = normalizeTextForMatching(text);
    if (!trimmed) return 0;
    return trimmed.split(' ').filter(Boolean).length;
}

export function countWordsInBlocks(blocks: any[] | null | undefined): number {
    if (!Array.isArray(blocks) || blocks.length === 0) return 0;
    return blocks.reduce((sum, block) => {
        const text = typeof block?.text === 'string' ? block.text : '';
        return sum + countWords(text);
    }, 0);
}
