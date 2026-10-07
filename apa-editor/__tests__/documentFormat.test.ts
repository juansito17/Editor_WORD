import { describe, expect, it } from 'vitest';
import {
    DOCUMENT_FORMAT_PROFILES,
    getCitationStyleForFormat,
    getDocumentFormatOptions,
    getDocumentFormatProfile,
    getPageGeometry,
    isSrsFormat,
    normalizeDocumentFormat,
    resolveFormatSelection,
} from '../src/lib/documentFormat';

describe('documentFormat', () => {
    it('derives the format from a legacy citationStyle when no format was stored', () => {
        expect(normalizeDocumentFormat(undefined, 'apa7')).toBe('apa7');
        expect(normalizeDocumentFormat(undefined, 'ieee')).toBe('ieee');
        expect(normalizeDocumentFormat(undefined, undefined)).toBe('apa7');
        expect(normalizeDocumentFormat('mla', 'ieee')).toBe('ieee');
    });

    it('accepts the three formats and prefers them over the citation style', () => {
        expect(normalizeDocumentFormat('ieee830', 'ieee')).toBe('ieee830');
        expect(normalizeDocumentFormat('apa7', 'ieee')).toBe('apa7');
    });

    it('keeps citations independent from structure: the SRS cites with APA 7', () => {
        expect(getCitationStyleForFormat('ieee830')).toBe('apa7');
        expect(getCitationStyleForFormat('ieee')).toBe('ieee');
        expect(resolveFormatSelection({ documentFormat: 'ieee830', citationStyle: 'ieee' })).toEqual({
            documentFormat: 'ieee830',
            citationStyle: 'apa7',
        });
        expect(resolveFormatSelection({ citationStyle: 'ieee' })).toEqual({
            documentFormat: 'ieee',
            citationStyle: 'ieee',
        });
    });

    it('exposes the SRS as a distinct family with A4 geometry from the template', () => {
        const srs = getDocumentFormatProfile('ieee830');
        expect(srs.family).toBe('srs');
        expect(isSrsFormat('ieee830')).toBe(true);
        expect(isSrsFormat('apa7')).toBe(false);
        expect(srs.page.size).toBe('a4');
        expect(srs.page.widthPx).toBe(794);
        expect(srs.page.heightPx).toBe(1123);
        // 3 cm left/right and 2.5 cm top/bottom at 96 dpi
        expect(srs.page.marginPx.left).toBe(113);
        expect(srs.page.marginPx.top).toBe(94);
        expect(srs.page.contentWidthPx).toBeLessThan(srs.page.widthPx - 2 * 112);
        expect(srs.typography.fontFamily).toContain('Arial');
        expect(srs.typography.fontSizePt).toBe(10);
        expect(srs.supportsPaperType).toBe(false);
        // the estimator accounts for the SRS paragraph and heading spacing; Letter formats add none
        expect(srs.page.paragraphSpacingPx).toBeGreaterThan(0);
        expect(getPageGeometry('apa7').paragraphSpacingPx).toBeUndefined();
    });

    it('keeps the APA geometry exactly as the Canvas has always used it', () => {
        expect(getPageGeometry('apa7')).toMatchObject({
            size: 'letter',
            widthPx: 816,
            heightPx: 1056,
            contentWidthPx: 624,
            contentHeightPx: 864,
            lineHeightPx: 32,
            charsPerLine: 76,
            estimateCharsPerLine: 78,
            wordsPerBodyPage: 330,
        });
        expect(DOCUMENT_FORMAT_PROFILES.apa7.typography).toMatchObject({ fontSizePt: 12, lineHeight: 2 });
        expect(DOCUMENT_FORMAT_PROFILES.ieee.typography).toMatchObject({ fontSizePt: 10, lineHeight: 1.2 });
    });

    it('gives IEEE the conference template margins and a 10 pt single-spaced line model', () => {
        const page = getPageGeometry('ieee');
        expect(page).toMatchObject({
            size: 'letter',
            widthPx: 816,
            heightPx: 1056,
            marginPx: { top: 72, right: 60, bottom: 96, left: 60 },
            contentWidthPx: 696,
            contentHeightPx: 888,
            lineHeightPx: 16,
        });
        // 10 pt text at 1.2 line height holds far more than a double-spaced APA page.
        expect(page.wordsPerBodyPage).toBeGreaterThan(2 * getPageGeometry('apa7').wordsPerBodyPage);
    });

    it('lists every format for the settings selector', () => {
        expect(getDocumentFormatOptions()).toEqual([
            { value: 'apa7', label: 'APA 7' },
            { value: 'ieee', label: 'IEEE' },
            { value: 'ieee830', label: 'IEEE 830 (SRS)' },
        ]);
    });
});
