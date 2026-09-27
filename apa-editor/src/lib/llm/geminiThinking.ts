import type { GeminiRestModelId } from './modelCatalog';

/**
 * Detecta si un modelo es de la familia Gemini 3+ (usa thinkingLevel en vez de thinkingBudget).
 */
export function isGemini3Model(model: string): boolean {
    return /^gemini-3/.test(model);
}

export function buildGeminiThinkingConfig(
    model: GeminiRestModelId,
    thinkingBudget?: number,
): Record<string, unknown> | undefined {
    if (!/^gemini-(2\.5|3)/.test(model)) return undefined;
    if (!Number.isFinite(thinkingBudget)) return undefined;

    const budget = Math.trunc(thinkingBudget ?? 0);

    // Gemini 3+ usa thinkingLevel (string) en vez de thinkingBudget (numérico).
    // La guía dice: no usar ambos en la misma solicitud.
    // Mapeo: 0-4096 → LOW, 4097-8192 → MEDIUM, >8192 → HIGH
    if (isGemini3Model(model)) {
        let level: string;
        if (budget < 0) return undefined;
        if (budget <= 4096) level = 'LOW';
        else if (budget <= 8192 && !model.includes('pro')) level = 'MEDIUM';
        else level = 'HIGH';
        return {
            thinkingLevel: level,
            includeThoughts: true,
        };
    }

    return {
        thinkingBudget: budget < 0 ? -1 : Math.min(
            model.includes('pro') ? 32768 : 24576,
            model.includes('pro') ? Math.max(128, budget)
                : model.includes('lite') && budget > 0 ? Math.max(512, budget) : Math.max(0, budget),
        ),
        includeThoughts: true,
    };
}

