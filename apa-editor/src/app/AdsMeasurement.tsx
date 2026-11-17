'use client';

import { useEffect, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ADS_CONSENT_COOKIE, ADS_CONSENT_MAX_AGE_SECONDS, parseAdsConsent, type AdsConsent } from '@/lib/marketing/consent';

/**
 * ChatGPT ads measurement in the browser (commercial edition, when
 * NEXT_PUBLIC_OPENAI_ADS_PIXEL_ID is set): asks for consent once, and only after the visitor
 * accepts loads OpenAI's Measurement Pixel and reports page views. Conversions (sign-up, first
 * Word export, purchase) are sent by the server instead (src/lib/marketing/conversions.ts),
 * which reads the same consent cookie.
 *
 * Pixel snippet and calls as documented at https://developers.openai.com/ads/measurement-pixel
 */

type Oaiq = ((...args: unknown[]) => void) & { q?: unknown[][] };
declare global {
    interface Window { oaiq?: Oaiq }
}

const PIXEL_SRC = 'https://bzrcdn.openai.com/sdk/oaiq.min.js';

function readConsent(): AdsConsent | null {
    const match = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(`${ADS_CONSENT_COOKIE}=`));
    return parseAdsConsent(match?.slice(ADS_CONSENT_COOKIE.length + 1));
}

const consentListeners = new Set<() => void>();

function subscribeToConsent(onChange: () => void): () => void {
    consentListeners.add(onChange);
    return () => { consentListeners.delete(onChange); };
}

function writeConsent(value: AdsConsent): void {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${ADS_CONSENT_COOKIE}=${value}; Path=/; Max-Age=${ADS_CONSENT_MAX_AGE_SECONDS}; SameSite=Lax${secure}`;
    consentListeners.forEach(listener => listener());
}

/** The official installation snippet: a command queue, then the SDK loaded asynchronously. */
function loadPixel(pixelId: string): Oaiq {
    if (!window.oaiq) {
        const queue: Oaiq = (...args: unknown[]) => { queue.q!.push(args); };
        queue.q = [];
        window.oaiq = queue;
        const script = document.createElement('script');
        script.async = true;
        script.src = PIXEL_SRC;
        document.head.appendChild(script);
        window.oaiq('consent', true);
        window.oaiq('init', { pixelId });
    }
    return window.oaiq;
}

export function AdsMeasurement({ pixelId }: { pixelId: string }) {
    const pathname = usePathname();
    // undefined on the server (and while hydrating): the banner only appears in the browser.
    const consent = useSyncExternalStore<AdsConsent | null | undefined>(subscribeToConsent, readConsent, () => undefined);

    useEffect(() => {
        if (consent !== 'granted') return;
        const oaiq = loadPixel(pixelId);
        oaiq('measure', 'page_viewed', { type: 'contents', contents: [{ id: window.location.pathname, content_type: 'page' }] });
    }, [consent, pathname, pixelId]);

    const decide = (value: AdsConsent) => {
        if (value === 'denied' && window.oaiq) window.oaiq('consent', false);
        writeConsent(value);
    };

    // Asked on the public pages, where ad visitors land; the editor stays uncluttered.
    if (consent !== null || pathname === '/editor' || window.location.pathname === '/editor') return null;
    return (
        <div role="region" aria-label="Cookies de medición" className="fixed inset-x-3 bottom-3 z-[70] mx-auto max-w-2xl rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700 shadow-xl sm:inset-x-6">
            <p>
                Usamos una cookie de medición de OpenAI para saber si nuestros anuncios en ChatGPT funcionan. Solo la activamos si aceptas.{' '}
                <Link href="/privacidad" className="font-medium text-indigo-700 underline">Política de privacidad</Link>
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={() => decide('granted')} className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700">Aceptar</button>
                <button type="button" onClick={() => decide('denied')} className="rounded-lg border border-slate-300 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50">Rechazar</button>
            </div>
        </div>
    );
}
