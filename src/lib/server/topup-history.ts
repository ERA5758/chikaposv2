// Sinkron riwayat top-up ke subkoleksi toko (server saja).
//
// Pengganti Cloud Function onTopUpRequestCreate/onTopUpRequestUpdate
// (26 Des 2026, tanpa Blaze): pengajuan root `topUpRequests/{id}`
// disalin ke `stores/{storeId}/topUpRequests/{id}` — dokumen yang
// dibaca dialog riwayat top-up dashboard toko — oleh jalur API
// Next.js sendiri, dalam transaksi yang sama dengan penulisan root:
//
// - pengajuan dibuat: POST /api/top-up (jalur payment hub + legacy),
// - disetujui/ditolak/lunas: decideTopUp (superadmin, verifikasi
//   mutasi otomatis, webhook payment hub lewat approveHubPaidTopUp).
//
// Idempoten: id dokumen riwayat = id pengajuan root dan penulisannya
// merge, jadi pengulangan (retry webhook/polling, decide ulang yang
// dijawab 409) menulis dokumen yang sama, bukan duplikat, dan
// sekaligus memperbaiki riwayat yang hilang/basi (pengajuan lama
// yang sinkron function-nya gagal). Isolasi antar-toko: storeId
// selalu diambil dari dokumen pengajuan itu sendiri, tidak pernah
// dari masukan pemanggil. Helper ini tidak menyentuh saldo/kuota:
// kredit token hanya di decideTopUp, tepat satu kali.

import type { Firestore, Transaction } from 'firebase-admin/firestore';

export function topUpHistoryRef(db: Firestore, storeId: string, requestId: string) {
  return db.collection('stores').doc(storeId).collection('topUpRequests').doc(requestId);
}

/**
 * Tulis riwayat toko di dalam transaksi pemanggil. Mengembalikan
 * false (tanpa menulis apa pun) bila data pengajuan tidak punya
 * storeId — sama seperti function lama yang melewati pengajuan
 * tanpa storeId.
 */
export function syncTopUpHistoryInTx(
  tx: Transaction,
  db: Firestore,
  requestId: string,
  requestData: Record<string, unknown>,
): boolean {
  const storeId = typeof requestData.storeId === 'string' ? requestData.storeId : '';
  if (!storeId || !requestId) return false;
  tx.set(topUpHistoryRef(db, storeId, requestId), requestData, { merge: true });
  return true;
}

/** Versi non-transaksi untuk perbaikan riwayat pengajuan lama. */
export async function syncTopUpHistory(
  db: Firestore,
  requestId: string,
  requestData: Record<string, unknown>,
): Promise<boolean> {
  const storeId = typeof requestData.storeId === 'string' ? requestData.storeId : '';
  if (!storeId || !requestId) return false;
  await topUpHistoryRef(db, storeId, requestId).set(requestData, { merge: true });
  return true;
}
