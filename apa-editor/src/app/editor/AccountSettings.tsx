import React, { useEffect, useState } from 'react';
import { Coins, Loader2, LogIn, LogOut } from 'lucide-react';

interface AccountUser {
  email: string;
  name: string | null;
  isGuest: boolean;
}

interface AccountState {
  user: AccountUser | null;
  /** Today's AI requests left; null = no limit. */
  aiRemaining: number | null;
  /** AI credits left (they pay for the AI that runs on the server's keys). */
  credits: { remaining: number; total: number } | null;
}

/** Commercial edition: who is using the editor (an account or a guest) and the way in or out. */
export function AccountSettings() {
  const [account, setAccount] = useState<AccountState | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (!cancelled) setAccount({ user: data?.user ?? null, aiRemaining: data?.aiRemaining ?? null, credits: data?.credits ?? null }); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const signOut = async () => {
    setSigningOut(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      window.location.href = '/';
    }
  };

  const user = account?.user;
  const quota = account && account.aiRemaining !== null ? `${account.aiRemaining} consultas de IA disponibles hoy.` : null;
  const credits = account?.credits ? `${account.credits.remaining.toLocaleString('es-CO')} créditos de IA disponibles.` : null;
  const plansLink = (
    <a href="/planes" className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700">
      <Coins className="w-3.5 h-3.5" /> Planes y créditos
    </a>
  );

  if (account && (!user || user.isGuest)) {
    return (
      <div className="shrink-0 rounded-xl border border-blue-100 bg-blue-50/60 px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Estás probando como invitado</p>
            <p className="text-xs text-neutral-600">Tus documentos se guardan en este navegador. {credits} {quota}</p>
          </div>
          <a href="/login" className="shrink-0 px-3 py-1.5 rounded-lg bg-blue-600 text-sm font-medium text-white hover:bg-blue-700 transition-all flex items-center gap-2">
            <LogIn className="w-4 h-4" />
            Iniciar sesión
          </a>
        </div>
        <p className="mt-2 text-xs text-neutral-500">Con una cuenta conservas tus documentos en cualquier equipo, subes carpetas de proyecto, generas imágenes y audio, y recibes créditos de IA gratis cada mes.</p>
      </div>
    );
  }

  return (
    <div className="shrink-0 rounded-xl border border-neutral-200 px-4 py-3 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">Cuenta</p>
        <p className="text-xs text-neutral-500 truncate">{user ? user.email : 'Cargando…'}</p>
        {(credits || quota) && <p className="text-xs text-neutral-500">{credits} {quota}</p>}
        {user && <div className="mt-1">{plansLink}</div>}
      </div>
      <button
        onClick={signOut}
        disabled={signingOut || !user}
        className="shrink-0 px-3 py-1.5 rounded-lg border border-neutral-200 text-sm text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 transition-all flex items-center gap-2"
      >
        {signingOut ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
        Cerrar sesión
      </button>
    </div>
  );
}
