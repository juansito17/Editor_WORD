import type { MetadataRoute } from 'next';
import { isCommercialEdition } from '@/lib/edition';
import { PRIVATE_PATHS, siteUrl } from '@/lib/marketing/pages';

/** /robots.txt — the personal edition runs on one machine and is never indexed. */
export default function robots(): MetadataRoute.Robots {
    if (!isCommercialEdition()) return { rules: { userAgent: '*', disallow: '/' } };
    const base = siteUrl();
    return {
        rules: { userAgent: '*', allow: '/', disallow: [...PRIVATE_PATHS] },
        ...(base ? { sitemap: `${base}/sitemap.xml`, host: base } : {}),
    };
}
