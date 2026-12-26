// Ringkasan penjualan harian ke admin toko retail (server saja).
//
// 26 Des 2026 dimigrasikan dari Cloud Function
// sendDailySalesSummary (gateway nomor pusat) ke sini: tiap toko
// dikirimi dari nomor WhatsApp toko itu sendiri lewat MiraHub
// (sendStoreWhatsapp), idempoten per toko+tanggal+admin. Toko
// belum terhubung/pairing tidak dikirimi dari nomor pusat dan
// kuotanya tidak terpotong; status gagal tercatat di
// storeWhatsappSends. Pengaturan notificationSettings.
// dailySummaryEnabled=false tetap dihormati. Hanya toko retail
// (storeType kosong = toko lama retail, pola yang sama dengan
// provisioning/follow-up); toko produk lain diringkas aplikasinya
// sendiri.

import type { Firestore } from 'firebase-admin/firestore';
import { sendStoreWhatsapp } from './store-whatsapp.ts';

export interface DailySummaryResult {
  stores: number;
  sent: number;
  alreadySent: number;
  notConnected: number;
  skipped: number;
  failed: number;
  date: string;
}

/** Tanggal kemarin di Asia/Jakarta (YYYY-MM-DD) + rentang ISO-nya. */
export function yesterdayJakarta(now = new Date()): {
  date: string;
  startIso: string;
  endIso: string;
  label: string;
} {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value || 0);
  // Tengah malam Jakarta hari ini = 17.00 UTC kemarin.
  const todayStartUtc = Date.UTC(get('year'), get('month') - 1, get('day')) - 7 * 3600_000;
  const start = new Date(todayStartUtc - 24 * 3600_000);
  const end = new Date(todayStartUtc - 1);
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(start);
  const label = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(start);
  return { date, startIso: start.toISOString(), endIso: end.toISOString(), label };
}

export async function sendDailySalesSummaries(
  db: Firestore,
  now = new Date(),
): Promise<DailySummaryResult> {
  const { date, startIso, endIso, label } = yesterdayJakarta(now);
  const result: DailySummaryResult = {
    stores: 0,
    sent: 0,
    alreadySent: 0,
    notConnected: 0,
    skipped: 0,
    failed: 0,
    date,
  };
  const storesSnap = await db.collection('stores').limit(500).get();
  for (const storeDoc of storesSnap.docs) {
    const store = storeDoc.data() as Record<string, any>;
    if (store.storeType && store.storeType !== 'retail') continue;
    result.stores += 1;
    if (store.notificationSettings?.dailySummaryEnabled === false) {
      result.skipped += 1;
      continue;
    }
    const adminUids: string[] = Array.isArray(store.adminUids)
      ? store.adminUids.filter((uid: unknown) => typeof uid === 'string')
      : [];
    if (adminUids.length === 0) {
      result.skipped += 1;
      continue;
    }
    const txSnap = await db
      .collectionGroup('transactions')
      .where('storeId', '==', storeDoc.id)
      .where('createdAt', '>=', startIso)
      .where('createdAt', '<=', endIso)
      .get();
    let totalRevenue = 0;
    txSnap.forEach((txDoc) => {
      totalRevenue += Number(txDoc.data().totalAmount) || 0;
    });
    for (const uid of adminUids) {
      const adminDoc = await db.collection('users').doc(uid).get();
      const admin = adminDoc.exists ? (adminDoc.data() as Record<string, any>) : null;
      if (!admin?.whatsapp) {
        result.skipped += 1;
        continue;
      }
      const message =
        `*Ringkasan Harian Chika POS*\n*${store.name || 'Toko'}* - ${label}\n\n` +
        `Halo *${admin.name || 'Admin'}*, berikut adalah ringkasan penjualan Anda kemarin:\n` +
        `- *Total Omset*: Rp ${totalRevenue.toLocaleString('id-ID')}\n` +
        `- *Jumlah Transaksi*: ${txSnap.size}\n\n` +
        `Terus pantau dan optimalkan performa penjualan Anda melalui dasbor Chika. Semangat selalu! 💪\n\n` +
        `_Apabila tidak berkenan, fitur ini dapat dinonaktifkan di menu Pengaturan._`;
      const wa = await sendStoreWhatsapp(db, {
        storeId: storeDoc.id,
        to: admin.whatsapp,
        message,
        kind: 'daily_sales_summary',
        eventId: `${date}:${uid}`,
      });
      if (wa.status === 'sent') result.sent += 1;
      else if (wa.status === 'already_sent') result.alreadySent += 1;
      else if (wa.status === 'not_connected' || wa.status === 'not_paired')
        result.notConnected += 1;
      else result.failed += 1;
    }
  }
  return result;
}
