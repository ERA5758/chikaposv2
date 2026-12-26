// Inti notifikasi WhatsApp nomor toko Chika POS Retail — fungsi
// murni, aman diimpor klien + server, diuji di
// scripts/test-store-whatsapp.mjs (26 Des 2026).
//
// Aturan pengirim (audit 26 Des 2026): notifikasi server-side yang
// berkaitan dengan satu toko (pesanan siap ke pelanggan, pengajuan
// + hasil top-up ke owner toko, ringkasan harian ke admin toko)
// dikirim dari nomor WhatsApp toko itu sendiri yang terhubung di
// MiraHub lewat POST /api/integrations/send-whatsapp memakai API
// key koneksi aplikasi toko — BUKAN nomor pusat platform dan bukan
// device gateway bersama. Kuota terhitung kuota WhatsApp MiraHub
// toko sekali; tidak ada potongan kuota/token lokal tambahan.
//
// Belum terhubung/pairing -> status gagal jelas, MiraHub tidak
// dipanggil, tidak ada kuota terpotong, dan tidak ada pengiriman
// cadangan dari nomor mana pun. wa.me manual dari perangkat
// operator tetap tersedia berlabel manual.
//
// Pengecualian nomor pusat (disengaja, lihat pemanggilnya):
// notifikasi ke grup admin platform dan selamat datang owner yang
// baru mendaftar (belum punya nomor toko terhubung).

import {
  MIRAHUB_SEND_WHATSAPP_URL,
  MIRAHUB_URL,
  mapMiraHubSendStatus,
  normalizeWhatsappPhone,
  type FollowUpSendStatus,
} from './order-follow-up-core.ts';

export { MIRAHUB_SEND_WHATSAPP_URL, MIRAHUB_URL, normalizeWhatsappPhone };

export type StoreWhatsappKind =
  | 'pending_order_ready'
  | 'order_ready_notification'
  | 'topup_submitted'
  | 'topup_decided'
  | 'daily_sales_summary';

export type StoreWhatsappStatus = FollowUpSendStatus | 'in_progress';

/**
 * Kunci idempotensi per peristiwa: unik per toko + jenis +
 * peristiwa, stabil antar percobaan ulang, sehingga retry/klik
 * dobel tidak mengirim dua kali (dijaga juga catatan server
 * storeWhatsappSends dan idempotensi MiraHub). Toko lain dengan
 * peristiwa sama selalu kunci berbeda (isolasi antar-toko).
 */
export function storeWhatsappIdempotencyKey(params: {
  storeId: string;
  kind: StoreWhatsappKind;
  eventId: string;
}): string {
  return `chikapos-retail:${params.storeId}:${params.eventId}:${params.kind}`;
}

export function storeWhatsappStatusMessage(status: StoreWhatsappStatus): string {
  switch (status) {
    case 'sent':
      return 'WhatsApp terkirim dari nomor WhatsApp toko yang terhubung di MiraHub.';
    case 'already_sent':
      return 'Notifikasi WhatsApp untuk peristiwa ini sudah pernah terkirim; tidak dikirim ulang.';
    case 'in_progress':
      return 'Notifikasi WhatsApp sedang dikirim, tunggu sebentar.';
    case 'not_connected':
      return 'WhatsApp belum terhubung ke MiraHub untuk toko ini, jadi notifikasi otomatis tidak dikirim. Hubungkan nomor WhatsApp toko di MiraHub, atau kirim manual lewat tombol wa.me.';
    case 'not_paired':
      return 'WhatsApp belum terhubung ke MiraHub: nomor WhatsApp toko belum pairing. Buka MiraHub untuk menghubungkan nomor toko, lalu coba lagi.';
    case 'quota_exceeded':
      return 'Kuota WhatsApp paket bulan ini sudah habis. Top-up token atau upgrade paket, lalu coba lagi.';
    case 'invalid_number':
      return 'Nomor WhatsApp penerima tidak valid, notifikasi tidak dikirim.';
    case 'no_phone':
      return 'Nomor WhatsApp penerima tidak ada, notifikasi tidak dikirim.';
    case 'unauthorized':
      return 'Kredensial koneksi MiraHub toko ditolak. Hubungkan ulang di MiraHub, lalu coba lagi.';
    default:
      return 'Pengiriman WhatsApp gagal. Coba lagi, atau kirim manual lewat tombol wa.me.';
  }
}

/** Petakan status respons API MiraHub (sama dengan Follow Up). */
export function mapStoreWhatsappStatus(raw: unknown): FollowUpSendStatus {
  return mapMiraHubSendStatus(raw);
}
