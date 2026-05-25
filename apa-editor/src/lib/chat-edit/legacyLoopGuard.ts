import { detectLoopBeforeExecution, type LoopDetectionState } from '@/lib/loopDetection';
import type { ToolCall } from './plannerToolDeclarations';

export function evaluateLegacyLoopBeforeExecution(
    loopDetectionState: LoopDetectionState,
    callsToRun: ToolCall[],
): {
    shouldStop: boolean;
    shouldWarn: boolean;
    message: string;
    guardReason?: 'loop-detected' | 'loop-warning';
} {
    const loopCheck = detectLoopBeforeExecution(loopDetectionState, callsToRun);
    if (loopCheck.level === 'critical') {
        return {
            shouldStop: true,
            shouldWarn: false,
            message: loopCheck.message ?? 'Bucle detectado.',
            guardReason: 'loop-detected',
        };
    }
    if (loopCheck.level === 'warning') {
        return {
            shouldStop: false,
            shouldWarn: true,
            message: loopCheck.message ?? '',
            guardReason: 'loop-warning',
        };
    }
    return {
        shouldStop: false,
        shouldWarn: false,
        message: '',
    };
}
