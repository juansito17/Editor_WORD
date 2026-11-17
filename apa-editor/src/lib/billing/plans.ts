/**
 * Paid plans of the commercial edition. A plan is a period of access with an AI credit: bought
 * once (one-time payment with PSE, Nequi, card or Bancolombia) or, when `renewable`, as a
 * monthly subscription charged to a saved card or Nequi account.
 *
 * `BILLING_PLANS` (JSON array with the fields of `Plan`) replaces the defaults below.
 */

export interface Plan {
    id: string;
    name: string;
    /** Price in Colombian pesos, VAT included. */
    priceCop: number;
    /** Days of access one payment buys. */
    days: number;
    /** AI credit of the period (1 crédito = 0,001 USD of what the AI providers charge). */
    credits: number;
    /** Also sold as a subscription renewed every `days`. */
    renewable: boolean;
    description?: string;
}

export const DEFAULT_PLANS: readonly Plan[] = [
    { id: 'mensual', name: 'Plan mensual', priceCop: 19_900, days: 30, credits: 3_000, renewable: true, description: '30 días de acceso con IA.' },
    { id: 'semestral', name: 'Plan semestral', priceCop: 99_900, days: 180, credits: 18_000, renewable: false, description: 'Un semestre completo, pagado una vez.' },
];

function validPlan(value: unknown): value is Plan {
    const plan = value as Partial<Plan> | null;
    return !!plan
        && typeof plan.id === 'string' && /^[a-z0-9-]{1,40}$/.test(plan.id)
        && typeof plan.name === 'string' && plan.name.trim().length > 0
        && Number.isInteger(plan.priceCop) && plan.priceCop! >= 1_500
        && Number.isInteger(plan.days) && plan.days! > 0 && plan.days! <= 400
        && Number.isInteger(plan.credits) && plan.credits! > 0
        && typeof plan.renewable === 'boolean';
}

export function listPlans(): Plan[] {
    const raw = process.env.BILLING_PLANS?.trim();
    if (raw) {
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(validPlan)) return parsed.map(plan => ({ ...plan }));
        } catch { /* fall back to the defaults */ }
        console.warn('[billing] BILLING_PLANS no es válido; se usan los planes por defecto.');
    }
    return DEFAULT_PLANS.map(plan => ({ ...plan }));
}

export function findPlan(id: unknown): Plan | null {
    return typeof id === 'string' ? listPlans().find(plan => plan.id === id) ?? null : null;
}

export const DAY_MS = 24 * 60 * 60 * 1000;
