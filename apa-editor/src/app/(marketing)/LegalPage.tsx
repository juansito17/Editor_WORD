import { AlertTriangle } from 'lucide-react';
import { LEGAL_UPDATED_AT, legalPagesReviewed, operatorInfo } from '@/lib/legal';

/**
 * Frame of the legal pages. Until LEGAL_PAGES_REVIEWED=true they show a "borrador" notice: the
 * texts were drafted as a starting point and must be reviewed by a Colombian lawyer, and the
 * operator's data (src/lib/legal.ts) filled in, before advertising.
 */
export function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
    const operator = operatorInfo();
    const draft = !legalPagesReviewed() || !operator.complete;
    return (
        <article className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
            {draft && (
                <div role="note" className="mb-8 flex gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
                    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                    <p>
                        <strong>Borrador.</strong> Este texto es una versión preliminar pendiente de revisión jurídica
                        {!operator.complete && ' y de completar los datos del responsable (entre corchetes)'}. No lo publiques así.
                    </p>
                </div>
            )}
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">{title}</h1>
            <p className="mt-2 text-sm text-slate-500">Última actualización: {LEGAL_UPDATED_AT}</p>
            <div className="mt-8 space-y-4 text-[15px] leading-relaxed text-slate-700 [&_a]:font-medium [&_a]:text-indigo-700 [&_a]:underline [&_h2]:pt-4 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-slate-900 [&_li]:ml-5 [&_li]:list-disc [&_ul]:space-y-1.5">
                {children}
            </div>
        </article>
    );
}
