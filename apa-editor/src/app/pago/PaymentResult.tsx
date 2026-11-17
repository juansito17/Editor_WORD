"use client";

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { editorPath } from '@/lib/edition';
import { CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react';
import {
  FINAL_PAYMENT_STATUSES, formatCop, formatCredits, responseError, wait, type PaymentView,
} from '../planes/billingClient';

const POLL_MS = 3000;
/** Wompi may take a moment to register the transaction: a 404 is retried this many times. */
const NOT_FOUND_RETRIES = 5;
const MAX_POLLS = 40;
const FAILED_TITLES: Record<string, string> = { DECLINED: 'Pago rechazado', VOIDED: 'Pago anulado' };

type View =
  | { state: 'loading' }
  | { state: 'done'; payment: PaymentView }
  | { state: 'waiting'; payment: PaymentView | null }
  | { state: 'error'; message: string };

/** Asks the server for the payment until Wompi settles it (the server checks it with Wompi each time). */
export function PaymentResult({ transactionId }: { transactionId: string | null }) {
  const [view, setView] = useState<View>(transactionId ? { state: 'loading' } : { state: 'error', message: 'No llegó el identificador del pago.' });

  useEffect(() => {
    if (!transactionId) return;
    let active = true;
    (async () => {
      let notFound = 0;
      let last: PaymentView | null = null;
      for (let poll = 0; poll < MAX_POLLS && active; poll++) {
        if (poll > 0) await wait(POLL_MS);
        if (!active) return;
        const response = await fetch(`/api/billing/payments?id=${encodeURIComponent(transactionId)}`, { cache: 'no-store' }).catch(() => null);
        if (!active) return;
        if (!response) continue;
        if (response.status === 404 && ++notFound <= NOT_FOUND_RETRIES) continue;
        if (!response.ok) {
          setView({ state: 'error', message: await responseError(response, 'No pudimos consultar el pago.') });
          return;
        }
        const { payment } = await response.json() as { payment: PaymentView };
        last = payment;
        if (FINAL_PAYMENT_STATUSES.includes(payment.status)) {
          setView({ state: 'done', payment });
          return;
        }
        setView({ state: 'waiting', payment });
      }
      if (active) setView({ state: 'waiting', payment: last });
    })();
    return () => { active = false; };
  }, [transactionId]);

  return (
    <main className="min-h-screen bg-neutral-50 flex items-center justify-center px-4">
      <div className="w-full max-w-md rounded-2xl border border-neutral-200 bg-white p-8 shadow-sm">
        <Body view={view} />
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <Link href="/planes" className="rounded-lg px-3 py-2 text-sm text-neutral-600 hover:bg-neutral-100">Ver planes y créditos</Link>
          <Link href={editorPath()} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">Volver al editor</Link>
        </div>
      </div>
    </main>
  );
}

function Body({ view }: { view: View }) {
  if (view.state === 'loading') {
    return (
      <p className="flex items-center gap-3 text-sm text-neutral-600" role="status">
        <Loader2 className="h-5 w-5 animate-spin text-blue-600" /> Confirmando tu pago con Wompi…
      </p>
    );
  }
  if (view.state === 'error') {
    return (
      <div role="alert">
        <h1 className="flex items-center gap-2 text-lg font-semibold text-neutral-900"><XCircle className="h-6 w-6 text-red-600" /> No pudimos confirmar el pago</h1>
        <p className="mt-2 text-sm text-neutral-600">{view.message} Si Wompi te cobró, los créditos se suman solos en unos minutos; revisa tu saldo en Planes.</p>
      </div>
    );
  }
  if (view.state === 'waiting') {
    return (
      <div role="status">
        <h1 className="flex items-center gap-2 text-lg font-semibold text-neutral-900"><Clock className="h-6 w-6 text-amber-600" /> Tu pago está en proceso</h1>
        <p className="mt-2 text-sm text-neutral-600">
          {view.payment ? `${view.payment.planName} por ${formatCop(view.payment.amountCop)}. ` : ''}
          Algunos medios (como PSE o pagos en efectivo) tardan más en confirmarse. Los créditos se suman solos apenas Wompi lo apruebe; puedes cerrar esta página.
        </p>
      </div>
    );
  }
  const { payment } = view;
  if (payment.status === 'APPROVED') {
    return (
      <div role="status">
        <h1 className="flex items-center gap-2 text-lg font-semibold text-neutral-900"><CheckCircle2 className="h-6 w-6 text-green-600" /> ¡Pago aprobado!</h1>
        <p className="mt-2 text-sm text-neutral-600">
          Se sumaron {formatCredits(payment.credits)} créditos de IA a tu cuenta ({payment.planName}, {formatCop(payment.amountCop)}).
          Puedes usarlos durante {payment.days} días; la fecha exacta aparece en Planes.
        </p>
      </div>
    );
  }
  return (
    <div role="alert">
      <h1 className="flex items-center gap-2 text-lg font-semibold text-neutral-900"><XCircle className="h-6 w-6 text-red-600" /> {FAILED_TITLES[payment.status] ?? 'El pago no se completó'}</h1>
      <p className="mt-2 text-sm text-neutral-600">No se hizo ningún cobro y no se sumaron créditos. Puedes intentarlo de nuevo con otro medio de pago.</p>
    </div>
  );
}
