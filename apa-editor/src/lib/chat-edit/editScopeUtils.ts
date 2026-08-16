import type { EditScope, SectionInfo } from '@/lib/prompts';
import { normalizeTextForMatching } from '@/lib/chat-edit/textMatchingUtils';
import { isReferenceSemanticBlock } from '@/lib/semanticBlockType';

export function shouldPromoteEditScopeToReferences(
    _currentScope: EditScope,
    _toolCalls: unknown[] | null | undefined,
    _hasReferenceBlocks: boolean,
): boolean {
    return false;
}

export function extractSection(scope: EditScope, blocks: any[]): SectionInfo | null {
    if (scope === 'full' || !blocks.length) return null;

    if (scope === 'references') {
        const start = blocks.findIndex((b, index) => {
            if (isReferenceSemanticBlock(b)) return true;
            if (!['Heading1', 'Heading2'].includes(b.type)) return false;

            for (let j = index + 1; j < blocks.length; j++) {
                const next = blocks[j];
                const emptyParagraph = next?.type === 'Paragraph' && String(next?.text ?? '').trim().length === 0;
                if (emptyParagraph) continue;
                return isReferenceSemanticBlock(next);
            }
            return false;
        });
        if (start === -1) return null;
        return { section: blocks.slice(start), start, end: blocks.length - 1 };
    }

    const headingIdx = blocks.findIndex(b =>
        ['Heading1', 'Heading2', 'Heading3'].includes(b.type)
        && (() => {
            const text = normalizeTextForMatching(String(b.text ?? ''));
            if (scope === 'abstract') return text.includes('abstract') || text.includes('resumen');
            if (scope === 'introduction') return text.includes('introduccion');
            if (scope === 'conclusion') return text.includes('conclusion') || text.includes('conclusiones');
            return false;
        })()
    );
    if (headingIdx === -1) return null;

    const headingType = String(blocks[headingIdx].type ?? '');
    const headingLevel = headingType.startsWith('Heading')
        ? Number(headingType.slice('Heading'.length))
        : NaN;
    let end = blocks.length - 1;
    for (let i = headingIdx + 1; i < blocks.length; i++) {
        const currentType = String(blocks[i].type ?? '');
        if (!currentType.startsWith('Heading')) continue;
        const currentLevel = Number(currentType.slice('Heading'.length));
        if (Number.isFinite(currentLevel) && Number.isFinite(headingLevel) && currentLevel <= headingLevel) {
            end = i - 1;
            break;
        }
    }
    return { section: blocks.slice(headingIdx, end + 1), start: headingIdx, end };
}
