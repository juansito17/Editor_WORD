/**
 * thinkingChain.ts
 * Gestión del razonamiento visible del agente IA.
 * Emite ReasoningStep estructurados que el frontend puede mostrar en tiempo real.
 */

/** 'message' is prose the agent wrote between tool calls. */
export type ReasoningPhase = 'plan' | 'skill_route' | 'execute' | 'verify' | 'reflect' | 'thought' | 'message';
export type StepOutcome = 'ok' | 'partial' | 'skipped' | 'failed';
export type StepStatus = 'pending' | 'running' | 'completed' | 'skipped' | 'failed';

export interface ReasoningStep {
    phase: ReasoningPhase;
    stepIndex: number;
    label: string;
    detail: string;
    fullText?: string;
    confidence?: number;    // 0-1, usado en skill_route
    toolName?: string;      // herramienta o skill involucrada
    outcome?: StepOutcome;  // se rellena tras la ejecución
    status?: StepStatus;    // ciclo de vida del paso: pending → running → done
}

export interface TaskPlan {
    taskType: string;
    steps: string[];
    estimatedLoops: number;
    selectedSkills: string[];
}

export interface VerificationCheck {
    name: string;
    result: 'ok' | 'warning' | 'fail';
    detail: string;
}

export interface VerificationResult {
    passed: boolean;
    checks: VerificationCheck[];
    corrections: string[];
}

export interface ThinkingChain {
    steps: ReasoningStep[];
    currentPhase: ReasoningPhase;
    stepCounter: number;
    startTime: number;
}

/** Crea una nueva cadena de pensamiento vacía */
export function createThinkingChain(): ThinkingChain {
    return {
        steps: [],
        currentPhase: 'plan',
        stepCounter: 0,
        startTime: Date.now(),
    };
}

/** Añade un paso al chain y devuelve el paso creado (con stepIndex asignado) */
export function addStep(
    chain: ThinkingChain,
    step: Omit<ReasoningStep, 'stepIndex'>
): ReasoningStep {
    chain.stepCounter += 1;
    const newStep: ReasoningStep = { ...step, stepIndex: chain.stepCounter };
    chain.steps.push(newStep);
    chain.currentPhase = step.phase;
    return newStep;
}

/** Actualiza el outcome de un paso ya existente (in-place) */
export function finalizeStep(
    chain: ThinkingChain,
    stepIndex: number,
    outcome: StepOutcome
): ReasoningStep | undefined {
    const step = chain.steps.find(s => s.stepIndex === stepIndex);
    if (step) step.outcome = outcome;
    return step;
}

/** Construye el payload task_plan para emitir antes del bucle */
export function buildTaskPlanPayload(
    taskType: string,
    steps: string[],
    estimatedLoops: number,
    selectedSkills: string[]
): TaskPlan {
    return { taskType, steps, estimatedLoops, selectedSkills };
}

/** Icono de fase para logging/UI */
export const PHASE_ICONS: Record<ReasoningPhase, string> = {
    plan: '⚙',
    skill_route: '⚡',
    execute: '▶',
    verify: '✓',
    reflect: '💭',
    thought: 'thinking',
    message: '…',
};
