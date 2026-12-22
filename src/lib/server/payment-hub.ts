import { createHmac, timingSafeEqual } from 'node:crypto';

// Klien MiraPay (payment hub pusat GoPay Merchant) untuk top-up
// token retail. Aktif hanya bila PAYMENT_HUB_URL +
// PAYMENT_HUB_API_KEY terisi; bila kosong, top-up QRIS memakai
// jalur lama persis (kode unik retail 7000..7999 + deteksi mutasi
// lokal). QRIS kasir/katalog tenant TIDAK lewat hub — tetap merchant
// toko masing-masing.
//
// Migrasi bertahap: retail terhubung pertama, lalu F&B, MiraTrade
// terakhir. Selama hub aktif untuk retail, pengajuan top-up hub
// dikecualikan dari poller legacy (topup-auto-verify) supaya satu
// pembayaran tidak diproses dua poller.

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
  const base = String(env.NEXT_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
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
  input: { externalId: string; amount: number; description: string },
): Promise<HubInvoice> {
  return hubFetch(config, '/v1/invoices', {
    method: 'POST',
    body: {
      external_id: input.externalId,
      amount: input.amount,
      description: input.description,
      callback_url: hubCallbackUrl(),
      // Jendela 7 hari sama seperti jalur legacy retail.
      expires_in_minutes: 7 * 24 * 60,
    },
  });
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
