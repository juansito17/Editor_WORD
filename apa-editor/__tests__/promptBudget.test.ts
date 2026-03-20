import { describe, it, expect } from 'vitest';
import { buildBudgetedPrompt } from '../src/lib/promptBudget';
import type { PromptSection } from '../src/lib/promptBudget';

describe('buildBudgetedPrompt — dentro del presupuesto', () => {
    it('devuelve todas las secciones cuando el total es menor que el presupuesto', () => {
        const sections: PromptSection[] = [
            { name: 'instrucciones', content: 'APA rules', priority: 1 },
            { name: 'documento', content: 'Document content', priority: 2 },
            { name: 'historial', content: 'History', priority: 4 },
        ];

        const result = buildBudgetedPrompt(sections, 10_000);

        expect(result.truncated).toHaveLength(0);
        expect(result.prompt).toContain('APA rules');
        expect(result.prompt).toContain('Document content');
        expect(result.prompt).toContain('History');
    });

    it('preserva el orden original de las secciones en el prompt, sin reordenar por prioridad', () => {
        // Secciones en orden a → b → c, con prioridades mezcladas
        const sections: PromptSection[] = [
            { name: 'a', content: 'FIRST', priority: 1 },
            { name: 'b', content: 'SECOND', priority: 3 },
            { name: 'c', content: 'THIRD', priority: 2 },
        ];

        const result = buildBudgetedPrompt(sections, 10_000);

        const posFirst = result.prompt.indexOf('FIRST');
        const posSecond = result.prompt.indexOf('SECOND');
        const posThird = result.prompt.indexOf('THIRD');

        // El orden debe ser el original: FIRST → SECOND → THIRD (no reordenado por prioridad)
        expect(posFirst).toBeLessThan(posSecond);
        expect(posSecond).toBeLessThan(posThird);
    });
});

describe('buildBudgetedPrompt — truncación por prioridad', () => {
    it('trunca las secciones de menor prioridad primero cuando se supera el presupuesto', () => {
        const sections: PromptSection[] = [
            { name: 'instrucciones', content: 'A'.repeat(100), priority: 1 },
            { name: 'documento', content: 'B'.repeat(100), priority: 2 },
            { name: 'historial', content: 'C'.repeat(100), priority: 5 }, // baja prioridad
        ];

        // Presupuesto que solo alcanza para 2 secciones
        const result = buildBudgetedPrompt(sections, 220);

        expect(result.truncated).toContain('historial');
        expect(result.prompt).toContain('A'); // prioridad 1 — preservada
        expect(result.prompt).toContain('B'); // prioridad 2 — preservada
    });

    it('preserva secciones críticas (priority 1) aunque el presupuesto sea ajustado', () => {
        const critical = 'INSTRUCCIÓN CRÍTICA QUE NUNCA DEBE TRUNCARSE';
        const sections: PromptSection[] = [
            { name: 'critico', content: critical, priority: 1 },
            { name: 'opcional', content: 'X'.repeat(500), priority: 5 },
        ];

        const result = buildBudgetedPrompt(sections, critical.length + 50);

        expect(result.prompt).toContain(critical);
        expect(result.truncated).toContain('opcional');
    });

    it('reporta los nombres de secciones truncadas en result.truncated', () => {
        const sections: PromptSection[] = [
            { name: 'a', content: 'A'.repeat(50), priority: 1 },
            { name: 'b', content: 'B'.repeat(50), priority: 3 },
            { name: 'c', content: 'C'.repeat(50), priority: 5 },
        ];

        const result = buildBudgetedPrompt(sections, 80); // alcanza solo para a + parte de b

        expect(result.truncated.length).toBeGreaterThan(0);
        // c siempre debe truncarse antes que b
        expect(result.truncated).toContain('c');
    });
});

describe('buildBudgetedPrompt — límite por sección (maxChars)', () => {
    it('respeta el maxChars individual de una sección antes de calcular el presupuesto global', () => {
        const sections: PromptSection[] = [
            { name: 'largo', content: 'X'.repeat(1000), priority: 2, maxChars: 100 },
            { name: 'corto', content: 'Y'.repeat(50), priority: 1 },
        ];

        const result = buildBudgetedPrompt(sections, 50_000);

        // La sección 'largo' debe haberse truncado a 100 chars
        const largoContent = result.prompt.split('Y')[0]; // parte antes de los 'Y's
        expect(largoContent.length).toBeLessThanOrEqual(150); // 100 + sufijo de truncado
    });
});

describe('buildBudgetedPrompt — métricas', () => {
    it('totalChars refleja el largo real del prompt generado', () => {
        const sections: PromptSection[] = [
            { name: 's1', content: 'ABCDE', priority: 1 },
            { name: 's2', content: 'FGHIJ', priority: 2 },
        ];

        const result = buildBudgetedPrompt(sections, 10_000);

        expect(result.totalChars).toBe(result.prompt.length);
    });
});
