// URL publik resmi Chika POS Retail: subdomain era5758.biz.id.
// Domain lama chikapos.vercel.app TETAP aktif sebagai cadangan
// (deployment yang sama, webhook masuk diterima di kedua domain
// karena verifikasinya HMAC, bukan host), tetapi semua tautan yang
// dihasilkan aplikasi (sitemap, robots, canonical/OG, katalog,
// registrasi/WA, halaman bayar langganan, callback webhook) memakai
// subdomain baru. NEXT_PUBLIC_BASE_URL di hosting tetap override;
// nilai lama persis domain vercel.app / web.app dipetakan ke
// subdomain baru agar migrasi berlaku walau env hosting belum
// diperbarui manual.

export const DEFAULT_SITE_URL = 'https://retail.era5758.biz.id';
export const LEGACY_SITE_URL = 'https://chikapos.vercel.app';
export const LEGACY_FIREBASE_SITE_URL = 'https://kasir-pos-chika.web.app';

const LEGACY_ORIGINS = new Set([LEGACY_SITE_URL, LEGACY_FIREBASE_SITE_URL]);

/** Normalisasi base URL: buang slash akhir, petakan domain lama. */
export function normalizeSiteUrl(value: string | undefined | null): string {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (LEGACY_ORIGINS.has(url.origin)) {
      return `${DEFAULT_SITE_URL}${url.pathname === '/' ? '' : url.pathname}`;
    }
    return raw;
  } catch {
    return raw;
  }
}

/**
 * Base URL publik: env NEXT_PUBLIC_BASE_URL (domain lama dipetakan
 * ke subdomain baru), selain itu subdomain resmi. Di dev lokal tanpa
 * env, tetap localhost agar tautan lokal tidak lari ke produksi.
 */
export function siteUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const configured = normalizeSiteUrl(env.NEXT_PUBLIC_BASE_URL);
  if (configured) return configured;
  return env.NODE_ENV === 'production' ? DEFAULT_SITE_URL : 'http://localhost:9002';
}

/**
 * Base URL untuk tautan/callback dari sebuah request: origin lokal
 * (dev) dipertahankan, origin produksi mana pun (domain lama maupun
 * baru) dikanonikkan ke subdomain resmi lewat siteUrl().
 */
export function publicBaseUrl(
  origin?: string | null,
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = String(origin || '').trim().replace(/\/+$/, '');
  if (raw) {
    try {
      const { hostname } = new URL(raw);
      if (hostname === 'localhost' || hostname === '127.0.0.1') return raw;
    } catch {
      // Origin tidak valid: jatuh ke siteUrl() di bawah.
    }
  }
  return siteUrl(env);
}
