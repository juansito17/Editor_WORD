import { describe, it, expect } from 'vitest';
import {
    createLoopDetectionState,
    detectLoopBeforeExecution,
    recordToolCallResults,
    checkNoProgressWarning,
} from '../src/lib/loopDetection';

describe('loopDetection — circuit breaker umbrales', () => {
    it('circuitBreakerMax por defecto es 30', () => {
        const state = createLoopDetectionState();
        expect(state.circuitBreakerMax).toBe(30);
    });

    it('circuitBreakerWarning por defecto es 20', () => {
        const state = createLoopDetectionState();
        expect(state.circuitBreakerWarning).toBe(20);
    });

    it('emite warning al superar circuitBreakerWarning pero no el max', () => {
        const state = createLoopDetectionState({ circuitBreakerWarning: 5, circuitBreakerMax: 10 });
        state.totalCalls = 5;

        const result = detectLoopBeforeExecution(state, [{ name: 'web_search', args: { query: 'test' } }]);

        expect(result.level).toBe('warning');
        expect(result.detector).toBe('global_circuit_breaker');
        expect(result.message).toContain('Advertencia');
    });

    it('emite critical al superar circuitBreakerMax', () => {
        const state = createLoopDetectionState({ circuitBreakerWarning: 5, circuitBreakerMax: 10 });
        state.totalCalls = 10;

        const result = detectLoopBeforeExecution(state, [{ name: 'web_search', args: { query: 'test' } }]);

        expect(result.level).toBe('critical');
        expect(result.detector).toBe('global_circuit_breaker');
    });

    it('retorna ok cuando el total está bajo el umbral de warning', () => {
        const state = createLoopDetectionState({ circuitBreakerWarning: 20, circuitBreakerMax: 30 });
        state.totalCalls = 5;

        const result = detectLoopBeforeExecution(state, [{ name: 'web_search', args: { query: 'test' } }]);

        expect(result.level).toBe('ok');
        expect(result.detector).toBe('none');
    });
});

describe('loopDetection — detección de repetición genérica', () => {
    it('emite warning cuando una herramienta se repite 2 veces con los mismos args', () => {
        const state = createLoopDetectionState();
        const call = { name: 'web_search', args: { query: 'test' } };
        recordToolCallResults(state, [call], ['resultado 1']);

        const result = detectLoopBeforeExecution(state, [call]);

        expect(result.level).toBe('warning');
        expect(result.detector).toBe('generic_repeat');
    });

    it('emite critical cuando una herramienta se repite 3 veces con los mismos args', () => {
        const state = createLoopDetectionState();
        const call = { name: 'verify_links', args: { urls: [] } };
        recordToolCallResults(state, [call], ['r1']);
        recordToolCallResults(state, [call], ['r2']);

        const result = detectLoopBeforeExecution(state, [call]);

        expect(result.level).toBe('critical');
        expect(result.detector).toBe('generic_repeat');
        expect(result.message).toContain('verify_links');
    });

    it('no detecta repetición cuando los args son diferentes', () => {
        const state = createLoopDetectionState();
        recordToolCallResults(state, [{ name: 'web_search', args: { query: 'query A' } }], ['resultado A']);

        const result = detectLoopBeforeExecution(state, [{ name: 'web_search', args: { query: 'query B' } }]);

        expect(result.level).toBe('ok');
    });
});

describe('loopDetection — detección ping-pong', () => {
    it('detecta patrón ping-pong con 4 llamadas alternadas sin cambio de resultado', () => {
        // repeatWarning alto para que generic_repeat no dispare antes que ping-pong
        const state = createLoopDetectionState({ repeatWarning: 4, repeatCritical: 5 });
        const callA = { name: 'web_search', args: { query: 'a' } };
        const callB = { name: 'verify_links', args: { urls: ['https://example.com'] } };

        recordToolCallResults(state, [callA], ['resultado-a']);
        recordToolCallResults(state, [callB], ['resultado-b']);
        recordToolCallResults(state, [callA], ['resultado-a']); // mismo resultado que la 1ª
        recordToolCallResults(state, [callB], ['resultado-b']); // mismo resultado que la 2ª

        const result = detectLoopBeforeExecution(state, [callA]);

        expect(result.level).toBe('critical');
        expect(result.detector).toBe('ping_pong');
    });

    it('no detecta ping-pong si los resultados cambian', () => {
        const state = createLoopDetectionState();
        const callA = { name: 'web_search', args: { query: 'a' } };
        const callB = { name: 'verify_links', args: { urls: [] } };

        recordToolCallResults(state, [callA], ['resultado-a-v1']);
        recordToolCallResults(state, [callB], ['resultado-b']);
        recordToolCallResults(state, [callA], ['resultado-a-v2']); // resultado diferente
        recordToolCallResults(state, [callB], ['resultado-b']);

        const result = detectLoopBeforeExecution(state, [callA]);

        // generic_repeat puede dispararse (callA se llama 2 veces), pero NO debe ser ping-pong
        expect(result.detector).not.toBe('ping_pong');
    });
});

describe('loopDetection — seguimiento de progreso (QW-4)', () => {
    it('incrementa noProgressRounds cuando el resultado es repetido', () => {
        const state = createLoopDetectionState();
        const call = { name: 'web_search', args: { query: 'test' } };

        recordToolCallResults(state, [call], ['resultado idéntico']);
        expect(state.noProgressRounds).toBe(0); // primer resultado siempre es nuevo

        recordToolCallResults(state, [call], ['resultado idéntico']);
        expect(state.noProgressRounds).toBe(1);

        recordToolCallResults(state, [call], ['resultado idéntico']);
        expect(state.noProgressRounds).toBe(2);
    });

    it('resetea noProgressRounds cuando aparece un resultado nuevo', () => {
        const state = createLoopDetectionState();
        const call = { name: 'web_search', args: { query: 'test' } };

        recordToolCallResults(state, [call], ['resultado A']);
        recordToolCallResults(state, [call], ['resultado A']); // noProgressRounds = 1
        recordToolCallResults(state, [call], ['resultado B']); // nuevo → reset

        expect(state.noProgressRounds).toBe(0);
    });

    it('checkNoProgressWarning retorna null cuando no hay suficientes rondas sin progreso', () => {
        const state = createLoopDetectionState();
        state.noProgressRounds = 1;

        expect(checkNoProgressWarning(state)).toBeNull();
    });

    it('checkNoProgressWarning retorna mensaje cuando se supera el umbral', () => {
        const state = createLoopDetectionState();
        state.noProgressRounds = 2;

        const msg = checkNoProgressWarning(state);

        expect(msg).not.toBeNull();
        expect(msg).toContain('2 rondas');
        expect(msg).toContain('LOOP DETECTOR');
    });
});

describe('loopDetection — totalCalls se acumula correctamente', () => {
    it('totalCalls suma las llamadas de cada ronda', () => {
        const state = createLoopDetectionState();
        recordToolCallResults(state,
            [{ name: 'web_search', args: {} }, { name: 'verify_links', args: {} }],
            ['r1', 'r2'],
        );
        expect(state.totalCalls).toBe(2);

        recordToolCallResults(state, [{ name: 'resolve_doi', args: { doi: '10.1/x' } }], ['r3']);
        expect(state.totalCalls).toBe(3);
    });
});
