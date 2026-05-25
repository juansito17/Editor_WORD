export function shouldRetryPlainTextNoEdit(params: {
    reviewOnly: boolean;
    hasBlocks: boolean;
    blocksModifiedByTools: boolean;
    text: string;
    loopCount: number;
    loopLimit: number;
}): boolean {
    return !params.reviewOnly
        && params.hasBlocks
        && params.text.trim().length > 0
        && !params.text.includes('---JSON---')
        && params.loopCount < params.loopLimit - 1;
}

export function foldSeparatorText(text: string): { folded: string; indexMap: number[] } {
    let folded = '';
    const indexMap: number[] = [];
    for (let index = 0; index < text.length; index++) {
        const expanded = text[index]!.normalize('NFD');
        for (const char of expanded) {
            const code = char.charCodeAt(0);
            if (code >= 0x0300 && code <= 0x036f) continue;
            folded += char.toUpperCase();
            indexMap.push(index);
        }
    }
    return { folded, indexMap };
}

export function findSeparatorSpan(text: string, separator: string): { start: number; end: number } | null {
    const source = foldSeparatorText(text);
    const target = foldSeparatorText(separator).folded;
    const foldedStart = source.folded.indexOf(target);
    if (foldedStart === -1) return null;

    const foldedEnd = foldedStart + target.length - 1;
    const start = source.indexMap[foldedStart];
    const endLastChar = source.indexMap[foldedEnd];
    if (start === undefined || endLastChar === undefined) return null;
    return { start, end: endLastChar + 1 };
}
