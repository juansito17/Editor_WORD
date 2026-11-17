import Link from 'next/link';
import { ArrowRight, Check, FileText, Sparkles } from 'lucide-react';
import type { Metadata } from 'next';
import { BRAND } from '@/lib/brand';
import { listPlans } from '@/lib/billing/plans';
import { freeMonthlyCredits } from '@/lib/billing/credits';
import { STEPS, TOPICS, type TopicId } from './content';
import { TryButtons } from './TryButtons';

const copFormat = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 });
const numberFormat = new Intl.NumberFormat('es-CO');

export function topicMetadata(id: TopicId): Metadata {
    const topic = TOPICS[id];
    return {
        title: id === 'general' ? { absolute: `${BRAND.name}: ${topic.metaTitle}` } : topic.metaTitle,
        description: topic.metaDescription,
        alternates: { canonical: topic.path },
        openGraph: { title: `${topic.metaTitle} · ${BRAND.name}`, description: topic.metaDescription, url: topic.path },
    };
}

/** A picture of what the editor does: a messy draft on the left, a formatted page on the right. */
function BeforeAfter({ id }: { id: TopicId }) {
    const label = id === 'ieee' ? 'IEEE' : id === 'srs' ? 'IEEE 830' : 'APA 7';
    return (
        <div aria-hidden="true" className="relative grid grid-cols-2 gap-3 sm:gap-5">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 shadow-sm">
                <div className="mb-3 flex items-center gap-1.5 text-xs font-medium text-slate-500"><FileText className="h-3.5 w-3.5" /> Tu borrador</div>
                <div className="space-y-2">
                    {[90, 70, 100, 85, 95, 60, 100, 80, 92, 40].map((width, index) => (
                        <div key={index} className="h-2 rounded bg-slate-300" style={{ width: `${width}%` }} />
                    ))}
                </div>
            </div>
            <div className="rounded-2xl border border-indigo-200 bg-white p-4 shadow-lg shadow-indigo-100">
                <div className="mb-3 flex items-center gap-1.5 text-xs font-medium text-indigo-600"><Sparkles className="h-3.5 w-3.5" /> Listo en {label}</div>
                <div className="space-y-2">
                    <div className="mx-auto h-2.5 w-2/3 rounded bg-slate-800" />
                    <div className="mx-auto h-2 w-1/2 rounded bg-slate-400" />
                    <div className="pt-1" />
                    <div className="h-2 w-1/3 rounded bg-indigo-500" />
                    {[100, 96, 100, 70].map((width, index) => (
                        <div key={index} className="h-2 rounded bg-slate-300" style={{ width: `${width}%`, marginLeft: index === 0 ? '8%' : 0 }} />
                    ))}
                    <div className="h-2 w-1/4 rounded bg-indigo-500" />
                    <div className="h-2 rounded bg-slate-300" style={{ width: '92%', marginLeft: '8%' }} />
                    <div className="h-2 rounded bg-slate-300" style={{ width: '84%', marginLeft: '8%' }} />
                </div>
            </div>
        </div>
    );
}

export function TopicPage({ id }: { id: TopicId }) {
    const topic = TOPICS[id];
    const plans = listPlans();
    const cheapest = plans.reduce((min, plan) => (plan.priceCop < min.priceCop ? plan : min), plans[0]);
    const others = (Object.keys(TOPICS) as TopicId[]).filter(other => other !== 'general' && other !== id);

    return (
        <>
            <section className="bg-gradient-to-b from-indigo-50/70 to-white">
                <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.1fr_1fr] md:py-20">
                    <div className="space-y-6">
                        <p className="text-sm font-semibold uppercase tracking-wide text-indigo-600">{topic.eyebrow}</p>
                        <h1 className="text-4xl font-bold leading-tight tracking-tight text-slate-900 sm:text-5xl">{topic.headline}</h1>
                        <p className="text-lg leading-relaxed text-slate-600">{topic.subhead}</p>
                        <TryButtons sample={topic.sample} sampleLabel={topic.sampleLabel} />
                        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-600">
                            {topic.highlights.map(item => (
                                <li key={item} className="flex items-center gap-1.5"><Check className="h-4 w-4 text-emerald-600" aria-hidden="true" />{item}</li>
                            ))}
                        </ul>
                    </div>
                    <BeforeAfter id={id} />
                </div>
            </section>

            <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
                <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">Así funciona</h2>
                <ol className="mt-8 grid gap-6 md:grid-cols-3">
                    {STEPS.map((step, index) => (
                        <li key={step.title} className="rounded-2xl border border-slate-200 p-6">
                            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-600 text-sm font-bold text-white">{index + 1}</span>
                            <h3 className="mt-4 font-semibold text-slate-900">{step.title}</h3>
                            <p className="mt-2 text-sm leading-relaxed text-slate-600">{step.text}</p>
                        </li>
                    ))}
                </ol>
            </section>

            <section className="bg-slate-50">
                <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
                    <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">Lo que hace por ti</h2>
                    <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                        {topic.features.map(feature => (
                            <div key={feature.title} className="rounded-2xl border border-slate-200 bg-white p-6">
                                <h3 className="font-semibold text-slate-900">{feature.title}</h3>
                                <p className="mt-2 text-sm leading-relaxed text-slate-600">{feature.text}</p>
                            </div>
                        ))}
                    </div>
                </div>
            </section>

            <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
                <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">Precios</h2>
                <div className="mt-8 grid gap-6 md:grid-cols-2">
                    <div className="rounded-2xl border border-slate-200 p-6">
                        <h3 className="text-lg font-semibold text-slate-900">Gratis</h3>
                        <p className="mt-1 text-3xl font-bold text-slate-900">$0</p>
                        <ul className="mt-4 space-y-2 text-sm text-slate-600">
                            <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />Pruébalo sin cuenta, con un cupo diario de IA.</li>
                            <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />Con tu cuenta de Google: {numberFormat.format(freeMonthlyCredits())} créditos de IA cada mes.</li>
                            <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />Exporta a Word sin límite.</li>
                        </ul>
                    </div>
                    <div className="rounded-2xl border-2 border-indigo-600 p-6">
                        <h3 className="text-lg font-semibold text-slate-900">Planes con más IA</h3>
                        <p className="mt-1 text-3xl font-bold text-slate-900">Desde {copFormat.format(cheapest.priceCop)}</p>
                        <ul className="mt-4 space-y-2 text-sm text-slate-600">
                            {plans.map(plan => (
                                <li key={plan.id} className="flex gap-2">
                                    <Check className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                                    {plan.name}: {copFormat.format(plan.priceCop)} por {plan.days} días, {numberFormat.format(plan.credits)} créditos de IA{plan.renewable ? ' (también como suscripción mensual)' : ''}.
                                </li>
                            ))}
                            <li className="flex gap-2"><Check className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />Paga con PSE, Nequi, tarjeta o Bancolombia. Precio final en pesos colombianos.</li>
                        </ul>
                        <Link href="/planes" className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-700 hover:text-indigo-800">
                            Ver los planes <ArrowRight className="h-4 w-4" aria-hidden="true" />
                        </Link>
                    </div>
                </div>
                <p className="mt-4 text-xs text-slate-500">Los créditos pagan el uso de IA (estructurar, el chat, revisar referencias). Editar y exportar a Word no gasta créditos.</p>
            </section>

            <section className="bg-slate-50">
                <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
                    <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">Preguntas frecuentes</h2>
                    <div className="mt-6 divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white">
                        {topic.faq.map(item => (
                            <details key={item.q} className="group p-5">
                                <summary className="cursor-pointer list-none font-medium text-slate-900 marker:hidden">
                                    <span className="flex items-center justify-between gap-4">{item.q}<span className="text-slate-400 transition group-open:rotate-45" aria-hidden="true">+</span></span>
                                </summary>
                                <p className="mt-3 text-sm leading-relaxed text-slate-600">{item.a}</p>
                            </details>
                        ))}
                    </div>
                </div>
            </section>

            <section className="mx-auto max-w-6xl px-4 py-16 text-center sm:px-6">
                <h2 className="text-2xl font-bold text-slate-900 sm:text-3xl">Prueba con tu propio trabajo</h2>
                <p className="mx-auto mt-3 max-w-xl text-slate-600">Pega tu texto y mira el resultado antes de decidir. Sin tarjeta.</p>
                <div className="mt-6"><TryButtons sample={topic.sample} sampleLabel={topic.sampleLabel} align="center" /></div>
                {others.length > 0 && (
                    <p className="mt-8 text-sm text-slate-500">
                        También: {others.map((other, index) => (
                            <span key={other}>{index > 0 && ' · '}<Link href={TOPICS[other].path} className="font-medium text-indigo-700 hover:text-indigo-800">{TOPICS[other].metaTitle}</Link></span>
                        ))}
                    </p>
                )}
            </section>
        </>
    );
}
