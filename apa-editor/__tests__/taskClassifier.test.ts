import { describe, it, expect } from 'vitest';
import { classifyTaskComplexity, buildVisibleTaskSteps } from '../src/lib/taskClassifier';

describe('classifyTaskComplexity — detección de intención por mensaje', () => {
    it('asigna maxLoops alto para tareas que requieren investigación web', () => {
        const { maxLoops } = classifyTaskComplexity(
            'busca referencias reales sobre transformación digital',
            true, 'full', false,
        );
        expect(maxLoops).toBeGreaterThanOrEqual(5);
    });

    it('asigna maxLoops alto para revisión completa del documento', () => {
        const { maxLoops } = classifyTaskComplexity(
            'revisa todo el documento y corrige todas las citas',
            true, 'full', false,
        );
        expect(maxLoops).toBeGreaterThanOrEqual(5);
    });

    it('reduce maxLoops para ediciones simples directas', () => {
        const { maxLoops: simple } = classifyTaskComplexity(
            'agrega un párrafo sobre conclusiones',
            true, 'full', false,
        );
        const { maxLoops: complex } = classifyTaskComplexity(
            'busca todas las fuentes y verifica cada referencia del documento completo',
            true, 'full', false,
        );
        expect(simple).toBeLessThan(complex);
    });

    it('incrementa maxLoops con documentos grandes (>40 bloques)', () => {
        const { maxLoops: pequeño } = classifyTaskComplexity(
            'corrige el formato', true, 'full', false, undefined, 10,
        );
        const { maxLoops: grande } = classifyTaskComplexity(
            'corrige el formato', true, 'full', false, undefined, 45,
        );
        expect(grande).toBeGreaterThan(pequeño);
    });

    it('respeta skillMaxLoops como base cuando está presente', () => {
        const { maxLoops } = classifyTaskComplexity(
            'tarea genérica', true, 'full', false, 1,
        );
        // Con skillMaxLoops=1 y sin extras debería ser bajo
        expect(maxLoops).toBeLessThanOrEqual(3);
    });

    it('retorna complex para long-form plan sin importar el mensaje', () => {
        const { complexity, maxLoops } = classifyTaskComplexity(
            'agrega un párrafo', true, 'full', true, // hasLongFormPlan=true
        );
        expect(complexity).toBe('complex');
        expect(maxLoops).toBe(4);
    });

    it('no excede el máximo de 8 loops por ninguna combinación de factores', () => {
        const { maxLoops } = classifyTaskComplexity(
            'busca todas las fuentes y verifica todas las referencias de todo el documento completo',
            true, 'full', false, 8, 100,
        );
        expect(maxLoops).toBeLessThanOrEqual(8);
    });

    it('clasifica como complex cuando maxLoops >= 6', () => {
        const { complexity } = classifyTaskComplexity(
            'busca fuentes y revisa todo el documento completo',
            true, 'full', false, undefined, 50,
        );
        expect(complexity).toBe('complex');
    });

    it('retorna al menos 2 loops para evitar que el agente no pueda completar nada', () => {
        const { maxLoops } = classifyTaskComplexity(
            'x', false, 'full', false, 1,
        );
        expect(maxLoops).toBeGreaterThanOrEqual(2);
    });
});

describe('buildVisibleTaskSteps — pasos visibles del plan', () => {
    it('incluye paso de búsqueda cuando se planifica web_search', () => {
        const steps = buildVisibleTaskSteps(
            'research_edit', 'complex',
            ['web_search'], [], 'full', true,
        );
        expect(steps.some(s => s.toLowerCase().includes('internet'))).toBe(true);
    });

    it('incluye paso de verificación cuando se planifica verify_links', () => {
        const steps = buildVisibleTaskSteps(
            'format_review', 'moderate',
            ['verify_links'], [], 'full', true,
        );
        expect(steps.some(s => s.toLowerCase().includes('http') || s.toLowerCase().includes('enlace'))).toBe(true);
    });

    it('incluye skill activado cuando se carga un skill', () => {
        const steps = buildVisibleTaskSteps(
            'simple_edit', 'simple',
            ['skill_Editor_de_Estilo'], ['Editor_de_Estilo'], 'full', true,
        );
        expect(steps.some(s => s.includes('Editor_de_Estilo'))).toBe(true);
    });

    it('siempre inicia con análisis de la petición', () => {
        const steps = buildVisibleTaskSteps('general_query', 'simple', [], [], 'full', false);
        expect(steps[0]).toContain('Analizar');
    });

    it('termina con verificación de bloques generados', () => {
        const steps = buildVisibleTaskSteps('simple_edit', 'simple', [], [], 'full', true);
        expect(steps[steps.length - 1]).toContain('Verificar');
    });
});
