"use client";

import { useEffect, useState } from 'react';
import { Coins, LogIn, X } from 'lucide-react';

/** Same values as REQUIRES_ACCOUNT_HEADER and CREDITS_EXHAUSTED_HEADER in src/lib/auth/apiRoute.ts (server module). */
const REQUIRES_ACCOUNT_HEADER = 'X-Requires-Account';
const CREDITS_EXHAUSTED_HEADER = 'X-Credits-Exhausted';

type Prompt = { kind: 'account' | 'credits'; message: string };

const CREDITS_EXHAUSTED_EVENT = 'apa:credits-exhausted';

/**
 * For streamed answers, whose credit can run out after the response started: their error event
 * carries `creditsExhausted` (and `requiresAccount` for a guest) instead of a 402 status.
 */
export function notifyCreditsExhausted(payload: { error?: unknown; requiresAccount?: unknown }): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CREDITS_EXHAUSTED_EVENT, {
    detail: { message: typeof payload.error === 'string' ? payload.error : '', guest: payload.requiresAccount === true },
  }));
}

function loginHref(): string {
  const next = `${window.location.pathname}${window.location.search}`;
  return next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`;
}

/**
 * Commercial edition, watching every API answer:
 * - a guest reached a feature for accounts, or used up the free AI allowance: offer to sign in
 *   (the editor still shows its own error for the failed action);
 * - an account ran out of AI credits: offer the plans;
 * - 401 (an account's session expired or was closed in another tab): go to the login page.
 */
export function AccountPrompt() {
  const [prompt, setPrompt] = useState<Prompt | null>(null);

  useEffect(() => {
    const original = window.fetch;
    let redirecting = false;
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, window.location.href);
      const ownApi = path.origin === window.location.origin && path.pathname.startsWith('/api/') && !path.pathname.startsWith('/api/auth/');
      if (!ownApi || window.location.pathname === '/login') return response;
      if (response.headers.get(REQUIRES_ACCOUNT_HEADER) === '1') {
        const body = await response.clone().json().catch(() => null) as { error?: string } | null;
        setPrompt({ kind: 'account', message: body?.error || 'Inicia sesión para usar esta función.' });
      } else if (response.headers.get(CREDITS_EXHAUSTED_HEADER) === '1') {
        if (window.location.pathname === '/planes') return response;
        const body = await response.clone().json().catch(() => null) as { error?: string } | null;
        setPrompt({ kind: 'credits', message: body?.error || 'Te quedaste sin créditos de IA.' });
      } else if (response.status === 401 && !redirecting) {
        redirecting = true;
        window.location.href = loginHref();
      }
      return response;
    };
    const onCreditsExhausted = (event: Event) => {
      const detail = (event as CustomEvent<{ message: string; guest: boolean }>).detail;
      setPrompt(detail.guest
        ? { kind: 'account', message: detail.message || 'Inicia sesión para seguir usando la IA.' }
        : { kind: 'credits', message: detail.message || 'Te quedaste sin créditos de IA.' });
    };
    window.addEventListener(CREDITS_EXHAUSTED_EVENT, onCreditsExhausted);
    return () => {
      window.fetch = original;
      window.removeEventListener(CREDITS_EXHAUSTED_EVENT, onCreditsExhausted);
    };
  }, []);

  if (!prompt) return null;
  const close = () => setPrompt(null);
  if (prompt.kind === 'credits') {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 px-4" role="dialog" aria-modal="true" aria-labelledby="account-prompt-title">
        <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <h2 id="account-prompt-title" className="text-base font-semibold text-neutral-900">Te quedaste sin créditos de IA</h2>
            <button onClick={close} aria-label="Cerrar" className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-700">
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-2 text-sm text-neutral-600">{prompt.message}</p>
          <div className="mt-5 flex justify-end gap-2">
            <button onClick={close} className="rounded-lg px-3 py-2 text-sm text-neutral-600 hover:bg-neutral-100">Ahora no</button>
            <a href="/planes" className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
              <Coins className="h-4 w-4" /> Ver planes
            </a>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30 px-4" role="dialog" aria-modal="true" aria-labelledby="account-prompt-title">
      <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <h2 id="account-prompt-title" className="text-base font-semibold text-neutral-900">Crea tu cuenta gratis</h2>
          <button onClick={close} aria-label="Cerrar" className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-700">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-2 text-sm text-neutral-600">{prompt.message}</p>
        <p className="mt-2 text-sm text-neutral-500">Lo que ya hiciste como invitado se guarda en tu cuenta.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button onClick={close} className="rounded-lg px-3 py-2 text-sm text-neutral-600 hover:bg-neutral-100">Ahora no</button>
          <a href={loginHref()} className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
            <LogIn className="h-4 w-4" /> Iniciar sesión
          </a>
        </div>
      </div>
    </div>
  );
}
