/**
 * Calculadora de costos para modelos Gemini API.
 *
 * Precios oficiales por 1M tokens (USD), según la tabla de precios de Google.
 * Fuente: https://ai.google.dev/pricing
 *
 * Nota: Los modelos "preview" pueden tener precios sujetos a cambios.
 */

export interface GeminiUsageMetadata {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
    thoughtsTokenCount?: number;
    cacheHitTokens?: number;
}

export interface GeminiCostBreakdown {
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheHitTokens: number;
    billableInputTokens: number;
    inputCost: number;
    outputCost: number;
    totalCost: number;
    currency: string;
}

// Precios por 1M tokens (input / output) en USD
// Soporta precios escalonados por volumen de tokens de entrada.
// Cada entrada es un array de tramos ordenados por límite inferior ascendente.
// El campo `upTo` es el número máximo de tokens de entrada para ese tramo.
// null en `upTo` significa "sin límite superior" (tramo final).

interface PricingTier {
    upTo: number | null; // Máximo de tokens de entrada para este tramo (null = sin límite)
    input: number;       // Precio por 1M tokens de entrada
    output: number;      // Precio por 1M tokens de salida
    cacheHit?: number;   // Precio por 1M tokens de entrada (cache hit)
}

// Ordenados de menor a mayor upTo; el último tramo siempre tiene upTo: null
const GEMINI_PRICING: Record<string, PricingTier[]> = {
    'gemini-2.5-flash': [
        { upTo: 200_000, input: 0.075, output: 0.30 },
        { upTo: null, input: 0.15, output: 0.60 },
    ],
    'gemini-2.5-flash-lite': [
        { upTo: null, input: 0.0375, output: 0.15 },
    ],
    'gemini-2.5-pro': [
        { upTo: 200_000, input: 1.25, output: 10.00 },
        { upTo: null, input: 2.50, output: 15.00 },
    ],
    'gemini-3-flash-preview': [
        { upTo: null, input: 0.50, output: 3.00 },
    ],
    'gemini-3-pro-preview': [
        { upTo: null, input: 1.25, output: 5.00 },
    ],
    'gemini-3-pro-image-preview': [
        { upTo: null, input: 2.00, output: 5.00 },
    ],
    'gemini-3.1-pro-preview': [
        { upTo: 200_000, input: 2.00, output: 12.00 },
        { upTo: null, input: 4.00, output: 18.00 },
    ],
    'gemini-3.1-flash-lite-preview': [
        { upTo: null, input: 0.25, output: 1.50 },
    ],
    'gemini-3.1-flash-image-preview': [
        { upTo: null, input: 0.25, output: 1.50 },
    ],
    'gemma-4-31b-it': [
        { upTo: null, input: 0.00, output: 0.00 },
    ],
    'deepseek-chat': [
        { upTo: null, input: 0.14, output: 0.28, cacheHit: 0.0028 },
    ],
    'deepseek-reasoner': [
        { upTo: null, input: 0.14, output: 0.28, cacheHit: 0.0028 },
    ],
    'deepseek-v4-flash': [
        { upTo: null, input: 0.14, output: 0.28, cacheHit: 0.0028 },
    ],
    'deepseek-v4-pro': [
        { upTo: null, input: 0.435, output: 0.87, cacheHit: 0.003625 },
    ],
};

/**
 * Busca los tramos de precio para un modelo (coincidencia exacta o por prefijo).
 */
function findPricing(model: string): PricingTier[] | null {
    // Coincidencia exacta
    if (GEMINI_PRICING[model]) return GEMINI_PRICING[model];

    // Buscar por prefijo (ej: "gemini-2.5-flash-preview-05-20" → "gemini-2.5-flash")
    const keys = Object.keys(GEMINI_PRICING);
    // Ordenar de más largo a más corto para hacer match más específico primero
    keys.sort((a, b) => b.length - a.length);
    for (const key of keys) {
        if (model.startsWith(key)) return GEMINI_PRICING[key];
    }

    return null;
}

/**
 * Selecciona el tramo de precio correcto según la cantidad de tokens de entrada.
 */
function selectTier(tiers: PricingTier[], inputTokens: number): PricingTier {
    for (const tier of tiers) {
        if (tier.upTo === null || inputTokens <= tier.upTo) return tier;
    }
    // Fallback al último tramo (no debería llegar aquí si el array está bien formado)
    return tiers[tiers.length - 1];
}

/**
 * Calcula el costo desglosado de una llamada a la API de Gemini.
 */
export function calculateGeminiCost(
    model: string,
    usage: GeminiUsageMetadata,
): GeminiCostBreakdown | null {
    const pricing = findPricing(model);
    if (!pricing) return null;

    const inputTokens = usage.promptTokenCount ?? 0;
    const outputTokens = usage.candidatesTokenCount ?? 0;
    const cacheHitTokens = usage.cacheHitTokens ?? 0;

    // Seleccionar el tramo de precio según la cantidad de tokens de entrada
    const tier = selectTier(pricing, inputTokens);

    let inputCost = 0;
    if (cacheHitTokens > 0 && tier.cacheHit !== undefined) {
        const cacheMissTokens = Math.max(0, inputTokens - cacheHitTokens);
        inputCost = (cacheMissTokens / 1_000_000) * tier.input + (cacheHitTokens / 1_000_000) * tier.cacheHit;
    } else {
        inputCost = (inputTokens / 1_000_000) * tier.input;
    }

    const outputCost = (outputTokens / 1_000_000) * tier.output;
    const totalCost = inputCost + outputCost;

    return {
        model,
        inputTokens,
        outputTokens,
        cacheHitTokens,
        billableInputTokens: Math.max(0, inputTokens - cacheHitTokens),
        inputCost: Math.round(inputCost * 1_000_000) / 1_000_000,
        outputCost: Math.round(outputCost * 1_000_000) / 1_000_000,
        totalCost: Math.round(totalCost * 1_000_000) / 1_000_000,
        currency: 'USD',
    };
}

/**
 * Formatea un costo en USD de forma legible.
 * Ej: 0.001234 → "$0.001234 USD"
 * Ej: 1.5 → "$1.50 USD"
 * Ej: 0.000000 → "Gratis"
 */
export function formatCost(cost: number): string {
    if (cost === 0) return 'Gratis';
    if (cost < 0.0001) return `$${cost.toFixed(6)} USD`;
    if (cost < 0.01) return `$${cost.toFixed(4)} USD`;
    return `$${cost.toFixed(4)} USD`;
}

/**
 * Formatea una cantidad de tokens con separador de miles.
 */
export function formatTokens(tokens: number): string {
    return tokens.toLocaleString('en-US');
}
