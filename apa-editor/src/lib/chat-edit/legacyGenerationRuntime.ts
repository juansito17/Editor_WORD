import type { LLMMessage } from '@/lib/llm';
import type { ToolPlannerProvider } from './plannerToolDeclarations';

const THINKING_BUDGET_BY_COMPLEXITY: Record<string, number> = {
    trivial: 0,
    simple: 4096,
    moderate: 8192,
    complex: 16384,
};

export function resolveLegacyGenerationThinkingBudget(params: {
    complexity: string;
    generationAttempt: number;
}): number {
    const thinkingBudgetBase = THINKING_BUDGET_BY_COMPLEXITY[params.complexity] ?? 4096;
    return params.generationAttempt > 1
        ? Math.min(thinkingBudgetBase + 4000, 16384)
        : thinkingBudgetBase;
}

export function buildLegacyEffectiveSystemPrompt(params: {
    systemPrompt: string;
    provider: ToolPlannerProvider;
    thinkingBudget: number;
}): string {
    if (params.provider !== 'claude-code' || params.thinkingBudget <= 0) {
        return params.systemPrompt;
    }
    const thinkLevel =
        params.thinkingBudget <= 4096 ? 'low' :
            params.thinkingBudget <= 8192 ? 'medium' : 'high';
    return `${params.systemPrompt}\n\nRuntime: thinking=${thinkLevel}`;
}

export function buildLegacyEditorMessages(params: {
    recentHistory: Array<{ role: string; content: string }>;
    prompt: string;
}): LLMMessage[] {
    return [
        ...params.recentHistory
            .filter((_, i, arr) => {
                if (i === 0 && arr[0].role === 'assistant' && arr.length === 1) return false;
                return true;
            })
            .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
        { role: 'user' as const, content: params.prompt },
    ];
}
