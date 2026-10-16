import { describe, expect, it } from 'vitest';
import { getToolResultLimit, guardToolResult, packJsonItemsWithinBudget, runReadToolResultTool } from '../src/lib/chat-edit/toolResultGuards';
import { runReadBlocksTool } from '../src/lib/chat-edit/localDocumentTools';

const identity = (blocks: any[]) => blocks;

function makeBlocks(count: number, textLength: number) {
    return Array.from({ length: count }, (_, i) => ({
        id: `b${i}`,
        type: 'Paragraph',
        text: `P${i} ` + 'x'.repeat(textLength),
    }));
}

/** Sigue los avisos [CONTINÚA] con read_tool_result y une el contenido de todas las páginas. */
function readAllPages(first: string): string {
    const pages: string[] = [];
    let current = first;
    for (let i = 0; i < 50; i++) {
        pages.push(current.replace(/^\[RESULTADO PAGINADO[^\n]*\n/, '').replace(/\n\n\[(CONTINÚA|FIN)[^\n]*\]$/, ''));
        const next = current.match(/read_tool_result\(id="([^"]+)", offset=(\d+)\)/);
        if (!next) break;
        current = runReadToolResultTool({ args: { id: next[1], offset: Number(next[2]) } });
    }
    return pages.join('');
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

    it('pagina grep_search al superar su limite sin perder contenido', () => {
        const result = Array.from({ length: 2_000 }, (_, i) => `linea ${i} 😀`).join('\n');
        const guarded = guardToolResult(result, 'grep_search');

        expect(guarded.length).toBeLessThanOrEqual(getToolResultLimit('grep_search'));
        expect(guarded).toContain('[CONTINÚA');
        expect(guarded).not.toContain('caracteres omitidos');
        expect(readAllPages(guarded)).toBe(result);
    });

    it('read_tool_result informa un id inexistente o expirado', () => {
        expect(runReadToolResultTool({ args: { id: 'tr_nada' } })).toMatch(/^Error/);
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

    it('un bloque gigante llega completo en varias partes', () => {
        const longText = 'Contenido importante. '.repeat(1_500);
        const raw = runReadBlocksTool({ args: { from: 0, to: 0 } }, [{ id: 'b0', type: 'Paragraph', text: longText }], identity);
        const guarded = guardToolResult(raw, 'read_blocks');

        expect(guarded.length).toBeLessThanOrEqual(getToolResultLimit('read_blocks'));
        expect(guarded).toContain('read_tool_result');
        expect(readAllPages(guarded)).toBe(raw);
        expect(raw).toContain(JSON.stringify(longText));
    });
});

describe('guardToolResult con habilidades', () => {
    it('entrega completas las instrucciones de una habilidad larga', () => {
        const body = 'Instrucción de la habilidad.\n'.repeat(1_000);
        expect(body.length).toBeGreaterThan(6_000);
        expect(guardToolResult(body, 'skill_Generador_de_Graficas')).toBe(body);
    });
});
