import { describe, expect, it } from 'vitest';
import {
    resolveCaptionPresentation,
    resolveCitationPresentation,
    resolveDocumentPresentation,
    resolveInlineHeadingPresentation,
    resolveNotePresentation,
    resolveReferencePresentationText,
} from '../src/lib/modelPresentation';

describe('model presentation contract', () => {
    it('preserves literal presentation strings instead of trimming or translating them', () => {
        const figure = {
            type: 'Figure',
            metadata: {
                presentation: {
                    caption: {
                        label: ' 図 ',
                        number: 'auto',
                        title: ' 多言語の結果 ',
                        text: ' 図 1 多言語の結果 ',
                    },
                    note: { label: ' 注. ', text: ' 原文どおり ' },
                },
            },
        };
        const context = resolveDocumentPresentation([figure]);

        expect(resolveCaptionPresentation(figure, context, 'figure', 1)).toMatchObject({
            label: ' 図 ',
            number: '1',
            title: ' 多言語の結果 ',
            text: ' 図 1 多言語の結果 ',
        });
        expect(resolveNotePresentation(figure, context)).toEqual({ label: ' 注. ', text: ' 原文どおり ' });
        expect(resolveReferencePresentationText({
            type: 'Reference',
            text: 'fallback',
            metadata: { formattedText: ' [1] 原文の参考文献 ' },
        })).toBe(' [1] 原文の参考文献 ');
    });

    it('uses model-declared source IDs for literal citations in any script', () => {
        const block = {
            type: 'Paragraph',
            text: '先行研究（山田・佐藤、2026年）を比較した。',
            metadata: {
                presentation: {
                    citations: [{
                        text: '（山田・佐藤、2026年）',
                        sourceIds: ['資料-山田-2026'],
                        start: 4,
                    }],
                },
            },
        };

        expect(resolveCitationPresentation(block)).toEqual({
            declared: true,
            citations: [{
                text: '（山田・佐藤、2026年）',
                sourceIds: ['資料-山田-2026'],
                start: 4,
            }],
        });
        expect(resolveCitationPresentation({ metadata: { presentation: { citations: [] } } })).toEqual({
            declared: true,
            citations: [],
        });
    });

    it('keeps the model-selected inline heading separator literal', () => {
        const block = {
            type: 'Heading4',
            metadata: {
                presentation: {
                    inlineHeading: {
                        heading: '検証項目：',
                        separator: '　',
                        text: '本文はモデルが決定した文字列。',
                    },
                },
            },
        };

        expect(resolveInlineHeadingPresentation(block)).toEqual({
            declared: true,
            heading: '検証項目：',
            separator: '　',
            text: '本文はモデルが決定した文字列。',
        });
    });
});
