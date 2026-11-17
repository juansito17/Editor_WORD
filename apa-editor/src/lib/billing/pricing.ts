import { calculateGeminiCost } from '@/lib/geminiCostCalculator';

/**
 * What an AI call costs the operator, in micro-USD (1 USD = 1_000_000). Credits are debited
 * with this amount (see credits.ts), so a model without a known price must never come out free:
 * it is priced at the fallback rates, which are deliberately high.
 */

export const MICROS_PER_USD = 1_000_000;

export interface NormalizedUsage {
    /** Every input token, cached ones included. */
    inputTokens: number;
    /** Output tokens, reasoning/thinking included. */
    outputTokens: number;
    /** Input tokens read from the provider's cache (cheaper). */
    cachedTokens: number;
}

interface Rates {
    /** USD per million tokens. */
    input: number;
    output: number;
    cacheHit?: number;
}

const DEFAULT_FALLBACK_RATES: Rates = { input: 5, output: 25 };

function num(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Providers report usage in their own shapes: Gemini (`promptTokenCount`, `candidatesTokenCount`,
 * `thoughtsTokenCount`, which Gemini bills as output but leaves out of the candidates),
 * OpenAI/Z.AI/DeepSeek (`prompt_tokens`/`input_tokens`, reasoning already inside the output) and
 * Anthropic (`input_tokens` without the cache reads/writes, which come separately).
 */
export function normalizeUsage(raw: unknown): NormalizedUsage {
    const u = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
    const anthropicCacheRead = num(u.cache_read_input_tokens);
    const anthropicCacheWrite = num(u.cache_creation_input_tokens);
    const baseInput = num(u.promptTokenCount ?? u.input_tokens ?? u.prompt_tokens ?? u.total_input_tokens);
    const inputTokens = baseInput + anthropicCacheRead + anthropicCacheWrite;
    const outputTokens = num(u.candidatesTokenCount ?? u.output_tokens ?? u.completion_tokens ?? u.total_output_tokens)
        + num(u.thoughtsTokenCount ?? u.total_thought_tokens);
    const cachedTokens = Math.min(inputTokens, num(
        u.cacheHitTokens
        ?? u.cachedContentTokenCount
        ?? u.prompt_cache_hit_tokens
        ?? u.total_cached_tokens
        ?? u.input_tokens_details?.cached_tokens
        ?? u.prompt_tokens_details?.cached_tokens
        ?? u.promptTokensDetails?.cachedTokens,
    ) + anthropicCacheRead);
    return { inputTokens, outputTokens, cachedTokens };
}

/**
 * Adds up the usage events of one stream. Each provider reports one event per API call, with
 * that call's final totals (Gemini, Z.AI and DeepSeek at the end, OpenAI on `response.completed`,
 * Anthropic on `message_delta`), so a stream that makes several calls reports several events.
 */
export function addUsage(a: NormalizedUsage | null, b: NormalizedUsage): NormalizedUsage {
    if (!a) return b;
    return {
        inputTokens: a.inputTokens + b.inputTokens,
        outputTokens: a.outputTokens + b.outputTokens,
        cachedTokens: a.cachedTokens + b.cachedTokens,
    };
}

function ratesFromJson(raw: string | undefined): Record<string, Rates> {
    if (!raw?.trim()) return {};
    try {
        const parsed = JSON.parse(raw) as Record<string, Partial<Rates>>;
        const rates: Record<string, Rates> = {};
        for (const [model, value] of Object.entries(parsed)) {
            if (value && Number.isFinite(value.input) && Number.isFinite(value.output)) rates[model] = value as Rates;
        }
        return rates;
    } catch {
        return {};
    }
}

/** `BILLING_MODEL_PRICES`: {"model-or-prefix": {"input": 0.3, "output": 2.5, "cacheHit": 0.03}} in USD per million tokens. */
function configuredRates(model: string): Rates | null {
    const rates = ratesFromJson(process.env.BILLING_MODEL_PRICES);
    const key = Object.keys(rates).sort((a, b) => b.length - a.length).find(prefix => model === prefix || model.startsWith(prefix));
    return key ? rates[key] : null;
}

function fallbackRates(): Rates {
    const input = Number(process.env.BILLING_FALLBACK_INPUT_USD_PER_MTOK);
    const output = Number(process.env.BILLING_FALLBACK_OUTPUT_USD_PER_MTOK);
    return {
        input: Number.isFinite(input) && input > 0 ? input : DEFAULT_FALLBACK_RATES.input,
        output: Number.isFinite(output) && output > 0 ? output : DEFAULT_FALLBACK_RATES.output,
    };
}

function costWithRates(rates: Rates, usage: NormalizedUsage): number {
    const cached = rates.cacheHit !== undefined ? usage.cachedTokens : 0;
    const usd = ((usage.inputTokens - cached) * rates.input + cached * (rates.cacheHit ?? rates.input) + usage.outputTokens * rates.output) / 1_000_000;
    return usd * MICROS_PER_USD;
}

/** Micro-USD the call cost, rounded up so that no call is free. */
export function usageCostMicros(model: string, usage: NormalizedUsage): number {
    if (usage.inputTokens === 0 && usage.outputTokens === 0) return 0;
    const configured = configuredRates(model);
    let micros: number;
    if (configured) {
        micros = costWithRates(configured, usage);
    } else {
        const known = calculateGeminiCost(model, {
            promptTokenCount: usage.inputTokens,
            candidatesTokenCount: usage.outputTokens,
            totalTokenCount: usage.inputTokens + usage.outputTokens,
            cacheHitTokens: usage.cachedTokens,
        });
        micros = known ? known.totalCost * MICROS_PER_USD : costWithRates(fallbackRates(), usage);
    }
    return Math.max(1, Math.ceil(micros));
}

/** Rough token count of a request whose usage the provider did not report (4 characters per token). */
export function estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
}

/**
 * Flat fees of server-side web searches, on top of the tokens: Gemini grounding with Google
 * Search and Z.AI web search charge per query; Serper and Brave per request.
 */
const SEARCH_FEE_DEFAULTS_USD: Record<SearchFeeKind, number> = {
    'gemini-grounding': 0.035,
    'zai-search': 0.01,
    'serper': 0.002,
    'brave': 0.005,
};

export type SearchFeeKind = 'gemini-grounding' | 'zai-search' | 'serper' | 'brave';

const SEARCH_FEE_ENV: Record<SearchFeeKind, string> = {
    'gemini-grounding': 'BILLING_GEMINI_GROUNDING_USD',
    'zai-search': 'BILLING_ZAI_SEARCH_USD',
    'serper': 'BILLING_SERPER_SEARCH_USD',
    'brave': 'BILLING_BRAVE_SEARCH_USD',
};

export function searchFeeMicros(kind: SearchFeeKind): number {
    const configured = Number(process.env[SEARCH_FEE_ENV[kind]]);
    const usd = Number.isFinite(configured) && configured >= 0 && process.env[SEARCH_FEE_ENV[kind]]?.trim() ? configured : SEARCH_FEE_DEFAULTS_USD[kind];
    return Math.ceil(usd * MICROS_PER_USD);
}
