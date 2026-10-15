import React, { useEffect, useState } from 'react';
import { LogIn } from 'lucide-react';

/** Commercial edition: a way in for people trying the editor as guests; nothing for accounts. */
export function GuestSignInButton() {
  const [isGuest, setIsGuest] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (!cancelled) setIsGuest(!data?.user || data.user.isGuest === true); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (!isGuest) return null;
  return (
    <a
      href="/login"
      className="flex items-center space-x-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-all hover:bg-blue-700"
      title="Guarda tus documentos en una cuenta y desbloquea más funciones"
    >
      <LogIn className="w-4 h-4" />
      <span>Iniciar sesión</span>
    </a>
  );
}
