import { describe, expect, it } from 'vitest';
import { guardToolResult, packJsonItemsWithinBudget } from '../src/lib/chat-edit/toolResultGuards';
import { runReadBlocksTool } from '../src/lib/chat-edit/localDocumentTools';

const identity = (blocks: any[]) => blocks;

function makeBlocks(count: number, textLength: number) {
    return Array.from({ length: count }, (_, i) => ({
        id: `b${i}`,
        type: 'Paragraph',
        text: `P${i} ` + 'x'.repeat(textLength),
    }));
}

function extractJsonArray(result: string): any[] {
    const start = result.indexOf('\n[') + 1;
    const end = result.indexOf('\n\nMETRICAS');
    return JSON.parse(result.slice(start, end));
}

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

    it('packJsonItemsWithinBudget solo incluye elementos completos dentro del presupuesto', () => {
        const items = [{ a: 'x'.repeat(40) }, { a: 'y'.repeat(40) }, { a: 'z'.repeat(40) }];
        const { included, json } = packJsonItemsWithinBudget(items, 110);

        expect(included).toHaveLength(2);
        expect(JSON.parse(json)).toEqual(items.slice(0, 2));
        expect(json.length).toBeLessThanOrEqual(110);
    });

    it('packJsonItemsWithinBudget incluye el primer elemento aunque exceda el presupuesto', () => {
        const items = [{ a: 'x'.repeat(500) }, { a: 'y' }];
        const { included } = packJsonItemsWithinBudget(items, 100);

        expect(included).toEqual([items[0]]);
    });
});

describe('runReadBlocksTool con presupuesto de tamaño', () => {
    it('no deja que guardToolResult corte el JSON y avisa desde dónde continuar', () => {
        // 30 bloques de ~1 KB ≈ 30 KB: antes se truncaba a mitad del JSON.
        const blocks = makeBlocks(40, 1_000);
        const raw = runReadBlocksTool({ args: { from: 0, to: 29 } }, blocks, identity);
        const guarded = guardToolResult(raw, 'read_blocks');

        expect(guarded).toBe(raw);
        expect(guarded).not.toContain('caracteres omitidos');

        const parsed = extractJsonArray(raw);
        expect(parsed.length).toBeGreaterThan(0);
        expect(parsed.length).toBeLessThan(30);
        parsed.forEach((block, i) => expect(block._index).toBe(i));

        const next = parsed.length;
        expect(raw).toContain('TRUNCADO POR TAMAÑO');
        expect(raw).toContain(`from=${next} to=29`);
        expect(raw).toContain(`BLOQUES [0–${next - 1}]`);
    });

    it('la continuación sugerida recorre todos los bloques sin perder ninguno', () => {
        const blocks = makeBlocks(30, 1_500);
        const seen: number[] = [];
        let from = 0;
        for (let guard = 0; guard < 30 && from <= 29; guard++) {
            const raw = runReadBlocksTool({ args: { from, to: 29 } }, blocks, identity);
            expect(guardToolResult(raw, 'read_blocks')).toBe(raw);
            const parsed = extractJsonArray(raw);
            seen.push(...parsed.map(b => b._index));
            from = parsed[parsed.length - 1]._index + 1;
        }

        expect(seen).toEqual(Array.from({ length: 30 }, (_, i) => i));
    });

    it('mantiene el resultado intacto cuando el rango cabe completo', () => {
        const blocks = makeBlocks(10, 100);
        const raw = runReadBlocksTool({ args: { from: 0, to: 9 } }, blocks, identity);

        expect(raw).not.toContain('TRUNCADO');
        expect(extractJsonArray(raw)).toHaveLength(10);
    });
});
