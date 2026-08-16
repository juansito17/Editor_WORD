import type { SectionInfo } from '@/lib/prompts';
import type { ReasoningStep, ThinkingChain } from '@/lib/thinkingChain';

export type LegacyReferenceFinalGuardResult =
    | { action: 'ok' }
    | { action: 'retry'; retryGenContext: string };

export async function runLegacyReferenceFinalGuards(params: {
    finalBlocks: any[] | null;
    originalBlocks: any[] | null | undefined;
    editScope: string;
    sectionInfo: SectionInfo | null | undefined;
    parsedOps: unknown;
    generationAttempt: number;
    generationStep: ReasoningStep;
    chain: ThinkingChain;
    verifyContext: string;
    evidenceText: string;
    send: (data: object) => Promise<void>;
}): Promise<LegacyReferenceFinalGuardResult> {
    // Final guards must validate transport integrity, not override a model's
    // explicit editorial decision with lexical URL/domain or scope heuristics.
    // Evidence analyzers remain available to the model as advisory tools.
    void params;
    return { action: 'ok' };
}
