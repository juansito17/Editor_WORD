import type { MetadataRoute } from 'next';
import { isCommercialEdition } from '@/lib/edition';
import { PUBLIC_PAGES, siteUrl } from '@/lib/marketing/pages';

/** /sitemap.xml — the public pages, with absolute URLs (needs APP_BASE_URL). */
export default function sitemap(): MetadataRoute.Sitemap {
    const base = siteUrl();
    if (!isCommercialEdition() || !base) return [];
    return PUBLIC_PAGES.map(page => ({ url: `${base}${page.path === '/' ? '' : page.path}`, priority: page.priority, changeFrequency: 'monthly' }));
}
