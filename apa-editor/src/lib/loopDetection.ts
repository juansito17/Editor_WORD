/**
 * loopDetection.ts
 * Detecta bucles infinitos en el loop agentico del planner.
 * Inspirado en OpenClaw tool-loop-detection.ts + Cline task loop guards.
 *
 * Tres detectores:
 *  - generic_repeat: misma firma (toolName + argsHash) >= umbral veces
 *  - ping_pong: alternancia de dos firmas idénticas sin cambio de resultado
 *  - global_circuit_breaker: total de llamadas supera el máximo absoluto
 */

import { createHash } from 'crypto';

export type LoopDetectionLevel = 'ok' | 'warning' | 'critical';

export interface ToolCallRecord {
    toolName: string;
    argsHash: string;
    resultHash: string;
}

export interface LoopDetectionState {
    window: ToolCallRecord[];
    /** Máximo de entradas en la ventana deslizante */
    windowSize: number;
    /** Umbral de repetición para warning */
    repeatWarning: number;
    /** Umbral de repetición para critical (romper loop) */
    repeatCritical: number;
    /** Total absoluto de llamadas antes de advertencia previa al circuit breaker */
    circuitBreakerWarning: number;
    /** Total absoluto de llamadas antes de circuit breaker */
    circuitBreakerMax: number;
    totalCalls: number;
    /** Hashes de resultados vistos recientemente (para detectar no-progreso real) */
    recentResultHashes: Set<string>;
    /** Rondas consecutivas sin resultado nuevo */
    noProgressRounds: number;
    /** Umbral de rondas sin progreso para emitir warning */
    noProgressWarningThreshold: number;
}

export interface LoopDetectionResult {
    level: LoopDetectionLevel;
    /** Mensaje de advertencia a inyectar en toolContextStr */
    message: string | null;
    /** Detector que disparó */
    detector: 'none' | 'generic_repeat' | 'ping_pong' | 'global_circuit_breaker';
    /** Número de repeticiones detectadas */
    count: number;
}

/** Crea un hash corto estable de un valor arbitrario */
function hashValue(value: unknown): string {
    const stable = JSON.stringify(value, Object.keys(value as object ?? {}).sort());
    return createHash('sha256').update(stable).digest('hex').slice(0, 12);
}

/** Crea el hash de firma de una llamada: toolName + args ordenados */
export function hashToolCall(toolName: string, args: unknown): string {
    return `${toolName}:${hashValue(args)}`;
}

/** Crea el hash del resultado de una llamada */
export function hashResult(result: unknown): string {
    if (typeof result === 'string') {
        return createHash('sha256').update(result.slice(0, 2000)).digest('hex').slice(0, 12);
    }
    return hashValue(result);
}

/** Inicializa un estado limpio de detección para un request */
export function createLoopDetectionState(overrides?: Partial<LoopDetectionState>): LoopDetectionState {
    return {
        window: [],
        windowSize: 30,
        repeatWarning: 2,
        repeatCritical: 3,
        circuitBreakerWarning: 20,
        circuitBreakerMax: 30,
        totalCalls: 0,
        recentResultHashes: new Set<string>(),
        noProgressRounds: 0,
        noProgressWarningThreshold: 2,
        ...overrides,
    };
}

/**
 * Registra una lista de llamadas de herramientas (antes de ejecutarlas)
 * y retorna el nivel de detección.
 */
export function detectLoopBeforeExecution(
    state: LoopDetectionState,
    calls: Array<{ name: string; args: unknown }>,
): LoopDetectionResult {
    // Circuit breaker global
    const incoming = calls.length;
    if (state.totalCalls + incoming > state.circuitBreakerMax) {
        return {
            level: 'critical',
            message: `[LOOP DETECTOR] Circuit breaker: se han ejecutado ${state.totalCalls} llamadas de herramientas en este request (máximo ${state.circuitBreakerMax}). Procede directamente a generar la respuesta final sin usar más herramientas.`,
            detector: 'global_circuit_breaker',
            count: state.totalCalls + incoming,
        };
    }
    if (state.totalCalls + incoming > state.circuitBreakerWarning) {
        return {
            level: 'warning',
            message: `[LOOP DETECTOR] Advertencia: ${state.totalCalls + incoming} llamadas de herramientas en este request (umbral de alerta: ${state.circuitBreakerWarning}). Considera generar la respuesta final pronto.`,
            detector: 'global_circuit_breaker',
            count: state.totalCalls + incoming,
        };
    }

    // Detectar repetición de firma (generic_repeat)
    const signatureCounts = new Map<string, number>();
    for (const record of state.window) {
        const sig = `${record.toolName}:${record.argsHash}`;
        signatureCounts.set(sig, (signatureCounts.get(sig) ?? 0) + 1);
    }

    for (const call of calls) {
        const argsHash = hashValue(call.args);
        const sig = `${call.name}:${argsHash}`;
        const existingCount = signatureCounts.get(sig) ?? 0;

        if (existingCount >= state.repeatCritical - 1) {
            return {
                level: 'critical',
                message: `[LOOP DETECTOR] La herramienta "${call.name}" se ha llamado ${existingCount + 1} veces con los mismos argumentos. Esto indica un bucle. Cambia de estrategia o procede a generar la respuesta final.`,
                detector: 'generic_repeat',
                count: existingCount + 1,
            };
        }

        if (existingCount >= state.repeatWarning - 1) {
            return {
                level: 'warning',
                message: `[LOOP DETECTOR] Advertencia: "${call.name}" ya se ejecutó ${existingCount + 1} veces con argumentos idénticos. Considera cambiar la consulta o proceder con la información disponible.`,
                detector: 'generic_repeat',
                count: existingCount + 1,
            };
        }
    }

    // Detectar ping-pong: últimas 4 llamadas alternan entre 2 firmas sin cambio de resultado
    if (state.window.length >= 4) {
        const last4 = state.window.slice(-4);
        const sig0 = `${last4[0].toolName}:${last4[0].argsHash}`;
        const sig1 = `${last4[1].toolName}:${last4[1].argsHash}`;
        const sig2 = `${last4[2].toolName}:${last4[2].argsHash}`;
        const sig3 = `${last4[3].toolName}:${last4[3].argsHash}`;
        const res0 = last4[0].resultHash;
        const res1 = last4[1].resultHash;
        const res2 = last4[2].resultHash;
        const res3 = last4[3].resultHash;

        const isPingPong =
            sig0 === sig2 && sig1 === sig3 && sig0 !== sig1 &&
            res0 === res2 && res1 === res3;

        if (isPingPong) {
            return {
                level: 'critical',
                message: `[LOOP DETECTOR] Detectado patrón ping-pong: las herramientas "${last4[0].toolName}" y "${last4[1].toolName}" se alternan sin cambio de resultado. Procede a generar la respuesta final con el contexto ya recopilado.`,
                detector: 'ping_pong',
                count: 4,
            };
        }
    }

    return { level: 'ok', message: null, detector: 'none', count: 0 };
}

/**
 * Registra las llamadas ejecutadas y sus resultados en la ventana deslizante.
 * Llamar DESPUÉS de ejecutar cada ronda de herramientas.
 */
export function recordToolCallResults(
    state: LoopDetectionState,
    calls: Array<{ name: string; args: unknown }>,
    results: string[],
): void {
    let roundHasNewResult = false;
    for (let i = 0; i < calls.length; i++) {
        const call = calls[i];
        const result = results[i] ?? '';
        const rHash = hashResult(result);
        const record: ToolCallRecord = {
            toolName: call.name,
            argsHash: hashValue(call.args),
            resultHash: rHash,
        };
        state.window.push(record);
        if (state.window.length > state.windowSize) {
            state.window.shift();
        }
        if (!state.recentResultHashes.has(rHash)) {
            state.recentResultHashes.add(rHash);
            roundHasNewResult = true;
        }
    }
    state.totalCalls += calls.length;
    if (calls.length > 0) {
        if (roundHasNewResult) {
            state.noProgressRounds = 0;
        } else {
            state.noProgressRounds++;
        }
    }
}

/**
 * Verifica si el agente lleva N rondas sin obtener resultados nuevos.
 * Retorna un mensaje de warning o null si no hay problema.
 */
export function checkNoProgressWarning(state: LoopDetectionState): string | null {
    if (state.noProgressRounds >= state.noProgressWarningThreshold) {
        return `[LOOP DETECTOR] Las últimas ${state.noProgressRounds} rondas de herramientas no han aportado información nueva. Considera cambiar de estrategia o proceder a generar la respuesta final con el contexto ya disponible.`;
    }
    return null;
}
