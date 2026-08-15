import { describe, expect, it } from 'vitest';
import { guardToolResult } from '../src/lib/chat-edit/toolResultGuards';

describe('toolResultGuards', () => {
    it('permite resultados amplios de grep_search antes de truncar', () => {
        const result = 'x'.repeat(12_000);

        expect(guardToolResult(result, 'grep_search')).toHaveLength(12_000);
    });

    it('trunca grep_search usando el limite especifico ampliado', () => {
        const result = 'x'.repeat(18_000);
        const guarded = guardToolResult(result, 'grep_search');

        expect(guarded).toContain('caracteres omitidos');
        expect(guarded.length).toBeGreaterThan(16_000);
        expect(guarded.length).toBeLessThan(result.length);
    });
});
