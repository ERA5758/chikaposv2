// Inti Follow Up Pesanan Cerdas Chika POS Retail — fungsi murni,
// aman diimpor klien + server, diuji di
// scripts/test-order-follow-up.mjs (26 Des 2026).
//
// Aturan pengirim WhatsApp follow-up: pesan ke pelanggan dikirim
// server-side lewat API MiraHub
// POST https://hub.era5758.biz.id/api/integrations/send-whatsapp
// memakai kredensial koneksi aplikasi toko itu sendiri, jadi
// pengirimnya nomor WhatsApp toko (tenant) yang terhubung di
// MiraHub — BUKAN nomor pusat platform dan bukan device gateway
// bersama. Bila toko belum terhubung/pairing, statusnya jelas
// "WhatsApp belum terhubung ke MiraHub" + tautan dashboard
// MiraHub; operator hanya bisa wa.me manual dari perangkatnya
// sendiri (berlabel manual).
//
// Tarif gabungan (keputusan pengguna 26 Des 2026): teks AI
// 0,1 + Panggil Suara server 0,15 = 0,25 Pradana Token
// (1 token = Rp1.000, setara Rp250) per follow-up lengkap,
// hanya sesudah owner/admin menyetujui tarif ini di Pengaturan
// toko (versi persetujuan 2; persetujuan tarif lama 0,1+0,1
// harus menyetujui ulang). Default MATI untuk toko lama.
// Cache/putar ulang dan fallback TTS lokal tidak dipotong.
// Kirim WhatsApp tidak dipotong token lokal: terhitung kuota
// WhatsApp MiraHub.

export const MIRAHUB_URL = 'https://hub.era5758.biz.id';
export const MIRAHUB_SEND_WHATSAPP_URL = `${MIRAHUB_URL}/api/integrations/send-whatsapp`;

/** Versi persetujuan tarif gabungan 0,25 token (teks 0,1 + suara 0,15). */
export const FOLLOW_UP_CONSENT_VERSION = 2;
/** Potongan teks AI yang benar-benar dibuat (Pradana Token). */
export const FOLLOW_UP_TEXT_TOKEN_COST = 0.1;
/** Potongan Panggil Suara server yang benar-benar dibuat. */
export const FOLLOW_UP_TTS_TOKEN_COST = 0.15;
/** Tarif gabungan teks + suara. */
export const FOLLOW_UP_TOKEN_COST_TOTAL = 0.25;
/** Nilai 1 Pradana Token (Rp) — keterangan UI saja. */
export const FOLLOW_UP_TOKEN_VALUE_RP = 1000;

export type FollowUpActionKind = 'text' | 'tts';

export function followUpTokenCost(kind: FollowUpActionKind): number {
  return kind === 'tts' ? FOLLOW_UP_TTS_TOKEN_COST : FOLLOW_UP_TEXT_TOKEN_COST;
}

/** Persetujuan berlaku hanya bila aktif DAN versi tarif sekarang. */
export function isFollowUpConsentCurrent(input: {
  enabled: boolean;
  consentVersion?: number;
}): boolean {
  return input.enabled && input.consentVersion === FOLLOW_UP_CONSENT_VERSION;
}

/** Pernah menyetujui tarif lama, belum menyetujui ulang tarif baru. */
export function needsFollowUpReconsent(input: {
  enabled: boolean;
  consentVersion?: number;
}): boolean {
  return input.enabled && input.consentVersion !== FOLLOW_UP_CONSENT_VERSION;
}

/**
 * Normalisasi nomor WhatsApp pelanggan ke format internasional
 * 628xx. Mengembalikan '' bila tidak ada/tidak masuk akal, supaya
 * pemanggil menampilkan status "nomor tidak ada" — bukan menebak
 * nomor dan bukan mengirim ke nomor salah.
 */
export function normalizeWhatsappPhone(raw: unknown): string {
  let cleaned = String(raw ?? '').replace(/\D/g, '');
  if (cleaned.startsWith('0')) cleaned = '62' + cleaned.slice(1);
  else if (cleaned.startsWith('8')) cleaned = '62' + cleaned;
  // Nomor Indonesia: 62 + 8xx, total 11–15 digit.
  if (!/^628\d{8,12}$/.test(cleaned)) return '';
  return cleaned;
}

/**
 * Kunci idempotensi kirim WhatsApp follow-up: unik per toko +
 * transaksi + jenis pesan, stabil antar percobaan ulang, sehingga
 * klik dobel/retry tidak mengirim dua kali (dijaga juga catatan
 * server orderFollowUpSends dan idempotensi MiraHub).
 */
export function followUpIdempotencyKey(params: {
  storeId: string;
  transactionId: string;
}): string {
  return `chikapos-retail:${params.storeId}:${params.transactionId}:order_follow_up`;
}

/** Status hasil kirim follow-up yang ditampilkan ke operator. */
export type FollowUpSendStatus =
  | 'sent'
  | 'already_sent'
  | 'not_connected'
  | 'not_paired'
  | 'quota_exceeded'
  | 'invalid_number'
  | 'no_phone'
  | 'unauthorized'
  | 'error';

export function followUpStatusMessage(status: FollowUpSendStatus): string {
  switch (status) {
    case 'sent':
      return 'WhatsApp terkirim dari nomor WhatsApp toko yang terhubung di MiraHub.';
    case 'already_sent':
      return 'Follow up WhatsApp untuk pesanan ini sudah pernah terkirim; tidak dikirim ulang.';
    case 'not_connected':
      return 'WhatsApp belum terhubung ke MiraHub untuk toko ini, jadi pesan otomatis tidak dikirim. Hubungkan nomor WhatsApp toko di MiraHub, atau kirim manual lewat tombol wa.me di bawah.';
    case 'not_paired':
      return 'WhatsApp belum terhubung ke MiraHub: nomor WhatsApp toko belum pairing. Buka MiraHub untuk menghubungkan nomor toko, lalu coba lagi.';
    case 'quota_exceeded':
      return 'Kuota WhatsApp paket bulan ini sudah habis. Top-up token atau upgrade paket, lalu coba lagi.';
    case 'invalid_number':
      return 'Nomor WhatsApp pelanggan tidak valid, pesan tidak dikirim.';
    case 'no_phone':
      return 'Nomor WhatsApp pelanggan tidak ada pada pesanan ini. Gunakan Panggil Suara atau wa.me manual bila nomor diketahui.';
    case 'unauthorized':
      return 'Kredensial koneksi MiraHub toko ditolak. Hubungkan ulang di MiraHub, lalu coba lagi.';
    default:
      return 'Pengiriman WhatsApp gagal. Coba lagi, atau kirim manual lewat tombol wa.me di bawah.';
  }
}

/** Petakan status respons API MiraHub ke status follow-up lokal. */
export function mapMiraHubSendStatus(raw: unknown): FollowUpSendStatus {
  switch (raw) {
    case 'sent':
      return 'sent';
    case 'not_paired':
      return 'not_paired';
    case 'quota_exceeded':
      return 'quota_exceeded';
    case 'invalid_number':
      return 'invalid_number';
    case 'unauthorized':
      return 'unauthorized';
    default:
      return 'error';
  }
}

// --- Persetujuan + potongan tarif gabungan 0,25 token ---

export type FollowUpChargeDecision =
  | { outcome: 'charge'; costTokens: number }
  | { outcome: 'free_cache'; costTokens: 0 }
  | { outcome: 'already_charged'; costTokens: 0 }
  | { outcome: 'consent_off'; costTokens: 0 }
  | { outcome: 'insufficient_balance'; costTokens: 0 };

/**
 * Keputusan potong satu aksi Follow Up Cerdas. Urutan penting:
 * cache/putar ulang selalu gratis; aksi yang sudah dipotong
 * (retry idempoten) tidak dipotong lagi; tanpa persetujuan
 * owner/admin aksi berbayar ditolak tanpa potong; saldo kurang
 * ditolak utuh (tidak ada potongan sebagian, saldo tidak
 * negatif).
 */
export function decideFollowUpCharge(input: {
  consentEnabled: boolean;
  consentVersion?: number;
  kind?: FollowUpActionKind;
  balanceTokens: number;
  alreadyCharged: boolean;
  cacheHit: boolean;
}): FollowUpChargeDecision {
  if (input.cacheHit) return { outcome: 'free_cache', costTokens: 0 };
  if (input.alreadyCharged) return { outcome: 'already_charged', costTokens: 0 };
  if (
    !isFollowUpConsentCurrent({
      enabled: input.consentEnabled,
      consentVersion: input.consentVersion,
    })
  ) {
    return { outcome: 'consent_off', costTokens: 0 };
  }
  const cost = followUpTokenCost(input.kind ?? 'text');
  const balance = Number.isFinite(input.balanceTokens) ? input.balanceTokens : 0;
  // Toleransi float kecil: saldo persis sebesar tarif harus cukup.
  if (balance + 1e-9 < cost) {
    return { outcome: 'insufficient_balance', costTokens: 0 };
  }
  return { outcome: 'charge', costTokens: cost };
}

export const FOLLOW_UP_CONSENT_OFF_MESSAGE =
  'Follow Up Cerdas belum disetujui untuk tarif sekarang. Owner/admin toko perlu menyalakan/menyetujui ulang dulu di Pengaturan (teks AI 0,1 + Panggil Suara 0,15 = gabungan 0,25 Pradana Token, cache/putar ulang gratis). WhatsApp manual wa.me, teks standar, dan suara perangkat tetap bisa dipakai gratis.';

export const FOLLOW_UP_INSUFFICIENT_MESSAGE =
  'Saldo Pradana Token tidak cukup untuk Follow Up Cerdas (teks AI 0,1 token, Panggil Suara 0,15 token). Top-up token dulu, lalu coba lagi.';

/** Teks cadangan gratis bila AI gagal (tidak dipotong token). */
export function fallbackFollowUpMessage(params: {
  customerName: string;
  storeName: string;
  currentTime: string;
}): string {
  const hour = parseInt(String(params.currentTime).split(':')[0], 10);
  const greeting =
    hour >= 5 && hour < 11
      ? 'Selamat Pagi'
      : hour >= 11 && hour < 15
        ? 'Selamat Siang'
        : hour >= 15 && hour < 19
          ? 'Selamat Sore'
          : 'Selamat Malam';
  return `*${greeting}, Kak ${params.customerName}!*\n\nPesanan Anda di *${params.storeName}* sudah siap diambil di kasir.\n\nSilakan segera diambil ya. Terima kasih!`;
}
