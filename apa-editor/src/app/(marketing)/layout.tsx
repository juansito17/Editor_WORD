import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BRAND, TRADEMARK_NOTICE } from '@/lib/brand';
import { isCommercialEdition } from '@/lib/edition';
import { operatorInfo } from '@/lib/legal';
import { BrandMark } from './BrandMark';

/**
 * Public pages of the commercial edition: the landing page (`/`, served from /inicio), one page
 * per search intent (/apa, /ieee, /srs) and the legal pages. The personal edition has none.
 */

const TOPIC_LINKS = [
    { href: '/apa', label: 'APA 7' },
    { href: '/ieee', label: 'IEEE' },
    { href: '/srs', label: 'SRS (IEEE 830)' },
    { href: '/planes', label: 'Precios' },
];

const LEGAL_LINKS = [
    { href: '/terminos', label: 'Términos y condiciones' },
    { href: '/privacidad', label: 'Política de privacidad' },
    { href: '/reembolsos', label: 'Cancelaciones y reembolsos' },
    { href: '/contacto', label: 'Contacto' },
];

export default function MarketingLayout({ children }: Readonly<{ children: React.ReactNode }>) {
    if (!isCommercialEdition()) notFound();
    const operator = operatorInfo();
    return (
        <div className="flex min-h-full flex-col bg-white text-slate-900">
            <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur">
                <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
                    <Link href="/" className="flex items-center gap-2.5 font-semibold text-slate-900">
                        <BrandMark />
                        <span>{BRAND.name}</span>
                    </Link>
                    <nav aria-label="Formatos" className="hidden items-center gap-6 text-sm text-slate-600 md:flex">
                        {TOPIC_LINKS.map(link => (
                            <Link key={link.href} href={link.href} className="hover:text-slate-900">{link.label}</Link>
                        ))}
                    </nav>
                    <a href="/editor" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700">
                        Probar gratis
                    </a>
                </div>
            </header>

            <main className="flex-1">{children}</main>

            <footer className="border-t border-slate-200 bg-slate-50">
                <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 text-sm text-slate-600 sm:px-6 md:grid-cols-3">
                    <div className="space-y-3">
                        <div className="flex items-center gap-2 font-semibold text-slate-900">
                            <BrandMark className="h-6 w-6" />
                            {BRAND.name}
                        </div>
                        <p>{BRAND.tagline}</p>
                    </div>
                    <nav aria-label="Formatos" className="flex flex-col gap-2">
                        <span className="font-semibold text-slate-900">Formatos</span>
                        {TOPIC_LINKS.map(link => (
                            <Link key={link.href} href={link.href} className="hover:text-slate-900">{link.label}</Link>
                        ))}
                    </nav>
                    <nav aria-label="Legal" className="flex flex-col gap-2">
                        <span className="font-semibold text-slate-900">Legal</span>
                        {LEGAL_LINKS.map(link => (
                            <Link key={link.href} href={link.href} className="hover:text-slate-900">{link.label}</Link>
                        ))}
                    </nav>
                </div>
                <div className="border-t border-slate-200">
                    <div className="mx-auto max-w-6xl space-y-2 px-4 py-6 text-xs text-slate-500 sm:px-6">
                        <p>© {new Date().getFullYear()} {operator.name} · {BRAND.country}</p>
                        <p>{TRADEMARK_NOTICE}</p>
                    </div>
                </div>
            </footer>
        </div>
    );
}
