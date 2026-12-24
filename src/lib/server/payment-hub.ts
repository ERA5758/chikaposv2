import { createHmac, timingSafeEqual } from 'node:crypto';
import { DEFAULT_SITE_URL, normalizeSiteUrl } from '../site-url.ts';

// Klien payment hub pusat platform untuk top-up token + checkout
// langganan retail. Aktif hanya bila PAYMENT_HUB_URL +
// PAYMENT_HUB_API_KEY terisi; bila kosong, top-up QRIS memakai
// jalur lama persis (kode unik retail 7000..7999 + deteksi mutasi
// lokal) dan checkout langganan QRIS nonaktif dengan pesan jelas.
// QRIS kasir/katalog tenant TIDAK lewat hub — tetap merchant toko
// masing-masing. Nama merchant hub tidak pernah ditampilkan ke
// tenant/publik; kop QRIS platform selalu nama produk.

export interface PaymentHubConfig {
  url: string;
  apiKey: string;
  webhookSecret: string;
}

export function paymentHubConfig(
  env: Record<string, string | undefined> = process.env,
): PaymentHubConfig | null {
  const url = String(env.PAYMENT_HUB_URL || '').trim().replace(/\/+$/, '');
  const apiKey = String(env.PAYMENT_HUB_API_KEY || '').trim();
  if (!url || !apiKey) return null;
  return { url, apiKey, webhookSecret: String(env.PAYMENT_HUB_WEBHOOK_SECRET || '').trim() };
}

export interface HubInvoice {
  invoice_id: string;
  external_id: string;
  status: 'pending' | 'paid' | 'expired' | 'cancelled';
  amount: number;
  unique_code: number;
  amount_payable: number;
  merchant_name: string;
  qris_payload: string | null;
  expires_at: string;
  paid_at: string | null;
}

export function hubCallbackUrl(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  // Env lama (vercel.app/web.app) dipetakan ke subdomain resmi;
  // produksi tanpa env tetap callback ke subdomain resmi. Dev/test
  // tanpa env: undefined (hub memakai callback bawaan konfigurasinya).
  const base =
    normalizeSiteUrl(env.NEXT_PUBLIC_BASE_URL) ||
    (env.NODE_ENV === 'production' ? DEFAULT_SITE_URL : '');
  return base ? `${base}/api/payment-hub/webhook` : undefined;
}

async function hubFetch(
  config: PaymentHubConfig,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<HubInvoice> {
  const res = await fetch(`${config.url}${path}`, {
    method: init.method || 'GET',
    signal: AbortSignal.timeout(15_000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Payment hub menjawab HTTP ${res.status}.`);
  }
  return data as HubInvoice;
}

export async function createHubInvoice(
  config: PaymentHubConfig,
  input: {
    externalId: string;
    amount: number;
    description: string;
    /** Default 7 hari (top-up); checkout langganan memakai 1x24 jam. */
    expiresInMinutes?: number;
    /** Default subdomain resmi via hubCallbackUrl(); checkout meneruskan base publik terkanonik. */
    callbackUrl?: string;
  },
): Promise<HubInvoice> {
  return hubFetch(config, '/v1/invoices', {
    method: 'POST',
    body: {
      external_id: input.externalId,
      amount: input.amount,
      description: input.description,
      callback_url: input.callbackUrl || hubCallbackUrl(),
      expires_in_minutes: input.expiresInMinutes ?? 7 * 24 * 60,
    },
  });
}

/** Env checkout yang belum terisi (nama saja, tidak pernah nilainya). */
export function missingPaymentHubEnv(
  env: Record<string, string | undefined> = process.env,
): string[] {
  return ['PAYMENT_HUB_URL', 'PAYMENT_HUB_API_KEY', 'PAYMENT_HUB_WEBHOOK_SECRET'].filter(
    (name) => !String(env[name] || '').trim(),
  );
}

export async function getHubInvoice(
  config: PaymentHubConfig,
  invoiceId: string,
): Promise<HubInvoice> {
  return hubFetch(config, `/v1/invoices/${encodeURIComponent(invoiceId)}`);
}

/** Verifikasi tanda tangan webhook payment.paid atas body mentah. */
export function verifyPaymentHubWebhook(
  rawBody: string,
  signatureHeader: string,
  secret: string,
): boolean {
  if (!secret || !signatureHeader) return false;
  const expected = Buffer.from(
    `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`,
  );
  const given = Buffer.from(signatureHeader.trim());
  return expected.length === given.length && timingSafeEqual(expected, given);
}
