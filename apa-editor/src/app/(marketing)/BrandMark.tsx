import { BRAND } from '@/lib/brand';

/** The logo (same drawing as public/brand/icon.svg), inline so it needs no request. */
export function BrandMark({ className = 'h-8 w-8' }: { className?: string }) {
    return (
        <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
            <defs>
                <linearGradient id="brand-mark" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor={BRAND.colors.primary} />
                    <stop offset="1" stopColor={BRAND.colors.accent} />
                </linearGradient>
            </defs>
            <rect width="64" height="64" rx="14" fill="url(#brand-mark)" />
            <path d="M20 14h17l9 9v27a3 3 0 0 1-3 3H20a3 3 0 0 1-3-3V17a3 3 0 0 1 3-3z" fill="#fff" />
            <path d="M37 14v7a2 2 0 0 0 2 2h7" fill="#c7d2fe" />
            <rect x="22" y="28" width="14" height="3" rx="1.5" fill={BRAND.colors.primary} />
            <rect x="22" y="34" width="19" height="2.5" rx="1.25" fill="#94a3b8" />
            <rect x="22" y="39" width="19" height="2.5" rx="1.25" fill="#94a3b8" />
            <rect x="22" y="44" width="12" height="2.5" rx="1.25" fill="#94a3b8" />
        </svg>
    );
}
