'use client';

import { useState } from 'react';
import { ArrowRight, Copy, Laptop, Send } from 'lucide-react';
import { BRAND } from '@/lib/brand';
import { linkForComputer, shareOrCopy } from '@/app/shareLink';
import type { SampleId } from '@/app/editor/sampleDocuments';

/**
 * The calls to action of a landing page. On a computer: open the editor, empty or with a sample
 * document. On a phone, where the editor is cramped: send yourself the link for the computer
 * first (share sheet or clipboard), or try it anyway. Both sets are rendered and CSS picks one,
 * so server and browser render the same markup.
 */
export function TryButtons({ sample, sampleLabel, align = 'start' }: { sample: SampleId; sampleLabel: string; align?: 'start' | 'center' }) {
    const [notice, setNotice] = useState<string | null>(null);
    const samplePath = `/editor?ejemplo=${sample}`;
    const justify = align === 'center' ? 'justify-center' : 'justify-start';

    const sendToComputer = async () => {
        const outcome = await shareOrCopy(linkForComputer(samplePath), BRAND.name, `Abrir ${BRAND.name} en el computador`);
        setNotice(outcome === 'copied'
            ? 'Enlace copiado. Pégalo en un chat o correo para abrirlo en el computador.'
            : outcome === 'failed' ? 'No pudimos compartir el enlace. Escribe la dirección de esta página en tu computador.' : null);
    };

    return (
        <div className="space-y-3">
            <div className={`hidden flex-wrap gap-3 md:flex ${justify}`}>
                <a href="/editor" className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-base font-semibold text-white shadow-sm hover:bg-indigo-700">
                    Probar gratis <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </a>
                <a href={samplePath} className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50">
                    {sampleLabel}
                </a>
            </div>

            <div className={`flex flex-col gap-3 md:hidden ${align === 'center' ? 'items-center' : ''}`}>
                <button type="button" onClick={sendToComputer} className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-base font-semibold text-white shadow-sm hover:bg-indigo-700 sm:w-auto">
                    <Send className="h-4 w-4" aria-hidden="true" /> Enviarme el enlace para el computador
                </button>
                <a href={samplePath} className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50 sm:w-auto">
                    <Laptop className="h-4 w-4" aria-hidden="true" /> Probar aquí de todos modos
                </a>
                <p className="flex items-start gap-1.5 text-sm text-slate-500">
                    <Copy className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    El editor se usa mejor en pantalla grande: envíate el enlace y sigue en el computador.
                </p>
            </div>

            {notice && <p role="status" className="text-sm font-medium text-emerald-700">{notice}</p>}
        </div>
    );
}
