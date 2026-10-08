import { LETTER_PAGE_GEOMETRY, getDocumentFormatProfile, type PageGeometry } from './documentFormat';
import { resolveDocumentPresentation } from './modelPresentation';
import { applyPageLayoutOverride, resolvePageLayoutOverride } from './pageLayout';
import { isReferenceSemanticBlock } from './semanticBlockType';
export const APA_WORDS_PER_BODY_PAGE = LETTER_PAGE_GEOMETRY.wordsPerBodyPage;

/** Scripts written without spaces between words: each token may hold many words. */
const UNSPACED_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

let wordSegmenter: Intl.Segmenter | null | undefined;

function countUnspacedWords(token: string): number {
    if (wordSegmenter === undefined) {
        wordSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
            ? new Intl.Segmenter(undefined, { granularity: 'word' })
            : null;
    }
    if (!wordSegmenter) return Array.from(token).length;
    let count = 0;
    for (const segment of wordSegmenter.segment(token)) if (segment.isWordLike) count++;
    return Math.max(1, count);
}

/**
 * Whitespace-separated words; tokens in scripts without spaces (CJK, Thai…)
 * are segmented with Intl.Segmenter so they are not counted as one word.
 */
export function countWords(value: unknown): number {
    if (typeof value !== 'string') return 0;
    let count = 0;
    for (const token of value.split(/\s+/)) {
        if (!token) continue;
        count += UNSPACED_SCRIPT_RE.test(token) ? countUnspacedWords(token) : 1;
    }
    return count;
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

export function estimateBlockPageHeight(block: any, geometry: PageGeometry = LETTER_PAGE_GEOMETRY): number {
    if (isStandalonePageBlock(block)) return geometry.contentHeightPx;

    const lineHeight = geometry.lineHeightPx;
    const charsPerLine = geometry.estimateCharsPerLine;
    const type = String(block?.type ?? '');
    if (type === 'HeaderImage') return 0;
    const paragraphSpacing = geometry.paragraphSpacingPx ?? 0;
    if (type === 'Title' || type === 'Heading1' || type === 'Heading2') return lineHeight + (geometry.headingSpacingPx ?? 0);
    if (type === 'ListItem') {
        const lines = Math.max(1, Math.ceil(String(block?.text ?? '').length / Math.max(1, charsPerLine - 4)));
        return lines * lineHeight + paragraphSpacing;
    }
    if (isReferenceSemanticBlock(block)) {
        const lines = Math.max(1, Math.ceil(String(block?.text ?? '').length / charsPerLine));
        return Math.min(lines, 6) * lineHeight;
    }
    if (type === 'Table') {
        return parsePipeTableRowCount(String(block?.text ?? '')) * Math.round(lineHeight * 0.6) + 2 * lineHeight + 16;
    }

    const text = String(block?.text ?? block?.metadata?.title ?? '');
    const lines = Math.max(1, Math.ceil(text.length / charsPerLine));
    return lines * lineHeight + paragraphSpacing;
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

export function estimateDocumentPageMetrics(
    blocks: any[] | null | undefined,
    geometry: PageGeometry = LETTER_PAGE_GEOMETRY,
): DocumentPageMetrics {
    const safeBlocks = Array.isArray(blocks) ? blocks : [];
    let totalWords = 0;
    let bodyWords = 0;
    let totalHeight = 0;
    let bodyHeight = 0;

    for (const block of safeBlocks) {
        const words = countWords(block?.text) + countWords(block?.metadata?.title) + countWords(block?.metadata?.note);
        totalWords += words;
        const height = estimateBlockPageHeight(block, geometry);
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
        estimatedTotalPages: safeBlocks.length === 0 ? 0 : Math.max(1, Math.ceil(totalHeight / geometry.contentHeightPx)),
        estimatedBodyPages: bodyWords === 0 ? 0 : Math.max(1, Math.ceil(bodyHeight / geometry.contentHeightPx)),
        estimatedWordPages: totalWords === 0 ? 0 : Math.max(1, Math.ceil(totalWords / geometry.wordsPerBodyPage)),
        bodyTargetWordsPerPage: geometry.wordsPerBodyPage,
    };
}

/** `calibrationLabel` names the format the words-per-page calibration belongs to. */
export function formatDocumentPageMetrics(metrics: DocumentPageMetrics, calibrationLabel = 'APA'): string {
    return [
        `Bloques: ${metrics.totalBlocks}`,
        `Palabras totales: ~${metrics.totalWords}`,
        `Palabras de cuerpo: ~${metrics.bodyWords}`,
        `Paginas estimadas en canvas: ~${metrics.estimatedTotalPages}`,
        `Paginas estimadas de cuerpo: ~${metrics.estimatedBodyPages}`,
        `Paginas estimadas en Word por palabras: ~${metrics.estimatedWordPages}`,
        `Calibracion ${calibrationLabel}: ~${metrics.bodyTargetWordsPerPage} palabras de cuerpo por pagina.`,
    ].join('\n');
}

/** Metrics for the active document format (geometry and calibration label of that format). */
export function describeDocumentPageMetrics(blocks: any[] | null | undefined, documentFormat?: unknown): string {
    const profile = getDocumentFormatProfile(documentFormat);
    return formatDocumentPageMetrics(
        estimateDocumentPageMetrics(blocks, resolveDocumentPageGeometry(blocks, documentFormat)),
        profile.shortLabel,
    );
}

/**
 * Page the document actually uses: the format's own, unless the document declares its own
 * margins, paper size or orientation (read by the Canvas and by Word as well). The SRS keeps
 * its template page.
 */
export function resolveDocumentPageGeometry(blocks: any[] | null | undefined, documentFormat?: unknown): PageGeometry {
    const profile = getDocumentFormatProfile(documentFormat);
    if (profile.family === 'srs' || !Array.isArray(blocks) || blocks.length === 0) return profile.page;
    const context = resolveDocumentPresentation(blocks);
    return applyPageLayoutOverride(profile.page, resolvePageLayoutOverride(context.layout, context.word));
}
