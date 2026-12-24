'use client';

import { auth } from './firebase';

// Payload QRIS statis milik platform untuk top-up token. Dokumen
// appSettings/qrisConfig TIDAK bisa dibaca klien toko langsung
// (rules menolaknya, di dalamnya ada Merchant ID GoPay); payload
// diambil lewat API terautentikasi yang hanya mengembalikan payload
// + nama merchant, tanpa Merchant ID.
export type PlatformQrisSettings = {
  payload: string;
  merchantName: string;
  /** True bila invoice QRIS top-up dibuat payment hub platform. */
  paymentHub: boolean;
};

export async function getPlatformQrisSettings(): Promise<PlatformQrisSettings | null> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return null;
    const res = await fetch('/api/platform-qris', {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data?.payload && !data?.paymentHub) return null;
    return {
      payload: data.payload || '',
      merchantName: data.merchantName || '',
      paymentHub: Boolean(data.paymentHub),
    };
  } catch (error) {
    console.error('Gagal memuat pengaturan QRIS platform:', error);
    return null;
  }
}
