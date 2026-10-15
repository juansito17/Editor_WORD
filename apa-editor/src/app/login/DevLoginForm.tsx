"use client";

import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';

/** Local sign-in without Google (AUTH_DEV_LOGIN=true, development only). */
export function DevLoginForm({ next }: { next: string }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const response = await fetch('/api/auth/dev-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!response.ok) {
        setError((await response.json().catch(() => null))?.error ?? 'No se pudo iniciar sesión.');
        return;
      }
      window.location.href = next;
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-6 border-t border-neutral-100 pt-5">
      <p className="text-xs font-medium uppercase tracking-wide text-neutral-400">Acceso de desarrollo</p>
      <label htmlFor="dev-email" className="mt-3 block text-sm text-neutral-700">Correo</label>
      <input
        id="dev-email"
        type="email"
        required
        value={email}
        onChange={event => setEmail(event.target.value)}
        placeholder="estudiante@ejemplo.com"
        className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
      />
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      <button
        type="submit"
        disabled={pending}
        className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-all"
      >
        {pending && <Loader2 className="h-4 w-4 animate-spin" />}
        Entrar sin Google
      </button>
    </form>
  );
}
