import { describe, expect, it } from 'vitest';

import { isDangerouslyPartialLegacyBlocks } from '@/lib/chat-edit/responseFormatting';

const block = (text: string) => ({ type: 'Paragraph', text });

describe('legacy blocks guard', () => {
    it('flags partial legacy block responses that could delete most of a document', () => {
        const original = Array.from({ length: 50 }, (_, index) => block(`bloque-${index}`));
        const candidate = original.slice(0, 3);

        expect(isDangerouslyPartialLegacyBlocks(original, candidate)).toBe(true);
    });

    it('allows explicit full-document replacement intent', () => {
        const original = Array.from({ length: 50 }, (_, index) => block(`bloque-${index}`));
        const candidate = original.slice(0, 3);

        expect(isDangerouslyPartialLegacyBlocks(original, candidate, true)).toBe(false);
    });
});
