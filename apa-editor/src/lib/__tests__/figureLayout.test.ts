import { describe, expect, it } from 'vitest';
import { parseLengthPt, resolveFigureLayout, resolveFigureSizePx } from '../figureLayout';

describe('parseLengthPt', () => {
    it('reads numbers as points and converts units', () => {
        expect(parseLengthPt(150)).toBe(150);
        expect(parseLengthPt('72pt')).toBe(72);
        expect(parseLengthPt('1in')).toBe(72);
        expect(parseLengthPt('2.54cm')).toBeCloseTo(72);
        expect(parseLengthPt('25,4 mm')).toBeCloseTo(72);
        expect(parseLengthPt('96px')).toBeCloseTo(72);
        expect(parseLengthPt('50%', 468)).toBe(234);
    });

    it('rejects unknown values and percentages without a reference', () => {
        expect(parseLengthPt('grande')).toBeUndefined();
        expect(parseLengthPt('50%')).toBeUndefined();
        expect(parseLengthPt(undefined)).toBeUndefined();
    });
});

describe('resolveFigureLayout', () => {
    it('centers figures by default', () => {
        expect(resolveFigureLayout({}, 468)).toEqual({ align: 'center', indentLeftPt: 0 });
    });

    it('treats a left indent as a left-aligned image unless an alignment is declared', () => {
        expect(resolveFigureLayout({ indentLeft: '1in' }, 468)).toMatchObject({ align: 'left', indentLeftPt: 72 });
        expect(resolveFigureLayout({ indentLeft: 36, align: 'center' }, 468)).toMatchObject({ align: 'center', indentLeftPt: 36 });
    });

    it('reads floating positions with units and drops the inline indent', () => {
        const layout = resolveFigureLayout({ indentLeft: 36, float: { offsetX: '1in', offsetY: 36 } }, 468);
        expect(layout.indentLeftPt).toBe(0);
        expect(layout.float).toEqual({ h: 'left', v: 'top', offsetXPt: 72, offsetYPt: 36 });
    });
});

describe('resolveFigureSizePx', () => {
    it('keeps the natural size of small images and shrinks large ones to the text width', () => {
        const layout = resolveFigureLayout({}, 468);
        expect(resolveFigureSizePx({ width: 200, height: 100 }, layout, 624, 816)).toEqual({ width: 200, height: 100 });
        expect(resolveFigureSizePx({ width: 1248, height: 624 }, layout, 624, 816)).toEqual({ width: 624, height: 312 });
    });

    it('converts a declared width from points to pixels', () => {
        const layout = resolveFigureLayout({ width: 150 }, 468);
        expect(resolveFigureSizePx({ width: 1000, height: 500 }, layout, 624, 816)).toEqual({ width: 200, height: 100 });
    });

    it('fits the image in the width left after the indent and in the maximum height', () => {
        const indented = resolveFigureLayout({ width: '100%', indentLeft: 72 }, 468);
        expect(resolveFigureSizePx({ width: 1000, height: 500 }, indented, 624, 816).width).toBe(528);
        const tall = resolveFigureLayout({ width: 400 }, 468);
        expect(resolveFigureSizePx({ width: 100, height: 400 }, tall, 624, 816)).toEqual({ width: 204, height: 816 });
    });
});
