import type { Firestore } from 'firebase-admin/firestore';
import { getHubInvoice, paymentHubConfig, type HubInvoice } from '@/lib/server/payment-hub';
import { decideTopUp } from '@/lib/server/topup-approval';
import { syncTopUpHistory } from './topup-history.ts';

// Verifikasi top-up QRIS retail yang invoicenya dibuat payment hub platform.
// Pelunasan dikreditkan lewat decideTopUp yang sama dengan jalur
// legacy/manual, dengan klaim mutasi `hub:<invoice_id>` sehingga
// webhook hub dan polling dialog/cron tidak bisa mengkredit dua
// kali. Nominal hub wajib sama persis dengan totalAmount pengajuan.

export async function approveHubPaidTopUp(
  db: Firestore,
  requestId: string,
  hubInvoice: HubInvoice,
): Promise<{ status: string; error?: string }> {
  const requestDoc = await db.collection('topUpRequests').doc(requestId).get();
  if (!requestDoc.exists) return { status: 'not-found', error: 'Pengajuan tidak ditemukan.' };
  const request = requestDoc.data() as any;
  if (request.status !== 'pending') {
    // Webhook/polling berulang sesudah lunas: tidak mengkredit
    // lagi, tetapi riwayat toko disinkronkan dari root (idempoten,
    // memperbaiki riwayat hilang/basi tanpa Cloud Function).
    await syncTopUpHistory(db, requestId, request).catch(() => false);
    return { status: request.status };
  }
  if (hubInvoice.status !== 'paid') return { status: 'pending' };
  if (hubInvoice.external_id !== requestId || hubInvoice.amount_payable !== request.totalAmount) {
    return {
      status: 'pending',
      error: 'Nominal invoice payment hub tidak cocok dengan pengajuan; tidak dikreditkan.',
    };
  }
  const result = await decideTopUp(db, requestId, 'approve', 'payment-hub', {
    mutationId: `hub:${hubInvoice.invoice_id}`,
  });
  if (result.status === 200) return { status: result.newStatus || 'disetujui' };
  // 409 = sudah diproses jalur lain (webhook/polling bersamaan).
  const fresh = await db.collection('topUpRequests').doc(requestId).get();
  return { status: fresh.data()?.status || 'pending', error: result.error };
}

export async function checkHubTopUp(
  db: Firestore,
  requestId: string,
  hubInvoiceId: string,
): Promise<{ status: string; error?: string }> {
  const config = paymentHubConfig();
  if (!config) return { status: 'pending', error: 'Payment hub tidak terkonfigurasi.' };
  try {
    const hubInvoice = await getHubInvoice(config, hubInvoiceId);
    return approveHubPaidTopUp(db, requestId, hubInvoice);
  } catch (error) {
    return { status: 'pending', error: (error as Error).message };
  }
}

/** Untuk cron: cek semua pengajuan hub yang masih pending. */
export async function checkPendingHubTopUps(db: Firestore) {
  const config = paymentHubConfig();
  if (!config) return { checked: 0, approved: 0 };
  const snap = await db
    .collection('topUpRequests')
    .where('status', '==', 'pending')
    .where('paymentMethod', '==', 'qris')
    .get();
  const hubRequests = snap.docs.filter((d) => d.data()?.hubInvoiceId);
  let approved = 0;
  for (const doc of hubRequests) {
    const result = await checkHubTopUp(db, doc.id, doc.data().hubInvoiceId);
    if (result.status === 'disetujui' || result.status === 'completed') approved += 1;
  }
  return { checked: hubRequests.length, approved };
}
