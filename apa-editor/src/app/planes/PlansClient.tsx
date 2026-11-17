"use client";

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { editorPath } from '@/lib/edition';
import { ArrowLeft, Check, Loader2, LogIn, RefreshCw } from 'lucide-react';
import { SubscribeDialog } from './SubscribeDialog';
import {
  errorMessage, formatCop, formatCredits, formatDate, grantLabel, PAYMENT_STATUS_LABELS, postJson, responseError, SUBSCRIPTION_STATUS_LABELS,
  type BillingStatusView, type PaymentView, type PlanView,
} from './billingClient';

interface Viewer {
  email: string;
  isGuest: boolean;
}

const primaryButton = 'flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-all';
const secondaryButton = 'flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-4 py-2 text-sm font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50 transition-all';

/** Commercial edition: AI credit left, the plans to buy or subscribe to, and recent payments. */
export function PlansClient() {
  const [status, setStatus] = useState<BillingStatusView | null>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [buying, setBuying] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState<PlanView | null>(null);
  const [canceling, setCanceling] = useState(false);

  const load = useCallback(async () => {
    try {
      const [billing, me] = await Promise.all([
        fetch('/api/billing', { cache: 'no-store' }),
        fetch('/api/auth/me', { cache: 'no-store' }),
      ]);
      if (!billing.ok) throw new Error(await responseError(billing, 'No se pudo cargar tu saldo.'));
      const next = await billing.json() as BillingStatusView;
      const account = me.ok ? (await me.json())?.user as Viewer | null : null;
      setStatus(next);
      setViewer(account ?? null);
      setLoadError(null);
    } catch (reason) {
      setLoadError(errorMessage(reason, 'No se pudo cargar tu saldo.'));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const isGuest = !viewer || viewer.isGuest;

  const buy = async (plan: PlanView) => {
    setBuying(plan.id);
    setError(null);
    setNotice(null);
    try {
      const { url } = await postJson<{ url: string }>('/api/billing/checkout', { planId: plan.id }, 'No se pudo iniciar el pago.');
      window.location.href = url;
    } catch (reason) {
      setError(errorMessage(reason));
      setBuying(null);
    }
  };

  const cancel = async () => {
    if (!window.confirm('¿Cancelar la renovación automática? Conservas los créditos del periodo que ya pagaste hasta que termine.')) return;
    setCanceling(true);
    setError(null);
    try {
      const response = await fetch('/api/billing/subscription', { method: 'DELETE' });
      if (!response.ok) throw new Error(await responseError(response, 'No se pudo cancelar la suscripción.'));
      setNotice('Cancelaste la renovación automática. Tus créditos siguen disponibles hasta que termine el periodo pagado.');
      await load();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setCanceling(false);
    }
  };

  const subscribed = (payment: PaymentView) => {
    setSubscribing(null);
    setError(null);
    if (payment.status === 'APPROVED') {
      setNotice(`Tu suscripción a ${payment.planName} está activa: se sumaron ${formatCredits(payment.credits)} créditos.`);
    } else if (payment.status === 'PENDING') {
      setNotice('Tu banco todavía está procesando el primer cobro. Los créditos aparecen apenas se apruebe.');
    } else {
      setError(`El primer cobro quedó como "${PAYMENT_STATUS_LABELS[payment.status] ?? payment.status}", así que la suscripción no se activó. Prueba con otro medio de pago.`);
    }
    void load();
  };

  const credits = status?.credits;
  const remainingShare = credits && credits.total > 0 ? Math.min(100, Math.round((credits.remaining / credits.total) * 100)) : 0;
  const subscription = status?.subscription ?? null;

  return (
    <main className="min-h-screen bg-neutral-50 px-4 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-4xl">
        <Link href={editorPath()} className="inline-flex items-center gap-2 text-sm text-neutral-500 hover:text-neutral-800">
          <ArrowLeft className="h-4 w-4" /> Volver al editor
        </Link>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold text-neutral-900">Planes y créditos de IA</h1>
          {status?.configured && status.sandbox && (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">Pagos de prueba (sandbox)</span>
          )}
        </div>
        <p className="mt-2 max-w-2xl text-sm text-neutral-500">
          Cada consulta al asistente descuenta créditos según lo que cuesta de verdad: depende del modelo y del largo del texto.
          Si configuras tu propia clave de API en Configuración, esas consultas no gastan créditos.
        </p>

        {loadError && (
          <div role="alert" className="mt-6 flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            <span>{loadError}</span>
            <button onClick={() => void load()} className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-red-100">
              <RefreshCw className="h-4 w-4" /> Reintentar
            </button>
          </div>
        )}
        {error && <p role="alert" className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="mt-6 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">{notice}</p>}

        {!status && !loadError && (
          <p className="mt-10 flex items-center gap-2 text-sm text-neutral-500"><Loader2 className="h-4 w-4 animate-spin" /> Cargando…</p>
        )}

        {status && credits && (
          <>
            <section className="mt-6 rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm" aria-labelledby="credits-title">
              <h2 id="credits-title" className="text-sm font-medium text-neutral-500">Créditos disponibles</h2>
              <p className="mt-1 text-3xl font-semibold text-neutral-900">
                {formatCredits(credits.remaining)}
                <span className="ml-2 text-base font-normal text-neutral-500">de {formatCredits(credits.total)}</span>
              </p>
              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-neutral-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={remainingShare} aria-label="Créditos que te quedan">
                <div className="h-full rounded-full bg-blue-600 transition-all" style={{ width: `${remainingShare}%` }} />
              </div>
              {credits.grants.length > 0 && (
                <ul className="mt-4 divide-y divide-neutral-100 text-sm">
                  {credits.grants.map((grant, index) => (
                    <li key={`${grant.source}-${grant.endsAt}-${index}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                      <span className="text-neutral-800">{grantLabel(grant)}</span>
                      <span className="text-neutral-500">
                        {formatCredits(Math.max(0, grant.credits - grant.used))} de {formatCredits(grant.credits)} · hasta el {formatDate(grant.endsAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {subscription && (
              <section className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm" aria-labelledby="subscription-title">
                <div className="min-w-0">
                  <h2 id="subscription-title" className="text-sm font-medium text-neutral-500">Suscripción</h2>
                  <p className="mt-1 text-base font-medium text-neutral-900">
                    {subscription.planName}
                    <span className={`ml-2 rounded-full px-2 py-0.5 text-xs font-medium ${subscription.status === 'active' ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>
                      {SUBSCRIPTION_STATUS_LABELS[subscription.status] ?? subscription.status}
                    </span>
                  </p>
                  <p className="mt-1 text-sm text-neutral-500">
                    {subscription.paymentMethod ?? 'Medio de pago guardado'}
                    {subscription.currentPeriodEnd && ` · se renueva el ${formatDate(subscription.currentPeriodEnd)}`}
                  </p>
                  {subscription.status === 'past_due' && subscription.nextAttemptAt && (
                    <p className="mt-1 text-sm text-amber-700">No pudimos cobrar la renovación. Lo intentaremos de nuevo el {formatDate(subscription.nextAttemptAt)}.</p>
                  )}
                </div>
                <button onClick={() => void cancel()} disabled={canceling} className="flex items-center gap-2 rounded-lg border border-neutral-300 px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-50 disabled:opacity-50">
                  {canceling && <Loader2 className="h-4 w-4 animate-spin" />} Cancelar renovación
                </button>
              </section>
            )}

            {!status.configured && (
              <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                Los pagos aún no están configurados en este servidor (faltan las llaves de Wompi). Puedes ver los planes, pero todavía no comprarlos.
              </p>
            )}
            {isGuest && (
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50/60 px-4 py-3">
                <p className="text-sm text-neutral-700">Estás usando el editor como invitado. Inicia sesión para comprar un plan: los créditos quedan en tu cuenta.</p>
                <a href="/login?next=%2Fplanes" className="flex shrink-0 items-center gap-2 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">
                  <LogIn className="h-4 w-4" /> Iniciar sesión
                </a>
              </div>
            )}

            <section className="mt-6 grid gap-4 sm:grid-cols-2" aria-label="Planes">
              {status.plans.map(plan => (
                <article key={plan.id} className="flex flex-col rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm">
                  <h3 className="text-lg font-semibold text-neutral-900">{plan.name}</h3>
                  <p className="mt-2 text-3xl font-semibold text-neutral-900">
                    {formatCop(plan.priceCop)}
                    <span className="ml-1 text-sm font-normal text-neutral-500">/ {plan.days} días</span>
                  </p>
                  {plan.description && <p className="mt-2 text-sm text-neutral-500">{plan.description}</p>}
                  <ul className="mt-4 space-y-2 text-sm text-neutral-700">
                    <li className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" /> {formatCredits(plan.credits)} créditos de IA</li>
                    <li className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" /> Se suman a los que ya tienes y duran {plan.days} días</li>
                    {plan.renewable && (
                      <li className="flex items-start gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" /> Opcional: cobro automático cada {plan.days} días, cancelable</li>
                    )}
                  </ul>
                  <div className="mt-auto flex flex-col gap-2 pt-6">
                    <button onClick={() => void buy(plan)} disabled={isGuest || !status.configured || buying !== null} className={primaryButton}>
                      {buying === plan.id && <Loader2 className="h-4 w-4 animate-spin" />} Pagar una vez
                    </button>
                    {plan.renewable && (
                      <button
                        onClick={() => { setError(null); setNotice(null); setSubscribing(plan); }}
                        disabled={isGuest || !status.configured || !!subscription || buying !== null}
                        title={subscription ? 'Ya tienes una suscripción activa.' : undefined}
                        className={secondaryButton}
                      >
                        Suscribirme (tarjeta o Nequi)
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </section>
            <p className="mt-3 text-xs text-neutral-500">
              El pago único abre Wompi: tarjeta, PSE, Nequi, Bancolombia y otros medios. Los precios están en pesos colombianos.
            </p>

            {status.payments.length > 0 && (
              <section className="mt-8" aria-labelledby="payments-title">
                <h2 id="payments-title" className="text-sm font-medium text-neutral-500">Pagos recientes</h2>
                <ul className="mt-2 divide-y divide-neutral-100 rounded-2xl border border-neutral-200 bg-white text-sm shadow-sm">
                  {status.payments.map(payment => (
                    <li key={payment.reference} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-3">
                      <span className="text-neutral-800">
                        {payment.planName}
                        <span className="ml-2 text-neutral-500">{payment.kind === 'subscription' ? 'suscripción' : 'pago único'} · {formatDate(payment.createdAt)}</span>
                      </span>
                      <span className="text-neutral-600">
                        {formatCop(payment.amountCop)} · <span className={payment.status === 'APPROVED' ? 'text-green-700' : payment.status === 'PENDING' ? 'text-amber-700' : 'text-red-700'}>
                          {PAYMENT_STATUS_LABELS[payment.status] ?? payment.status}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>

      {subscribing && status && (
        <SubscribeDialog plan={subscribing} status={status} onClose={() => setSubscribing(null)} onDone={subscribed} />
      )}
    </main>
  );
}
