"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CreditCard, Loader2, RefreshCw, Smartphone, X } from 'lucide-react';
import { tokenizeCard, type CardInput } from './cardToken';
import {
  errorMessage, formatCop, postJson, responseError, wait,
  type AcceptanceView, type BillingStatusView, type PaymentView, type PlanView,
} from './billingClient';

type Method = 'CARD' | 'NEQUI';
type Phase = 'form' | 'tokenizing' | 'nequi' | 'charging';

const NEQUI_POLL_MS = 3000;
const NEQUI_TIMEOUT_MS = 3 * 60 * 1000;

const inputClass = 'mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm text-neutral-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100';

/**
 * Subscribing to a renewable plan: the card (tokenized by the browser straight with Wompi) or a
 * Nequi account the customer approves in the Nequi app, plus Wompi's two acceptances. The server
 * saves it as a payment source and charges the first period right away.
 */
export function SubscribeDialog({ plan, status, onClose, onDone }: {
  plan: PlanView;
  status: BillingStatusView;
  onClose: () => void;
  onDone: (payment: PaymentView) => void;
}) {
  const [method, setMethod] = useState<Method>('CARD');
  const [acceptance, setAcceptance] = useState<AcceptanceView | null>(null);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [acceptData, setAcceptData] = useState(false);
  const [card, setCard] = useState<CardInput>({ number: '', holder: '', expMonth: '', expYear: '', cvc: '' });
  const [phone, setPhone] = useState('');
  const [phase, setPhase] = useState<Phase>('form');
  const [error, setError] = useState<string | null>(null);
  /** Apart from `error`: without the terms nothing can be submitted, whatever the method. */
  const [acceptanceError, setAcceptanceError] = useState<string | null>(null);
  const closed = useRef(false);

  const loadAcceptance = useCallback(async () => {
    try {
      const response = await fetch('/api/billing/acceptance', { cache: 'no-store' });
      if (!response.ok) throw new Error(await responseError(response, 'No se pudieron cargar los términos de Wompi.'));
      const value = await response.json() as AcceptanceView;
      if (!closed.current) setAcceptance(value);
    } catch (reason) {
      if (!closed.current) setAcceptanceError(errorMessage(reason, 'No se pudieron cargar los términos de Wompi.'));
    }
  }, []);

  useEffect(() => {
    closed.current = false;
    void loadAcceptance();
    return () => { closed.current = true; };
  }, [loadAcceptance]);

  const retryAcceptance = () => {
    setAcceptanceError(null);
    void loadAcceptance();
  };

  const busy = phase !== 'form';
  /** Once the card is on its way to Wompi or the charge started, the outcome must be shown. */
  const locked = phase === 'tokenizing' || phase === 'charging';
  const close = () => {
    if (locked) return;
    closed.current = true;
    onClose();
  };

  /** Waits until the customer approves the authorization in the Nequi app; returns the token id. */
  const waitForNequi = async (id: string): Promise<string> => {
    const deadline = Date.now() + NEQUI_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await wait(NEQUI_POLL_MS);
      if (closed.current) throw new Error('Cancelado.');
      const response = await fetch(`/api/billing/nequi?id=${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(await responseError(response, 'No se pudo consultar Nequi.'));
      const token = await response.json() as { id: string; status: string };
      if (token.status === 'APPROVED') return token.id;
      if (token.status === 'DECLINED') throw new Error('La autorización fue rechazada en Nequi.');
    }
    throw new Error('No recibimos la aprobación de Nequi a tiempo. Inténtalo de nuevo.');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!acceptance) return;
    if (!acceptTerms || !acceptData) {
      setError('Acepta los términos de Wompi y la autorización de datos para continuar.');
      return;
    }
    if (!status.apiUrl || !status.publicKey) {
      setError('Los pagos aún no están configurados en este servidor.');
      return;
    }
    setError(null);
    try {
      let token: string;
      if (method === 'CARD') {
        setPhase('tokenizing');
        token = await tokenizeCard(status.apiUrl, status.publicKey, card);
      } else {
        const digits = phone.replace(/\D/g, '');
        if (!/^3\d{9}$/.test(digits)) throw new Error('Escribe el celular de Nequi: 10 dígitos que empiezan por 3.');
        setPhase('nequi');
        const created = await postJson<{ id: string; status: string }>('/api/billing/nequi', { phone: digits }, 'No se pudo contactar a Nequi.');
        token = created.status === 'APPROVED' ? created.id : await waitForNequi(created.id);
      }
      if (closed.current) return;
      setPhase('charging');
      const result = await postJson<{ payment: PaymentView }>('/api/billing/subscription', {
        planId: plan.id, type: method, token,
        acceptanceToken: acceptance.acceptanceToken, personalAuthToken: acceptance.personalAuthToken,
      }, 'No se pudo activar la suscripción.');
      onDone(result.payment);
    } catch (reason) {
      if (closed.current) return;
      setError(errorMessage(reason));
      setPhase('form');
    }
  };

  const phaseText: Record<Exclude<Phase, 'form'>, string> = {
    tokenizing: 'Validando la tarjeta con Wompi…',
    nequi: 'Abre tu app Nequi y aprueba la autorización de cobros. Esperando la aprobación…',
    charging: 'Cobrando el primer periodo…',
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center overflow-y-auto bg-black/30 px-4 py-8" role="dialog" aria-modal="true" aria-labelledby="subscribe-title">
      <form onSubmit={submit} className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="subscribe-title" className="text-base font-semibold text-neutral-900">Suscribirme a {plan.name}</h2>
            <p className="mt-1 text-sm text-neutral-500">
              {formatCop(plan.priceCop)} cada {plan.days} días. Cobramos el primer periodo ahora; puedes cancelar cuando quieras.
            </p>
          </div>
          <button type="button" onClick={close} disabled={locked} aria-label="Cerrar" className="rounded-lg p-1 disabled:opacity-40 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-700">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Medio de pago">
          {([['CARD', 'Tarjeta', CreditCard], ['NEQUI', 'Nequi', Smartphone]] as const).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={method === value}
              disabled={busy}
              onClick={() => { setMethod(value); setError(null); }}
              className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-all disabled:opacity-50 ${method === value ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-neutral-200 text-neutral-700 hover:bg-neutral-50'}`}
            >
              <Icon className="h-4 w-4" /> {label}
            </button>
          ))}
        </div>

        {method === 'CARD' ? (
          <fieldset disabled={busy} className="mt-4 space-y-3">
            <label className="block text-xs font-medium text-neutral-600">
              Número de la tarjeta
              <input className={inputClass} inputMode="numeric" autoComplete="cc-number" required value={card.number}
                onChange={event => setCard({ ...card, number: event.target.value })} placeholder="4242 4242 4242 4242" />
            </label>
            <label className="block text-xs font-medium text-neutral-600">
              Nombre como aparece en la tarjeta
              <input className={inputClass} autoComplete="cc-name" required value={card.holder}
                onChange={event => setCard({ ...card, holder: event.target.value })} />
            </label>
            <div className="grid grid-cols-3 gap-3">
              <label className="block text-xs font-medium text-neutral-600">
                Mes
                <input className={inputClass} inputMode="numeric" autoComplete="cc-exp-month" required maxLength={2} value={card.expMonth}
                  onChange={event => setCard({ ...card, expMonth: event.target.value })} placeholder="MM" />
              </label>
              <label className="block text-xs font-medium text-neutral-600">
                Año
                <input className={inputClass} inputMode="numeric" autoComplete="cc-exp-year" required maxLength={4} value={card.expYear}
                  onChange={event => setCard({ ...card, expYear: event.target.value })} placeholder="AA" />
              </label>
              <label className="block text-xs font-medium text-neutral-600">
                CVC
                <input className={inputClass} inputMode="numeric" autoComplete="cc-csc" required maxLength={4} value={card.cvc}
                  onChange={event => setCard({ ...card, cvc: event.target.value })} />
              </label>
            </div>
            <p className="text-xs text-neutral-500">Los datos de la tarjeta van directo a Wompi; este servidor nunca los recibe.</p>
          </fieldset>
        ) : (
          <fieldset disabled={busy} className="mt-4 space-y-3">
            <label className="block text-xs font-medium text-neutral-600">
              Celular registrado en Nequi
              <input className={inputClass} inputMode="tel" autoComplete="tel-national" required value={phone}
                onChange={event => setPhone(event.target.value)} placeholder="3001234567" />
            </label>
            <p className="text-xs text-neutral-500">Te llegará una notificación en la app Nequi para autorizar los cobros automáticos.</p>
          </fieldset>
        )}

        <div className="mt-5 space-y-2 text-sm text-neutral-700">
          {acceptance ? (
            <>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={acceptTerms} disabled={busy} onChange={event => setAcceptTerms(event.target.checked)} />
                <span>Acepto los <a href={acceptance.acceptancePermalink} target="_blank" rel="noreferrer" className="text-blue-600 underline">términos y condiciones de Wompi</a>.</span>
              </label>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5" checked={acceptData} disabled={busy} onChange={event => setAcceptData(event.target.checked)} />
                <span>Autorizo el <a href={acceptance.personalAuthPermalink} target="_blank" rel="noreferrer" className="text-blue-600 underline">tratamiento de mis datos personales</a>.</span>
              </label>
            </>
          ) : acceptanceError ? (
            <div role="alert" className="flex items-start justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              <span>{acceptanceError}</span>
              <button type="button" onClick={retryAcceptance} className="flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 hover:bg-red-100">
                <RefreshCw className="h-3.5 w-3.5" /> Reintentar
              </button>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-xs text-neutral-500"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Cargando los términos de Wompi…</p>
          )}
        </div>

        {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        {busy && (
          <p role="status" className="mt-4 flex items-start gap-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-blue-800">
            <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" /> {phaseText[phase as Exclude<Phase, 'form'>]}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={close} disabled={locked} className="rounded-lg px-3 py-2 text-sm text-neutral-600 hover:bg-neutral-100 disabled:opacity-40">
            {phase === 'nequi' ? 'Cancelar' : 'Cerrar'}
          </button>
          <button type="submit" disabled={busy || !acceptance} className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Pagar {formatCop(plan.priceCop)} y suscribirme
          </button>
        </div>
      </form>
    </div>
  );
}
