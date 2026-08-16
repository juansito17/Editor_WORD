import { describe, it, expect } from 'vitest';
import { classifyTaskComplexity, classifyTaskType, buildVisibleTaskSteps } from '../src/lib/taskClassifier';

describe('classifyTaskType - sin heuristicas por texto', () => {
    it('delega la intencion documental al modelo y retorna simple_edit si hay documento', () => {
        const taskType = classifyTaskType(
            'Revisa el documento completo contra esta guia, sin modificar nada. Devuelve un informe con omisiones y errores de formato.',
            'full', false, true,
        );

        expect(taskType).toBe('simple_edit');
    });

    it('retorna general_query cuando no hay documento', () => {
        const taskType = classifyTaskType(
            'Corrige las citas del documento en APA 7',
            'full', false, false,
        );

        expect(taskType).toBe('general_query');
    });
});

describe('classifyTaskComplexity - presupuesto por estructura', () => {
    it('no cambia maxLoops por el contenido textual si la estructura es igual', () => {
        const { maxLoops: simpleText } = classifyTaskComplexity(
            'agrega un parrafo sobre conclusiones',
            true, 'full', false,
        );
        const { maxLoops: researchText } = classifyTaskComplexity(
            'busca todas las fuentes y verifica cada referencia del documento completo',
            true, 'full', false,
        );

        expect(researchText).toBe(simpleText);
    });

    it('incrementa maxLoops con documentos grandes (>40 bloques)', () => {
        const { maxLoops: pequeno } = classifyTaskComplexity(
            'corrige el formato', true, 'full', false, undefined, 10,
        );
        const { maxLoops: grande } = classifyTaskComplexity(
            'corrige el formato', true, 'full', false, undefined, 45,
        );
        expect(grande).toBeGreaterThan(pequeno);
    });

    it('incrementa maxLoops con documentos muy grandes (>100 bloques)', () => {
        const { maxLoops: mediano } = classifyTaskComplexity(
            'texto irrelevante para el clasificador', true, 'full', false, undefined, 45,
        );
        const { maxLoops: grande } = classifyTaskComplexity(
            'texto irrelevante para el clasificador', true, 'full', false, undefined, 139,
        );
        expect(grande).toBeGreaterThan(mediano);
    });

    it('incrementa maxLoops por volumen de referencias', () => {
        const { maxLoops: sinRefs } = classifyTaskComplexity(
            'texto irrelevante para el clasificador', true, 'full', false, undefined, 20, 0,
        );
        const { maxLoops: conRefs } = classifyTaskComplexity(
            'texto irrelevante para el clasificador', true, 'full', false, undefined, 20, 22,
        );
        expect(conRefs).toBeGreaterThan(sinRefs);
    });

    it('respeta skillMaxLoops como base cuando esta presente', () => {
        const { maxLoops } = classifyTaskComplexity(
            'tarea generica', true, 'full', false, 1,
        );
        expect(maxLoops).toBeLessThanOrEqual(3);
    });

    it('retorna complex para long-form plan sin importar el mensaje', () => {
        const { complexity, maxLoops } = classifyTaskComplexity(
            'agrega un parrafo', true, 'full', true,
        );
        expect(complexity).toBe('complex');
        expect(maxLoops).toBe(6);
    });

    it('aumenta maxLoops para long-form por tamano del documento y referencias', () => {
        const { complexity, maxLoops } = classifyTaskComplexity(
            'texto semanticamente irrelevante para el clasificador',
            true, 'full', true, undefined, 139, 22,
        );
        expect(complexity).toBe('complex');
        expect(maxLoops).toBeGreaterThanOrEqual(10);
    });

    it('no excede el maximo de 30 loops por ninguna combinacion de factores', () => {
        const { maxLoops } = classifyTaskComplexity(
            'texto semanticamente irrelevante para el clasificador',
            true, 'full', false, 20, 100, 100,
        );
        expect(maxLoops).toBeLessThanOrEqual(30);
    });

    it('clasifica como complex cuando maxLoops >= 6', () => {
        const { complexity } = classifyTaskComplexity(
            'texto semanticamente irrelevante para el clasificador',
            true, 'full', false, undefined, 50, 22,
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

describe('buildVisibleTaskSteps - pasos visibles del plan', () => {
    it('incluye paso de busqueda cuando se planifica web_search', () => {
        const steps = buildVisibleTaskSteps(
            'research_edit', 'complex',
            ['web_search'], [], 'full', true,
        );
        expect(steps.some(s => s.toLowerCase().includes('internet'))).toBe(true);
    });

    it('incluye paso de verificacion cuando se planifica verify_links', () => {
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

    it('siempre inicia con analisis de la peticion', () => {
        const steps = buildVisibleTaskSteps('general_query', 'simple', [], [], 'full', false);
        expect(steps[0]).toContain('Analizar');
    });

    it('muestra redacción documental cuando el lienzo está vacío y la tarea es simple_edit', () => {
        const steps = buildVisibleTaskSteps('simple_edit', 'simple', [], [], 'full', false);
        expect(steps.some(s => s.includes('Redactar y estructurar'))).toBe(true);
    });

    it('termina con verificacion de bloques generados', () => {
        const steps = buildVisibleTaskSteps('simple_edit', 'simple', [], [], 'full', true);
        expect(steps[steps.length - 1]).toContain('Verificar');
    });

    it('no incluye aplicar cambios para revision documental sin edicion', () => {
        const steps = buildVisibleTaskSteps('document_review', 'complex', [], [], 'full', true);

        expect(steps.some(s => s.includes('Aplicar cambios'))).toBe(false);
        expect(steps.some(s => s.includes('Emitir informe'))).toBe(true);
        expect(steps[steps.length - 1]).toContain('no se generen cambios');
    });
});
