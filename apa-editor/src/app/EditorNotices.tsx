'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { Laptop, Sparkles, X } from 'lucide-react';
import { BRAND } from '@/lib/brand';
import { SAMPLE_LOADED_EVENT } from './editor/sampleDocuments';
import { linkForComputer, shareOrCopy } from './shareLink';

/**
 * Commercial edition, on the editor (/editor):
 * - on a phone-sized screen, suggests continuing on a computer (share or copy the link), once
 *   per browser session;
 * - after a sample document opens (`?ejemplo=`), points at the button that structures it.
 */

const MOBILE_QUERY = '(max-width: 767px)';
const DISMISSED_KEY = 'apa-mobile-notice-dismissed';

function subscribeToScreen(onChange: () => void): () => void {
    const query = window.matchMedia(MOBILE_QUERY);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
}

function dismissedBefore(): boolean {
    try { return sessionStorage.getItem(DISMISSED_KEY) === '1'; } catch { return false; }
}

const noSubscription = () => () => {};

export function EditorNotices() {
    const [dismissedNow, setDismissedNow] = useState(false);
    const [sampleTitle, setSampleTitle] = useState<string | null>(null);
    const [copied, setCopied] = useState<string | null>(null);
    // usePathname re-renders this (the layout stays mounted) on client-side navigation; the
    // address bar is what tells the editor (/editor, rewritten to /) from the personal edition's /.
    usePathname();
    const onEditor = useSyncExternalStore(noSubscription, () => window.location.pathname === '/editor', () => false);
    const phone = useSyncExternalStore(subscribeToScreen, () => window.matchMedia(MOBILE_QUERY).matches, () => false);
    const dismissed = useSyncExternalStore(noSubscription, dismissedBefore, () => true);
    const mobile = onEditor && phone && !dismissed && !dismissedNow;

    useEffect(() => {
        const onSample = (event: Event) => setSampleTitle((event as CustomEvent<{ title?: string }>).detail?.title ?? 'un ejemplo');
        window.addEventListener(SAMPLE_LOADED_EVENT, onSample);
        return () => window.removeEventListener(SAMPLE_LOADED_EVENT, onSample);
    }, []);

    useEffect(() => {
        if (!sampleTitle) return;
        const timer = window.setTimeout(() => setSampleTitle(null), 20_000);
        return () => window.clearTimeout(timer);
    }, [sampleTitle]);

    const dismissMobile = () => {
        try { sessionStorage.setItem(DISMISSED_KEY, '1'); } catch { /* storage blocked */ }
        setDismissedNow(true);
    };

    const sendLink = async () => {
        const outcome = await shareOrCopy(linkForComputer('/editor'), BRAND.name, `Abrir ${BRAND.name} en el computador`);
        if (outcome === 'copied') setCopied('Enlace copiado. Ábrelo en tu computador.');
        else if (outcome === 'failed') setCopied('No se pudo compartir. Abre esta dirección en tu computador.');
    };

    return (
        <>
            {sampleTitle && (
                <div role="status" className="fixed left-1/2 top-20 z-[60] flex w-[min(92vw,30rem)] -translate-x-1/2 items-start gap-3 rounded-xl border border-indigo-200 bg-white p-4 text-sm text-slate-700 shadow-xl animate-rise-in">
                    <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600" aria-hidden="true" />
                    <p className="flex-1">
                        Cargamos {sampleTitle} en «Texto original». Pulsa <strong>Auto-Estructurar</strong> (arriba a la derecha) para ver cómo queda con el formato, y luego descárgalo en Word.
                    </p>
                    <button type="button" onClick={() => setSampleTitle(null)} className="text-slate-400 hover:text-slate-600" aria-label="Cerrar">
                        <X className="h-4 w-4" />
                    </button>
                </div>
            )}

            {mobile && (
                <div role="dialog" aria-label="Continuar en el computador" className="fixed inset-x-0 bottom-0 z-[60] border-t border-slate-200 bg-white p-4 shadow-[0_-8px_30px_rgba(15,23,42,0.12)]">
                    <div className="flex items-start gap-3">
                        <Laptop className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600" aria-hidden="true" />
                        <div className="flex-1 space-y-3">
                            <p className="text-sm text-slate-700">El editor está pensado para pantalla grande. Envíate el enlace y sigue en el computador: lo que hagas aquí se guarda si inicias sesión.</p>
                            <div className="flex flex-wrap gap-2">
                                <button type="button" onClick={sendLink} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-700">Enviarme el enlace</button>
                                <button type="button" onClick={dismissMobile} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Seguir aquí</button>
                            </div>
                            {copied && <p role="status" className="text-sm text-emerald-700">{copied}</p>}
                        </div>
                        <button type="button" onClick={dismissMobile} className="text-slate-400 hover:text-slate-600" aria-label="Cerrar">
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                </div>
            )}
        </>
    );
}
