/**
 * Reemplaza srcs base64 de Figure/HeaderImage con tokens __EXISTING_IMG_N__
 * para reducir tamaño en resultados de herramientas antes de enviarlos al AI.
 */
/** The original OMML of an imported Word equation is export data; the model works with the LaTeX. */
export function hideImportedOmml(block: any): any {
    if (block?.type !== 'Equation' || !block.metadata || !('omml' in block.metadata)) return block;
    const { omml: _omml, ommlLatex: _ommlLatex, ...metadata } = block.metadata;
    const { metadata: _metadata, ...rest } = block;
    return Object.keys(metadata).length ? { ...rest, metadata } : rest;
}

export function sanitizeBlockSrcsForAI(blocks: any[]): any[] {
    let count = 0;
    return blocks.map(hideImportedOmml).map(block => {
        if ((block?.type === 'Figure' || block?.type === 'HeaderImage') &&
            typeof block.metadata?.src === 'string' && block.metadata.src.startsWith('data:')) {
            const tokenIdx = block._index ?? count++;
            return { ...block, metadata: { ...block.metadata, src: `__EXISTING_IMG_${tokenIdx}__` } };
        }
        return block;
    });
}

export function resolveImageTokens(blocks: any[], chatImages: any[], originalBlocks?: any[]): any[] {
    const afterFirst = (!Array.isArray(chatImages) || !chatImages.length) ? blocks : blocks.map((block: any) => {
        if ((block.type === 'Figure' || block.type === 'HeaderImage') && typeof block.metadata?.src === 'string') {
            const match = block.metadata.src.match(/^__ATTACHED_IMAGE_(\d+)__$/);
            if (match) {
                const img = chatImages[parseInt(match[1], 10)];
                if (img) return { ...block, metadata: { ...block.metadata, src: `data:${img.mimeType};base64,${img.data}` } };
            }
        }
        return block;
    });

    const collectDataSrcs = (arr: any[]) => arr
        .filter((block: any) => (block.type === 'Figure' || block.type === 'HeaderImage') &&
            typeof block.metadata?.src === 'string' && block.metadata.src.startsWith('data:'))
        .map((block: any) => block.metadata.src as string);

    const resolvedSrcs = collectDataSrcs(afterFirst);
    const originalSrcs = originalBlocks ? collectDataSrcs(originalBlocks) : [];

    if (!resolvedSrcs.length && !originalSrcs.length) return afterFirst;

    return afterFirst.map((block: any) => {
        if ((block.type === 'Figure' || block.type === 'HeaderImage') && typeof block.metadata?.src === 'string') {
            const attachedMatch = block.metadata.src.match(/^__ATTACHED_IMAGE_(\d+)__$/);
            if (attachedMatch) {
                const idx = parseInt(attachedMatch[1], 10);
                const src = resolvedSrcs[idx] ?? resolvedSrcs[0] ?? originalSrcs[idx] ?? originalSrcs[0];
                if (src) return { ...block, metadata: { ...block.metadata, src } };
            }

            const existingMatch = block.metadata.src.match(/^__EXISTING_IMG_(\d+)__$/);
            if (existingMatch) {
                const idx = parseInt(existingMatch[1], 10);
                const byDocIdx = originalBlocks && originalBlocks[idx];
                if (byDocIdx &&
                    (byDocIdx.type === 'Figure' || byDocIdx.type === 'HeaderImage') &&
                    typeof byDocIdx.metadata?.src === 'string' &&
                    byDocIdx.metadata.src.startsWith('data:')) {
                    return { ...block, metadata: { ...block.metadata, src: byDocIdx.metadata.src } };
                }
                const src = originalSrcs[idx] ?? originalSrcs[0] ?? resolvedSrcs[idx] ?? resolvedSrcs[0];
                if (src) return { ...block, metadata: { ...block.metadata, src } };
            }
        }
        return block;
    });
}
