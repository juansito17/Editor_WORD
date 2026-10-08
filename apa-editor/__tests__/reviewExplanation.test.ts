import { describe, expect, it } from 'vitest';
import { findSeparatorSpan } from '@/lib/chat-edit/editLoopUtils';

describe('review explanation separators', () => {
    it('finds explanation separators with decomposed unicode accents', () => {
        const decomposed = '---EXPLICACIO\u0301N---';
        const text = `x\n${decomposed}\nInforme visible`;
        const span = findSeparatorSpan(text, '---EXPLICACIÓN---');

        expect(span).not.toBeNull();
        expect(text.slice(span!.end).trim()).toBe('Informe visible');
    });

    it('finds json and explanation separators in a model-style response', () => {
        const text = [
            '---JSON---',
            '{"blocks":null}',
            '---EXPLICACIÓN---',
            'Informe visible para el usuario.',
        ].join('\n');

        const jsonSpan = findSeparatorSpan(text, '---JSON---');
        const explanationSpan = findSeparatorSpan(text, '---EXPLICACIÓN---');

        expect(jsonSpan).toEqual({ start: 0, end: 10 });
        expect(explanationSpan).not.toBeNull();
        expect(text.slice(explanationSpan!.end).trim()).toBe('Informe visible para el usuario.');
    });
});
