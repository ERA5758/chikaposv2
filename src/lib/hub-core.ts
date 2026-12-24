// Inti koneksi MiraHub toko Chika POS retail — fungsi murni + kripto
// node, tanpa Firestore, agar bisa dites langsung. File ini HANYA
// dipakai server + tes (mengimpor node:crypto), jangan diimpor
// komponen klien: kredensial MiraHub tidak pernah ke klien.
//
// MiraHub (MiraQRIS + WhatsApp AI CS) sudah termasuk harga paket
// Chika POS: tenant provisioning tidak melihat harga paket MiraHub,
// hanya kuota WA/AI paket Chika-nya + top-up token kelebihan kuota.

import {
  createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync,
  randomBytes, timingSafeEqual,
} from 'node:crypto';
import { DEFAULT_SITE_URL } from './site-url.ts';

/** Webhook MiraHub toko retail. Domain resmi; route yang sama juga
 * menerima domain cadangan karena verifikasinya HMAC, bukan host. */
export const HUB_WEBHOOK_URL = `${DEFAULT_SITE_URL}/api/webhooks/mirahub`;

// --- Enkripsi secret toko (AES-256-GCM) -----------------------------------
// Kunci diturunkan HKDF dari FIREBASE_PRIVATE_KEY yang sudah ada di env
// server, jadi tidak perlu env baru. Caveat: bila FIREBASE_PRIVATE_KEY
// dirotasi, secret tersimpan tidak bisa didekripsi lagi dan admin toko
// harus menghubungkan ulang (provisioning/manual) di Pengaturan.
// Format tersimpan: v1.<iv b64url>.<tag b64url>.<cipher b64url>

export function deriveHubKey(keyMaterial: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync(
    'sha256',
    Buffer.from(keyMaterial.replace(/\\n/g, '\n'), 'utf8'),
    Buffer.from('chika-retail-hub', 'utf8'),
    Buffer.from(purpose, 'utf8'),
    32,
  ));
}

export function encryptSecret(plaintext: string, keyMaterial: string): string {
  const key = deriveHubKey(keyMaterial, 'hub-secret-encryption-v1');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), enc.toString('base64url')].join('.');
}

export function decryptSecret(stored: string, keyMaterial: string): string | null {
  try {
    const [version, ivB64, tagB64, encB64] = String(stored || '').split('.');
    if (version !== 'v1' || !ivB64 || !tagB64 || !encB64) return null;
    const key = deriveHubKey(keyMaterial, 'hub-secret-encryption-v1');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(encB64, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

/** Sidik jari webhook secret: menemukan toko pemilik secret tanpa
 * membuka secret toko lain. */
export function secretFingerprint(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export interface HubConnectionLike {
  apiKeyLast4?: string;
  connectedAtMs?: number;
  lastWebhookAtMs?: number;
  /** 'provisioning' = dibuat otomatis mengikuti paket Chika;
   * kosong/'manual' = API key ditempel admin toko (fallback manual). */
  source?: string;
  provisionedPlan?: string;
  provisionedQuotaWhatsapp?: number;
  provisionedQuotaAi?: number;
  provisioningSyncPending?: boolean;
  provisioningSyncError?: string;
  lastProvisionedAtMs?: number;
}

/** Bentuk koneksi yang aman dikembalikan ke klien: tanpa secret apa pun. */
export function publicHubConnection(conn: HubConnectionLike | null) {
  if (!conn) {
    return {
      connected: false, apiKeyMasked: '', connectedAtMs: 0,
      lastWebhookAtMs: 0, webhookUrl: HUB_WEBHOOK_URL,
      source: '' as string, provisionedPlan: '',
      provisionedQuotaWhatsapp: 0, provisionedQuotaAi: 0,
      provisioningSyncPending: false, provisioningSyncError: '',
      lastProvisionedAtMs: 0,
    };
  }
  return {
    connected: true,
    apiKeyMasked: conn.apiKeyLast4 ? `••••${conn.apiKeyLast4}` : '••••',
    connectedAtMs: conn.connectedAtMs || 0,
    lastWebhookAtMs: conn.lastWebhookAtMs || 0,
    webhookUrl: HUB_WEBHOOK_URL,
    source: conn.source === 'provisioning' ? 'provisioning' : 'manual',
    provisionedPlan: conn.provisionedPlan || '',
    provisionedQuotaWhatsapp: Number(conn.provisionedQuotaWhatsapp || 0),
    provisionedQuotaAi: Number(conn.provisionedQuotaAi || 0),
    provisioningSyncPending: Boolean(conn.provisioningSyncPending),
    provisioningSyncError: conn.provisioningSyncError || '',
    lastProvisionedAtMs: conn.lastProvisionedAtMs || 0,
  };
}

export function validateHubConnectionInput(input: Record<string, unknown>):
  | { ok: true; value: { apiKey: string; webhookSecret: string } }
  | { ok: false; error: string } {
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const webhookSecret = typeof input.webhookSecret === 'string' ? input.webhookSecret.trim() : '';
  if (apiKey.length < 16 || apiKey.length > 500 || /\s/.test(apiKey)) {
    return { ok: false, error: 'API key MiraHub tidak valid. Salin API key aplikasi Chika POS retail dari dashboard MiraHub.' };
  }
  if (webhookSecret.length < 16 || webhookSecret.length > 500 || /\s/.test(webhookSecret)) {
    return { ok: false, error: 'Webhook secret tidak valid. Salin webhook secret aplikasi yang sama dari dashboard MiraHub.' };
  }
  return { ok: true, value: { apiKey, webhookSecret } };
}

/** Verifikasi tanda tangan webhook MiraHub:
 * X-MiraHub-Signature: sha256=<HMAC-SHA256 hex atas body mentah>. */
export function verifyMiraHubSignature(
  webhookSecret: string, rawBody: string, signature: string | null,
): boolean {
  if (!webhookSecret || !signature) return false;
  const given = signature.trim().replace(/^sha256=/i, '').toLowerCase();
  const expected = createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
