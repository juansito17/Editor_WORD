import { isReferenceSemanticBlock } from './semanticBlockType';

export const APA_PAGE_CONTENT_HEIGHT = 864;
export const APA_WORDS_PER_BODY_PAGE = 330;

const LINE_HEIGHT = 32;
const CHARS_PER_LINE = 78;

function countWords(value: unknown): number {
    if (typeof value !== 'string') return 0;
    return value.split(/\s+/).filter(Boolean).length;
}

function parsePipeTableRowCount(text: string): number {
    const lines = text
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0 && line.includes('|'));
    return Math.max(1, lines.length);
}

export function isStandalonePageBlock(block: any): boolean {
    return ['TitlePage', 'PageBreak', 'TableOfContents', 'TableOfFigures', 'TableOfTables'].includes(block?.type);
}

export function isBodyPageMetricBlock(block: any): boolean {
    const type = String(block?.type ?? '');
    return ![
        'TitlePage',
        'HeaderImage',
        'PageBreak',
        'TableOfContents',
        'TableOfFigures',
        'TableOfTables',
    ].includes(type) && !isReferenceSemanticBlock(block);
}

export function estimateBlockPageHeight(block: any): number {
    if (isStandalonePageBlock(block)) return APA_PAGE_CONTENT_HEIGHT;

    const type = String(block?.type ?? '');
    if (type === 'HeaderImage') return 0;
    if (type === 'Title' || type === 'Heading1' || type === 'Heading2') return LINE_HEIGHT;
    if (type === 'ListItem') {
        const lines = Math.max(1, Math.ceil(String(block?.text ?? '').length / Math.max(1, CHARS_PER_LINE - 4)));
        return lines * LINE_HEIGHT;
    }
    if (isReferenceSemanticBlock(block)) {
        const lines = Math.max(1, Math.ceil(String(block?.text ?? '').length / CHARS_PER_LINE));
        return Math.min(lines, 6) * LINE_HEIGHT;
    }
    if (type === 'Table') {
        return parsePipeTableRowCount(String(block?.text ?? '')) * 19 + 2 * LINE_HEIGHT + 16;
    }

    const text = String(block?.text ?? block?.metadata?.title ?? '');
    const lines = Math.max(1, Math.ceil(text.length / CHARS_PER_LINE));
    return lines * LINE_HEIGHT;
}

export type DocumentPageMetrics = {
    totalBlocks: number;
    totalWords: number;
    bodyWords: number;
    estimatedTotalPages: number;
    estimatedBodyPages: number;
    estimatedWordPages: number;
    bodyTargetWordsPerPage: number;
};

export function estimateDocumentPageMetrics(blocks: any[] | null | undefined): DocumentPageMetrics {
    const safeBlocks = Array.isArray(blocks) ? blocks : [];
    let totalWords = 0;
    let bodyWords = 0;
    let totalHeight = 0;
    let bodyHeight = 0;

    for (const block of safeBlocks) {
        const words = countWords(block?.text) + countWords(block?.metadata?.title) + countWords(block?.metadata?.note);
        totalWords += words;
        const height = estimateBlockPageHeight(block);
        totalHeight += height;
        if (isBodyPageMetricBlock(block)) {
            bodyWords += words;
            bodyHeight += height;
        }
    }

    return {
        totalBlocks: safeBlocks.length,
        totalWords,
        bodyWords,
        estimatedTotalPages: safeBlocks.length === 0 ? 0 : Math.max(1, Math.ceil(totalHeight / APA_PAGE_CONTENT_HEIGHT)),
        estimatedBodyPages: bodyWords === 0 ? 0 : Math.max(1, Math.ceil(bodyHeight / APA_PAGE_CONTENT_HEIGHT)),
        estimatedWordPages: totalWords === 0 ? 0 : Math.max(1, Math.ceil(totalWords / APA_WORDS_PER_BODY_PAGE)),
        bodyTargetWordsPerPage: APA_WORDS_PER_BODY_PAGE,
    };
}

export function formatDocumentPageMetrics(metrics: DocumentPageMetrics): string {
    return [
        `Bloques: ${metrics.totalBlocks}`,
        `Palabras totales: ~${metrics.totalWords}`,
        `Palabras de cuerpo: ~${metrics.bodyWords}`,
        `Paginas estimadas en canvas: ~${metrics.estimatedTotalPages}`,
        `Paginas estimadas de cuerpo: ~${metrics.estimatedBodyPages}`,
        `Paginas estimadas en Word por palabras: ~${metrics.estimatedWordPages}`,
        `Calibracion APA: ~${metrics.bodyTargetWordsPerPage} palabras de cuerpo por pagina.`,
    ].join('\n');
}
