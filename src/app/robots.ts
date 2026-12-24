import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site-url';

// Robots publik Chika POS Retail: semua boleh diindeks, sitemap
// menunjuk subdomain resmi (bukan domain vercel.app cadangan).
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/' },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}
