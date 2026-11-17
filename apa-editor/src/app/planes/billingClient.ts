/** Shapes of the billing API answers (src/lib/billing/payments.ts) and their Spanish labels. */

export interface PlanView {
    id: string;
    name: string;
    priceCop: number;
    days: number;
    credits: number;
    renewable: boolean;
    description?: string;
}

export interface PaymentView {
    reference: string;
    planId: string;
    planName: string;
    kind: string;
    status: string;
    amountCop: number;
    credits: number;
    days: number;
    createdAt: number;
}

export interface GrantView {
    source: string;
    planId: string | null;
    planName: string | null;
    endsAt: number;
    credits: number;
    used: number;
}

export interface SubscriptionView {
    planId: string;
    planName: string;
    status: string;
    paymentMethod: string | null;
    currentPeriodEnd: number | null;
    nextAttemptAt: number | null;
}

export interface BillingStatusView {
    configured: boolean;
    sandbox: boolean;
    publicKey: string | null;
    apiUrl: string | null;
    plans: PlanView[];
    credits: { remaining: number; total: number; used: number; grants: GrantView[] };
    subscription: SubscriptionView | null;
    payments: PaymentView[];
}

export interface AcceptanceView {
    acceptanceToken: string;
    acceptancePermalink: string;
    personalAuthToken: string;
    personalAuthPermalink: string;
}

export const FINAL_PAYMENT_STATUSES = ['APPROVED', 'DECLINED', 'VOIDED', 'ERROR'];

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
    APPROVED: 'Aprobado',
    PENDING: 'En proceso',
    DECLINED: 'Rechazado',
    VOIDED: 'Anulado',
    ERROR: 'Falló',
};

export const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
    pending: 'Activándose',
    active: 'Activa',
    past_due: 'Cobro pendiente',
};

export function formatCop(value: number): string {
    return new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(value);
}

export function formatCredits(value: number): string {
    return new Intl.NumberFormat('es-CO').format(value);
}

export function formatDate(ms: number): string {
    return new Date(ms).toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' });
}

export function grantLabel(grant: GrantView): string {
    switch (grant.source) {
        case 'free': return 'Cupo gratis del mes';
        case 'guest': return 'Cupo de invitado de hoy';
        case 'subscription': return `${grant.planName ?? 'Plan'} (suscripción)`;
        case 'purchase': return grant.planName ?? 'Plan';
        default: return 'Créditos de cortesía';
    }
}

export function errorMessage(error: unknown, fallback = 'Algo salió mal. Inténtalo de nuevo.'): string {
    return error instanceof Error && error.message ? error.message : fallback;
}

/** The API's `{ error }` message, or the fallback. */
export async function responseError(response: Response, fallback: string): Promise<string> {
    const body = await response.json().catch(() => null) as { error?: unknown } | null;
    return typeof body?.error === 'string' && body.error ? body.error : fallback;
}

export async function postJson<T>(url: string, body: unknown, fallback: string): Promise<T> {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(await responseError(response, fallback));
    return response.json() as Promise<T>;
}

export function wait(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
