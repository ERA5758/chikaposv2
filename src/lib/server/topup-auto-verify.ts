import type { Firestore } from 'firebase-admin/firestore';
import { mutationMatchesTopUp } from '@/lib/gopay-mutation';
import { fetchGopayMutationsThrottled } from '@/lib/server/gopay-merchant';
import { decideTopUp } from '@/lib/server/topup-approval';

// Verifikasi otomatis top-up QRIS dari mutasi GoPay Merchant.
// Hanya pengajuan pending metode QRIS dalam 7 hari terakhir yang
// dicocokkan, berdasarkan nominal unik persis + jendela waktu.

export interface AutoVerifySummary {
  checked: number;
  approved: { requestId: string; storeName: string; totalAmount: number }[];
  throttled: boolean;
  error?: string;
}

export async function autoVerifyQrisTopUps(
  db: Firestore,
  options: { storeId?: string } = {},
): Promise<AutoVerifySummary> {
  const sinceMs = Date.now() - 7 * 24 * 60 * 60_000;
  let query = db
    .collection('topUpRequests')
    .where('status', '==', 'pending')
    .where('paymentMethod', '==', 'qris');
  if (options.storeId) query = query.where('storeId', '==', options.storeId);
  const snap = await query.get();
  const pending = snap.docs
    .map((doc) => ({ id: doc.id, ...(doc.data() as any) }))
    // Pengajuan payment hub platform diverifikasi hub (webhook +
    // polling status hub), bukan poller legacy ini, supaya satu
    // pembayaran tidak diproses dua poller.
    .filter((r) => !r.hubInvoiceId)
    .filter((r) => Date.parse(r.requestedAt) >= sinceMs);

  if (pending.length === 0) {
    return { checked: 0, approved: [], throttled: false };
  }

  let mutations;
  try {
    mutations = await fetchGopayMutationsThrottled(db, sinceMs);
  } catch (error) {
    return { checked: pending.length, approved: [], throttled: false, error: (error as Error).message };
  }
  if (mutations === null) {
    return { checked: pending.length, approved: [], throttled: true };
  }

  const approved: AutoVerifySummary['approved'] = [];
  const usedMutationIds = new Set<string>();
  // Pengajuan tertua didahulukan bila nominal sama.
  pending.sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)));

  for (const request of pending) {
    const mutation = mutations.find(
      (m) =>
        !usedMutationIds.has(m.id) &&
        mutationMatchesTopUp(m, {
          totalAmount: request.totalAmount,
          requestedAtMs: Date.parse(request.requestedAt),
        }),
    );
    if (!mutation) continue;
    const result = await decideTopUp(db, request.id, 'approve', 'auto-gopay', {
      mutationId: mutation.id,
    });
    if (result.status === 200) {
      usedMutationIds.add(mutation.id);
      approved.push({
        requestId: request.id,
        storeName: request.storeName,
        totalAmount: request.totalAmount,
      });
    }
  }

  return { checked: pending.length, approved, throttled: false };
}
