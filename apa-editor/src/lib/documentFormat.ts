import { normalizeCitationStyle, type CitationStyle } from './citationStyle';

/**
 * The document format owns structure and page presentation (Canvas + Word).
 * `CitationStyle` stays a separate axis that owns citations and references:
 * every format declares the citation style it uses.
 *
 * - `apa7`: APA 7 paper (Letter, Times New Roman, double spaced).
 * - `ieee`: IEEE conference-style paper (Letter with the template margins, Times New Roman, 10 pt).
 * - `ieee830`: Software Requirements Specification following the course
 *   template (A4, Arial, numbered headings). Citations and references use APA 7.
 */
export type DocumentFormat = 'apa7' | 'ieee' | 'ieee830';
export type DocumentFormatFamily = 'apa' | 'ieee-paper' | 'srs';

export const DEFAULT_DOCUMENT_FORMAT: DocumentFormat = 'apa7';
export const DOCUMENT_FORMAT_STORAGE_KEY = 'document-format';

export type PageGeometry = {
    size: 'letter' | 'a4';
    /** Human label shown in the Canvas chrome. */
    sizeLabel: string;
    /** Page box in CSS pixels at 96 dpi. */
    widthPx: number;
    heightPx: number;
    marginPx: { top: number; right: number; bottom: number; left: number };
    /** Writable area in CSS pixels (page minus margins and header/footer overhead). */
    contentWidthPx: number;
    contentHeightPx: number;
    /** Line model used by pagination to split long blocks. */
    lineHeightPx: number;
    charsPerLine: number;
    /** Line model used by the page-count estimator. */
    estimateCharsPerLine: number;
    wordsPerBodyPage: number;
    /** Extra vertical space the estimator adds below a text block / around a heading (px); 0 when absent. */
    paragraphSpacingPx?: number;
    headingSpacingPx?: number;
};

export type DocumentFormatTypography = {
    fontFamily: string;
    fontSizePt: number;
    lineHeight: number;
};

export type DocumentFormatProfile = {
    id: DocumentFormat;
    label: string;
    shortLabel: string;
    family: DocumentFormatFamily;
    /** Citation/reference system used by documents in this format. */
    citationStyle: CitationStyle;
    fileSuffix: string;
    promptLabel: string;
    page: PageGeometry;
    typography: DocumentFormatTypography;
    /** APA exposes a student/professional paper type; other formats do not. */
    supportsPaperType: boolean;
    /** Default visual preset for generated charts (`style` in chart_generator.py). */
    chartStyle: ChartStylePreset;
};

export type ChartStylePreset = 'apa' | 'ieee' | 'srs' | 'plain';

const SERIF_STACK = "'Times New Roman', 'Times', serif";
const SANS_STACK = "Arial, 'Helvetica Neue', Helvetica, 'Segoe UI Symbol', sans-serif";

/** Letter, 1 in margins: the geometry the Canvas has always used. */
export const LETTER_PAGE_GEOMETRY: PageGeometry = {
    size: 'letter',
    sizeLabel: 'Carta',
    widthPx: 816,
    heightPx: 1056,
    marginPx: { top: 96, right: 96, bottom: 96, left: 96 },
    contentWidthPx: 624,
    contentHeightPx: 864,
    lineHeightPx: 32,
    charsPerLine: 76,
    estimateCharsPerLine: 78,
    wordsPerBodyPage: 330,
};

/**
 * Letter with the IEEE conference template margins (0.75 in top, 0.625 in
 * left/right, 1 in bottom). Times New Roman 10 pt at 1.2 line height gives a
 * 16 px line and roughly 112 characters per line; a single-column page holds
 * about 850 words once headings, captions and equations are accounted for.
 */
export const IEEE_PAGE_GEOMETRY: PageGeometry = {
    size: 'letter',
    sizeLabel: 'Carta',
    widthPx: 816,
    heightPx: 1056,
    marginPx: { top: 72, right: 60, bottom: 96, left: 60 },
    contentWidthPx: 696,
    contentHeightPx: 888,
    lineHeightPx: 16,
    charsPerLine: 112,
    estimateCharsPerLine: 115,
    wordsPerBodyPage: 850,
};

/**
 * A4 with the template margins (3 cm left/right, 2.5 cm top/bottom). The
 * writable height leaves room for the header band that Word pushes into the
 * body area; 10 pt single-spaced text fits roughly 500 words per page once
 * headings, tables and paragraph spacing are accounted for.
 */
export const A4_SRS_PAGE_GEOMETRY: PageGeometry = {
    size: 'a4',
    sizeLabel: 'A4',
    widthPx: 794,
    heightPx: 1123,
    marginPx: { top: 94, right: 113, bottom: 94, left: 113 },
    contentWidthPx: 567,
    contentHeightPx: 920,
    lineHeightPx: 15,
    charsPerLine: 78,
    estimateCharsPerLine: 80,
    wordsPerBodyPage: 500,
    paragraphSpacingPx: 8,
    headingSpacingPx: 20,
};

export const DOCUMENT_FORMAT_PROFILES: Record<DocumentFormat, DocumentFormatProfile> = {
    apa7: {
        id: 'apa7',
        label: 'APA 7',
        shortLabel: 'APA',
        family: 'apa',
        citationStyle: 'apa7',
        fileSuffix: 'APA7',
        promptLabel: 'APA 7ª edición',
        page: LETTER_PAGE_GEOMETRY,
        typography: { fontFamily: SERIF_STACK, fontSizePt: 12, lineHeight: 2 },
        supportsPaperType: true,
        chartStyle: 'apa',
    },
    ieee: {
        id: 'ieee',
        label: 'IEEE',
        shortLabel: 'IEEE',
        family: 'ieee-paper',
        citationStyle: 'ieee',
        fileSuffix: 'IEEE',
        promptLabel: 'IEEE',
        page: IEEE_PAGE_GEOMETRY,
        typography: { fontFamily: SERIF_STACK, fontSizePt: 10, lineHeight: 1.2 },
        supportsPaperType: false,
        chartStyle: 'ieee',
    },
    ieee830: {
        id: 'ieee830',
        label: 'IEEE 830 (SRS)',
        shortLabel: 'IEEE 830',
        family: 'srs',
        citationStyle: 'apa7',
        fileSuffix: 'IEEE830',
        promptLabel: 'IEEE 830 (especificación de requisitos de software)',
        page: A4_SRS_PAGE_GEOMETRY,
        typography: { fontFamily: SANS_STACK, fontSizePt: 10, lineHeight: 1.15 },
        supportsPaperType: false,
        chartStyle: 'srs',
    },
};

export function isDocumentFormat(value: unknown): value is DocumentFormat {
    return value === 'apa7' || value === 'ieee' || value === 'ieee830';
}

/**
 * Resolves the format from a request/session. Records written before the
 * format existed only carry `citationStyle`, which maps one-to-one onto the
 * two legacy formats.
 */
export function normalizeDocumentFormat(value: unknown, citationStyleFallback?: unknown): DocumentFormat {
    if (isDocumentFormat(value)) return value;
    return normalizeCitationStyle(citationStyleFallback) === 'ieee' ? 'ieee' : DEFAULT_DOCUMENT_FORMAT;
}

export function getDocumentFormatProfile(value: unknown, citationStyleFallback?: unknown): DocumentFormatProfile {
    return DOCUMENT_FORMAT_PROFILES[normalizeDocumentFormat(value, citationStyleFallback)];
}

export function getCitationStyleForFormat(value: unknown, citationStyleFallback?: unknown): CitationStyle {
    return getDocumentFormatProfile(value, citationStyleFallback).citationStyle;
}

export function isSrsFormat(value: unknown): boolean {
    return isDocumentFormat(value) && DOCUMENT_FORMAT_PROFILES[value].family === 'srs';
}

export function getDocumentFormatOptions(): Array<{ value: DocumentFormat; label: string }> {
    return Object.values(DOCUMENT_FORMAT_PROFILES).map(profile => ({
        value: profile.id,
        label: profile.label,
    }));
}

/**
 * Normalizes the pair sent by clients. The format wins; the citation style is
 * always the one the format declares, so the two axes can never disagree.
 */
export function resolveFormatSelection(input: { documentFormat?: unknown; citationStyle?: unknown }): {
    documentFormat: DocumentFormat;
    citationStyle: CitationStyle;
} {
    const documentFormat = normalizeDocumentFormat(input.documentFormat, input.citationStyle);
    return { documentFormat, citationStyle: DOCUMENT_FORMAT_PROFILES[documentFormat].citationStyle };
}

export function getPageGeometry(value: unknown, citationStyleFallback?: unknown): PageGeometry {
    return getDocumentFormatProfile(value, citationStyleFallback).page;
}
