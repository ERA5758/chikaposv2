// Logika murni checkout QRIS langganan Chika POS retail sekali klik.
// Harga selalu dari subscription-plans.ts (kiriman klien diabaikan);
// tahunan bayar 10 bulan untuk masa 12 bulan. QRIS + halaman bayar
// berlaku 1x24 jam. Kop bingkai QRIS selalu nama produk "Chika POS"
// (bukan nama merchant pembayaran platform) dan footer persis
// "System SaaS by MiraHub". Kode unik hanya penanda pencocokan
// pembayaran otomatis: bukan pendapatan dan bukan saldo token.
// Tanpa Firestore/jaringan agar bisa dites langsung.

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  clampOutlets,
  planById,
  planPriceRp,
  type BillingCycle,
  type SubscriptionPlanId,
} from './subscription-plans.ts';

export const PLATFORM_QRIS_KOP = 'Chika POS';
export const QRIS_FRAME_FOOTER = 'System SaaS by MiraHub';
export const CHECKOUT_TTL_MS = 24 * 60 * 60_000;
export const CHECKOUT_TTL_MINUTES = 24 * 60;

export type CheckoutValidation =
  | {
      ok: true;
      planId: SubscriptionPlanId;
      planName: string;
      billing: BillingCycle;
      outlets: number;
      months: number;
      amount: number;
    }
  | { ok: false; error: string };

export function validateSubscriptionCheckout(body: unknown): CheckoutValidation {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const plan = planById(b.planId);
  if (!plan) {
    return { ok: false, error: 'Paket checkout wajib Starter, Growth, atau Bisnis.' };
  }
  const billing: BillingCycle = b.billing === 'yearly' ? 'yearly' : 'monthly';
  const outlets = clampOutlets(plan, b.outlets);
  return {
    ok: true,
    planId: plan.id,
    planName: plan.name,
    billing,
    outlets,
    months: billing === 'yearly' ? 12 : 1,
    amount: planPriceRp(plan, outlets, billing),
  };
}

/** Tambah bulan kalender (UTC), tanggal dijepit ke akhir bulan tujuan. */
export function addMonthsUtc(from: Date, months: number): Date {
  const d = new Date(from.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

/**
 * Masa berlaku sesudah order lunas: diperpanjang dari yang lebih
 * akhir antara sekarang dan sisa masa berjalan (sisa trial/paket
 * tidak hilang), sama seperti jalur bayar saldo token yang sudah ada.
 */
export function checkoutNewExpiry(
  currentExpiryIso: unknown,
  months: number,
  now = new Date(),
): string {
  const current = currentExpiryIso ? new Date(String(currentExpiryIso)) : null;
  const base = current && Number.isFinite(current.getTime()) && current > now ? current : now;
  return addMonthsUtc(base, months).toISOString();
}

/** Nomor order langganan yang tampil ke tenant. */
export function subscriptionOrderCode(orderId: string): string {
  return `SUB-${orderId.replace(/^subr_/, '').slice(0, 10).toUpperCase()}`;
}

// --- Token halaman bayar publik -----------------------------------------
// Bertanda tangan HMAC dari material server, kedaluwarsa tepat bersama
// QRIS order (1x24 jam). Hanya membuka order pada token itu, tanpa login.

function payTokenKey(material: string): Buffer {
  return createHmac('sha256', material)
    .update('chika-retail-subscription-pay-token-v1')
    .digest();
}

export function signSubscriptionPayToken(
  orderId: string,
  expiresAtMs: number,
  material: string,
): string {
  const payload = `${orderId}.${expiresAtMs}`;
  const sig = createHmac('sha256', payTokenKey(material)).update(payload).digest('base64url');
  return `${Buffer.from(payload, 'utf8').toString('base64url')}.${sig}`;
}

export function verifySubscriptionPayToken(
  token: string,
  material: string,
  nowMs = Date.now(),
): { orderId: string; expired: boolean } | null {
  if (!material) return null;
  try {
    const [payloadB64, sig] = String(token || '').split('.');
    if (!payloadB64 || !sig) return null;
    const payload = Buffer.from(payloadB64, 'base64url').toString('utf8');
    const expected = Buffer.from(
      createHmac('sha256', payTokenKey(material)).update(payload).digest('base64url'),
    );
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const idx = payload.lastIndexOf('.');
    if (idx <= 0) return null;
    const orderId = payload.slice(0, idx);
    const expMs = Number(payload.slice(idx + 1));
    if (!orderId || !Number.isFinite(expMs)) return null;
    return { orderId, expired: nowMs > expMs };
  } catch {
    return null;
  }
}

// --- Bingkai QRIS ---------------------------------------------------------

export interface QrisFrameData {
  /** Nama toko tenant (bukan merchant platform). */
  storeName: string;
  detailLabel: string;
  orderCode: string;
  amount: number;
  amountPayable: number;
  uniqueCode: number;
  /** Label kedaluwarsa, mis. "25 Desember 2026 pukul 15.14 WIB". */
  expiresLabel: string;
}

function esc(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fitText(text: string, maxChars: number, baseSize: number): { text: string; size: number } {
  const clean = String(text || '').trim();
  if (clean.length <= maxChars) return { text: clean, size: baseSize };
  const size = Math.max(22, Math.floor((baseSize * maxChars) / clean.length));
  const room = Math.floor((maxChars * baseSize) / size);
  return {
    text: clean.length > room ? `${clean.slice(0, Math.max(1, room - 1))}…` : clean,
    size,
  };
}

const idr = (n: number) => `Rp${Math.round(n).toLocaleString('id-ID')}`;

/**
 * SVG bingkai QRIS checkout langganan (900x1340): kop "Chika POS",
 * QR di atas putih, total bayar persis termasuk kode unik, masa
 * berlaku 1x24 jam, footer persis "System SaaS by MiraHub".
 * `qrSvg` adalah markup <svg> QR polos (sudah diposisikan pemanggil
 * di x=170 y=282 560x560) agar modul ini bebas dependensi React.
 */
export function qrisFrameSvg(d: QrisFrameData, qrSvg: string): string {
  const subtitle = fitText(d.detailLabel, 46, 30);
  const store = fitText(d.storeName || 'Toko kamu', 34, 34);
  const expiry = fitText(`Berlaku 1x24 jam s.d. ${d.expiresLabel}`, 46, 30);
  const text = (
    value: string,
    y: number,
    size: number,
    weight: number,
    fill: string,
  ) =>
    `<text x="450" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}">${esc(value)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1340" viewBox="0 0 900 1340">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1c1608"/>
      <stop offset="0.55" stop-color="#100d06"/>
      <stop offset="1" stop-color="#0b0903"/>
    </linearGradient>
  </defs>
  <rect width="900" height="1340" fill="url(#bg)"/>
  <rect x="18" y="18" width="864" height="1304" rx="44" fill="none" stroke="#f5c542" stroke-width="5"/>
  <rect x="34" y="34" width="832" height="1272" rx="34" fill="none" stroke="#4a3d16" stroke-width="2"/>
  <g font-family="Arial, Helvetica, sans-serif" text-anchor="middle">
    <rect x="380" y="64" width="140" height="52" rx="26" fill="#b8860b"/>
    ${text('QRIS', 100, 30, 700, '#ffffff')}
    ${text(PLATFORM_QRIS_KOP, 182, 54, 800, '#fff7e0')}
    ${text(subtitle.text, 228, subtitle.size, 400, '#d8c690')}
    <rect x="150" y="262" width="600" height="600" rx="36" fill="#ffffff"/>
    ${qrSvg}
    ${text('Total bayar persis', 940, 32, 400, '#d8c690')}
    ${text(idr(d.amountPayable), 1018, 84, 800, '#f5c542')}
    ${text(`${store.text} · ${d.orderCode}`, 1070, store.size, 400, '#fff7e0')}
    ${text(`harga paket ${idr(d.amount)} termasuk kode unik ${d.uniqueCode}`, 1114, 30, 400, '#d8c690')}
    ${text(expiry.text, 1212, expiry.size, 700, '#f5c542')}
    ${text(QRIS_FRAME_FOOTER, 1272, 26, 400, '#d8c690')}
  </g>
</svg>`;
}

export function qrisExpiresLabel(expiresAtMs: number): string {
  return (
    new Date(expiresAtMs).toLocaleString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Jakarta',
    }) + ' WIB'
  );
}
