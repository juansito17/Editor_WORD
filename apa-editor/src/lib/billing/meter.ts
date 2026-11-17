import { currentBillingMeter } from '@/lib/auth/owner';
import { isCommercialEdition } from '@/lib/edition';
import { warn } from '@/lib/logger';
import { creditSummary, debitCredit } from './credits';
import { addUsage, estimateTokens, normalizeUsage, searchFeeMicros, usageCostMicros, type NormalizedUsage, type SearchFeeKind } from './pricing';

/**
 * The server's API keys in the commercial edition. The operator pays for every call made with
 * them, so each read goes through here:
 *
 * - `serverApiKey` hands a key out only inside a request that carries a billing meter (the
 *   `aiRequest` routes, see apiRoute) and only while the owner has credit left; with no credit
 *   it throws `CreditsExhaustedError`. Outside such a request it returns undefined: features
 *   that reach a server key from another route fail closed instead of running for free.
 * - What the call cost is then charged to the meter (`chargeModelUsage`, `chargeSearch`), which
 *   debits the owner's grants (credits.ts).
 *
 * The personal edition reads the environment directly, as before.
 * `__tests__/billingServerKeys.test.ts` fails when a file reads one of these variables directly.
 */

export const SERVER_KEY_NAMES = [
    'GEMINI_API_KEY', 'GEMINI_API_KEYS', 'GOOGLE_API_KEY', 'GEMINI_SEARCH_API_KEY', 'GEMINI_MEDIA_API_KEY',
    'OPENAI_API_KEY', 'OPENAI_MEDIA_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY',
    'ZAI_API_KEY', 'ZAI_SEARCH_API_KEY', 'ZAI_MEDIA_API_KEY', 'SERPER_API_KEY', 'BRAVE_SEARCH_API_KEY',
] as const;
export type ServerKeyName = typeof SERVER_KEY_NAMES[number];

export class CreditsExhaustedError extends Error {
    readonly guest: boolean;
    constructor(guest: boolean) {
        super(guest
            ? 'Usaste el crédito de IA gratuito de hoy. Inicia sesión para seguir: las cuentas reciben crédito gratis cada mes y pueden comprar más.'
            : 'Se acabó tu crédito de IA. Compra un plan en /planes o agrega tu propia clave de API en Configuración.');
        this.name = 'CreditsExhaustedError';
        this.guest = guest;
    }
}

/**
 * The event a streaming route sends when the credit ran out after its response started (the
 * client then offers the plans, or signing in to a guest, like the 402 of `apiRoute`).
 */
export function creditsExhaustedPayload(error: unknown): { error: string; creditsExhausted: true; requiresAccount?: true } | null {
    if (!(error instanceof CreditsExhaustedError)) return null;
    return { error: error.message, creditsExhausted: true, ...(error.guest ? { requiresAccount: true as const } : {}) };
}

/** One request's spending: what is left and the debits on their way to the database. */
export class BillingMeter {
    private pending: Promise<void> = Promise.resolve();
    spentMicros = 0;

    constructor(readonly ownerId: string, readonly guest: boolean, public remainingMicros: number) {}

    assertCredit(): void {
        if (this.remainingMicros <= 0) throw new CreditsExhaustedError(this.guest);
    }

    charge(micros: number): void {
        if (!(micros > 0)) return;
        const amount = Math.ceil(micros);
        this.remainingMicros -= amount;
        this.spentMicros += amount;
        const ownerId = this.ownerId;
        this.pending = this.pending
            .then(() => debitCredit(ownerId, amount))
            .catch(error => warn(`[billing] no se pudo descontar ${amount} µUSD a ${ownerId}: ${String(error)}`));
    }

    /** Resolves once every charge so far reached the database. */
    settled(): Promise<void> {
        return this.pending;
    }
}

export async function openBillingMeter(owner: { id: string; isGuest: boolean }, now = Date.now()): Promise<BillingMeter> {
    const summary = await creditSummary(owner, now);
    return new BillingMeter(owner.id, owner.isGuest, summary.remainingMicros);
}

function envValue(name: string): string | undefined {
    return process.env[name]?.trim() || undefined;
}

/**
 * A server API key, or undefined when there is none or it may not be used here.
 * `free: true` is for calls the providers do not bill (listing models): any signed-in request.
 */
export function serverApiKey(name: ServerKeyName, options: { free?: boolean } = {}): string | undefined {
    const value = envValue(name);
    if (!value || !isCommercialEdition()) return value;
    if (options.free) return value;
    const meter = currentBillingMeter();
    if (!meter) return undefined;
    meter.assertCredit();
    return value;
}

/** For code that scans the environment for keys (Gemini's numbered keys): the environment, or nothing. */
export function serverKeyEnvironment(): NodeJS.ProcessEnv {
    if (!isCommercialEdition()) return process.env;
    const meter = currentBillingMeter();
    if (!meter) return {} as NodeJS.ProcessEnv;
    meter.assertCredit();
    return process.env;
}

/** Whether a server key exists, without handing it out (to pick a backend, or show it as available). */
export function hasServerApiKey(name: ServerKeyName): boolean {
    return !!envValue(name);
}

const KEY_SPLIT_RE = /[\s,;]+/;

/**
 * Whether `key` is one of the server's keys. Keys travel as plain strings through several layers
 * (a route may resolve the server's key and pass it on as if the user had sent it), so the place
 * that makes the call decides whether to charge by comparing the key it actually uses.
 */
export function isServerKey(key: string | null | undefined): boolean {
    const candidate = key?.trim();
    if (!candidate) return false;
    for (const [name, value] of Object.entries(process.env)) {
        if (!value || !((SERVER_KEY_NAMES as readonly string[]).includes(name) || name.startsWith('GEMINI_API_KEY_'))) continue;
        if (value.trim() === candidate || value.split(KEY_SPLIT_RE).some(part => part === candidate)) return true;
    }
    return false;
}

/** Where each provider of the commercial edition takes the user's key from (see each provider's extractConfig). */
export const PROVIDER_KEY_FIELDS: Readonly<Record<string, string>> = {
    'gemini-api': 'apiKey',
    zai: 'apiKey',
    deepseek: 'apiKey',
    'openai-api': 'openaiApiKey',
    'anthropic-api': 'anthropicApiKey',
};

/** Whether a provider built from `config` calls the API with a server key (no user key, or a server key passed on). */
export function providerUsesServerKey(type: string, config: Record<string, unknown>): boolean {
    const field = PROVIDER_KEY_FIELDS[type];
    if (!field) return false;
    const own = typeof config[field] === 'string' ? (config[field] as string).trim() : '';
    return !own || isServerKey(own);
}

/** Charges a model call made with a server key. */
export function chargeModelUsage(model: string, usage: NormalizedUsage): void {
    const meter = currentBillingMeter();
    if (!meter || !isCommercialEdition()) return;
    meter.charge(usageCostMicros(model, usage));
}

/** Charges a model call from the provider's raw usage object. */
export function chargeRawUsage(model: string, rawUsage: unknown): void {
    chargeModelUsage(model, normalizeUsage(rawUsage));
}

export function chargeSearch(kind: SearchFeeKind): void {
    const meter = currentBillingMeter();
    if (!meter || !isCommercialEdition()) return;
    meter.charge(searchFeeMicros(kind));
}

/**
 * Collects the usage events of one streamed call and charges it once, when the stream ends.
 * A call that ends without reporting usage (an error midway, a provider that does not report
 * it) is charged its estimated input, so a failing request is not free either.
 */
export class StreamCharge {
    private usage: NormalizedUsage | null = null;
    private done = false;

    constructor(private model: string, private readonly estimatedInputText: () => string) {}

    /** A `\x00USAGE\x00` payload: `{ model, usage }` or the provider's usage object itself. */
    add(rawUsage: unknown): void {
        const payload = rawUsage as { usage?: unknown; model?: unknown } | null;
        const wrapped = !!payload && typeof payload === 'object' && 'usage' in payload;
        if (wrapped && typeof payload!.model === 'string' && payload!.model) this.model = payload!.model;
        this.usage = addUsage(this.usage, normalizeUsage(wrapped ? payload!.usage : rawUsage));
    }

    finish(): void {
        if (this.done) return;
        this.done = true;
        let usage = this.usage;
        if (!usage || usage.inputTokens === 0) {
            const estimated = estimateTokens(this.estimatedInputText());
            usage = { inputTokens: estimated, outputTokens: usage?.outputTokens ?? 0, cachedTokens: 0 };
        }
        chargeModelUsage(this.model, usage);
    }
}
