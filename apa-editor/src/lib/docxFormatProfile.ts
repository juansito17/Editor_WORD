import { getDocumentFormatProfile, type DocumentFormat } from './documentFormat';
import type { PresentationContext } from './modelPresentation';

/**
 * Typography, spacing and figure metrics the Word exporter uses for each
 * document format. The APA and IEEE profiles carry exactly the values the
 * exporter has always used, so their documents are unchanged; the SRS profile
 * carries the template's values. A document may still override font, size
 * and line spacing through `documentPresentation.typography`.
 */

export type DocxSpacing = { line: number; lineRule: 'auto'; before: number; after: number };

export type DocxFormatProfile = {
    id: DocumentFormat;
    isSrs: boolean;
    isIeee: boolean;
    /** Default font of runs and styles. */
    font: string;
    /** Body run size in half-points. */
    bodyRunSize: number;
    bodySpacing: DocxSpacing;
    figure: {
        runSize: number;
        spacing: DocxSpacing;
        maxWidthPx: number;
        maxHeightPx: number;
        centeredCaptions: boolean;
        italicCaptionTitle: boolean;
    };
    table: { runSize: number; spacing: DocxSpacing };
};

const spacing = (line: number, after = 0): DocxSpacing => ({ line, lineRule: 'auto', before: 0, after });

const BASE_PROFILES: Record<DocumentFormat, DocxFormatProfile> = {
    apa7: {
        id: 'apa7',
        isSrs: false,
        isIeee: false,
        font: 'Times New Roman',
        bodyRunSize: 24,
        bodySpacing: spacing(480),
        figure: { runSize: 24, spacing: spacing(480), maxWidthPx: 624, maxHeightPx: 816, centeredCaptions: false, italicCaptionTitle: true },
        table: { runSize: 24, spacing: spacing(480) },
    },
    ieee: {
        id: 'ieee',
        isSrs: false,
        isIeee: true,
        font: 'Times New Roman',
        bodyRunSize: 20,
        bodySpacing: spacing(240),
        figure: { runSize: 20, spacing: spacing(240), maxWidthPx: 624, maxHeightPx: 816, centeredCaptions: true, italicCaptionTitle: false },
        table: { runSize: 16, spacing: spacing(240) },
    },
    ieee830: {
        id: 'ieee830',
        isSrs: true,
        isIeee: false,
        font: 'Arial',
        bodyRunSize: 20,
        bodySpacing: spacing(276, 120),
        // 566 px = A4 text width (8504 twips); keep room for the staircase indent.
        figure: { runSize: 18, spacing: spacing(276, 60), maxWidthPx: 540, maxHeightPx: 880, centeredCaptions: true, italicCaptionTitle: false },
        table: { runSize: 20, spacing: spacing(240) },
    },
};

/** First concrete family of a CSS font stack ("'Arial', sans-serif" → "Arial"); generic families are ignored. */
export function firstFontFamily(value: unknown): string {
    if (typeof value !== 'string') return '';
    const first = value.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '') ?? '';
    return /^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i.test(first) ? '' : first;
}

function finiteInRange(value: unknown, min: number, max: number): number | undefined {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : undefined;
}

export function resolveDocxFormatProfile(
    documentFormat: unknown,
    citationStyle: unknown,
    presentation?: Pick<PresentationContext, 'typography' | 'word'>,
): DocxFormatProfile {
    const base = BASE_PROFILES[getDocumentFormatProfile(documentFormat, citationStyle).id];
    if (!presentation) return base;

    const declared = (key: string) => presentation.typography?.[key] ?? presentation.word?.[key];
    const font = firstFontFamily(declared('fontFamily'));
    const sizePt = finiteInRange(declared('fontSizePt'), 6, 72);
    const lineHeight = finiteInRange(declared('lineHeight'), 0.8, 4);
    if (!font && sizePt === undefined && lineHeight === undefined) return base;

    const bodyRunSize = sizePt !== undefined ? Math.round(sizePt * 2) : base.bodyRunSize;
    const line = lineHeight !== undefined ? Math.round(lineHeight * 240) : base.bodySpacing.line;
    return {
        ...base,
        font: font || base.font,
        bodyRunSize,
        bodySpacing: { ...base.bodySpacing, line },
        figure: { ...base.figure, spacing: { ...base.figure.spacing, line: lineHeight !== undefined ? line : base.figure.spacing.line } },
        table: { ...base.table, spacing: { ...base.table.spacing, line: lineHeight !== undefined ? Math.min(line, 480) : base.table.spacing.line } },
    };
}
