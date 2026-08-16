import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

export function analyzeReferenceScopeEdit(
    originalBlocks: any[],
    finalBlocks: any[],
    opCount: number,
): { tooBroad: boolean; detail: string } {
    if (!Array.isArray(originalBlocks) || !Array.isArray(finalBlocks)) {
        return { tooBroad: false, detail: '' };
    }

    let changedBlocks = 0;
    let nonReferenceChanges = 0;
    const maxLen = Math.max(originalBlocks.length, finalBlocks.length);
    for (let i = 0; i < maxLen; i++) {
        if (JSON.stringify(originalBlocks[i] ?? null) === JSON.stringify(finalBlocks[i] ?? null)) continue;
        changedBlocks++;
        if (!isReferenceSemanticBlock(originalBlocks[i]) && !isReferenceSemanticBlock(finalBlocks[i])) {
            nonReferenceChanges++;
        }
    }

    const referenceCount = originalBlocks.filter(isReferenceSemanticBlock).length;
    const maxReasonableOps = Math.max(referenceCount + 12, 60);
    const tooManyOps = opCount > maxReasonableOps;
    const tooManyNonReferenceChanges = nonReferenceChanges > 8;
    const tooManyTotalChanges = changedBlocks > Math.max(referenceCount + 12, 70);
    const tooBroad = tooManyOps || tooManyNonReferenceChanges || tooManyTotalChanges;

    return {
        tooBroad,
        detail: `ops=${opCount}, referencias=${referenceCount}, bloques cambiados=${changedBlocks}, cambios fuera de referencias=${nonReferenceChanges}`,
    };
}
