/**
 * The public pages of the commercial edition (src/app/(marketing)): what search engines may
 * index and the sitemap lists. The editor, the plans, the payment result and the login are
 * left out: they only make sense for someone using the service.
 */

export interface PublicPage {
    path: string;
    /** Sitemap hint, 0 to 1. */
    priority: number;
}

export const PUBLIC_PAGES: readonly PublicPage[] = [
    { path: '/', priority: 1 },
    { path: '/apa', priority: 0.9 },
    { path: '/ieee', priority: 0.9 },
    { path: '/srs', priority: 0.9 },
    { path: '/contacto', priority: 0.4 },
    { path: '/terminos', priority: 0.3 },
    { path: '/privacidad', priority: 0.3 },
    { path: '/reembolsos', priority: 0.3 },
];

/** Paths crawlers should skip. */
export const PRIVATE_PATHS: readonly string[] = ['/api/', '/editor', '/planes', '/pago', '/login', '/inicio'];

/** The public origin (APP_BASE_URL), without a trailing slash; null when not configured. */
export function siteUrl(): string | null {
    const configured = process.env.APP_BASE_URL?.trim().replace(/\/+$/, '');
    return configured ? configured : null;
}
