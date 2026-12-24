import { MetadataRoute } from 'next';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import type { Store } from '@/lib/types';
import { siteUrl } from '@/lib/site-url';

// This function is called at build time to generate the sitemap.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Subdomain resmi; env lama vercel.app/web.app dipetakan ke subdomain baru.
  const baseUrl = siteUrl();

  // 1. Get all store slugs for catalog pages. Bila Firebase Admin
  // belum terkonfigurasi (mis. build tanpa env), sitemap tetap
  // terbit berisi halaman statis saja.
  let stores: Store[] = [];
  try {
    const { db } = getFirebaseAdmin();
    const storesSnapshot = await db.collection('stores').get();
    stores = storesSnapshot.docs.map(doc => doc.data() as Store);
  } catch (error) {
    console.warn('Sitemap: gagal memuat katalog toko, memakai halaman statis saja.', error);
  }

  const catalogUrls = stores
    .filter(store => store.catalogSlug && !store.catalogSubscriptionExpiry || new Date(store.catalogSubscriptionExpiry!) > new Date())
    .map(store => {
      return {
        url: `${baseUrl}/katalog/${store.catalogSlug}`,
        lastModified: store.createdAt ? new Date(store.createdAt) : new Date(),
        changeFrequency: 'daily' as const,
        priority: 0.8,
      };
    });

  // 2. Add static pages
  const staticUrls = [
    {
      url: baseUrl,
      lastModified: new Date(),
      changeFrequency: 'yearly' as const,
      priority: 1,
    },
    {
      url: `${baseUrl}/login`,
      lastModified: new Date(),
      changeFrequency: 'monthly' as const,
      priority: 0.5,
    },
    {
      url: `${baseUrl}/register`,
      lastModified: new Date(),
      changeFrequency: 'monthly' as const,
      priority: 0.7,
    },
  ];

  return [...staticUrls, ...catalogUrls];
}
