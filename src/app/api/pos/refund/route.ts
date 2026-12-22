import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import { applyStockDeltas, type StockDelta } from '@/lib/pricing';
import { recordStockLedger } from '@/lib/server/stock-ledger';
import { defaultFeeSettings, type Transaction } from '@/lib/types';

// Pembatalan/refund transaksi di server (sebelumnya transaksi klien
// yang mengembalikan stok/token/poin — tidak aman dan tidak sadar
// varian). Transaksional dan idempoten: transaksi yang sudah
// 'Dibatalkan' ditolak, jadi stok/token tidak bisa kembali dua kali.
// Stok kembali ke unit jualnya (varian/produk); produk yang sudah
// dihapus dilewati. Pending order asal pelunasan tidak dibuka lagi
// (perilaku lama); DP yang sudah diterima urusan toko dengan pelanggan.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Data refund tidak sah.' }, { status: 400 });
    }
    const storeId = typeof payload.storeId === 'string' ? payload.storeId.trim() : '';
    const transactionId =
      typeof payload.transactionId === 'string' ? payload.transactionId.trim() : '';
    if (!storeId || !transactionId) {
      return NextResponse.json({ error: 'Data refund tidak lengkap.' }, { status: 400 });
    }
    const caller = await requireStoreCaller(req, storeId);

    await db.runTransaction(async (tx) => {
      const storeRef = db.collection('stores').doc(storeId);
      const transRef = storeRef.collection('transactions').doc(transactionId);
      const [storeSnap, transSnap, feeSnap] = await Promise.all([
        tx.get(storeRef),
        tx.get(transRef),
        tx.get(db.collection('appSettings').doc('transactionFees')),
      ]);
      if (!storeSnap.exists) throw new PendingOrderApiError('Toko tidak ditemukan.', 404);
      if (!transSnap.exists) throw new PendingOrderApiError('Transaksi tidak ditemukan.', 404);
      const transaction = transSnap.data() as Transaction;
      if (transaction.status === 'Dibatalkan') {
        throw new PendingOrderApiError('Transaksi ini sudah dibatalkan sebelumnya.', 409);
      }

      const deltasByProduct = new Map<string, StockDelta[]>();
      for (const item of transaction.items ?? []) {
        if (!item.productId || item.productId.startsWith('manual-')) continue;
        const deltas = deltasByProduct.get(item.productId) ?? [];
        deltas.push({ variantId: item.variantId ?? null, stockDelta: item.quantity });
        deltasByProduct.set(item.productId, deltas);
      }
      const productIds = [...deltasByProduct.keys()];
      const productRefs = productIds.map((id) => storeRef.collection('products').doc(id));
      const productSnaps = productRefs.length ? await tx.getAll(...productRefs) : [];

      const customerRef =
        transaction.customerId && transaction.customerId !== 'N/A'
          ? storeRef.collection('customers').doc(transaction.customerId)
          : null;
      const customerSnap = customerRef ? await tx.get(customerRef) : null;

      productSnaps.forEach((snap, i) => {
        if (!snap.exists) return;
        const deltas = deltasByProduct.get(productIds[i])!;
        tx.update(productRefs[i], applyStockDeltas(snap.data() ?? {}, deltas));
        recordStockLedger(tx, db, {
          storeId,
          productId: productIds[i],
          productData: snap.data() ?? {},
          groups: [
            {
              source: 'refund',
              reason: `Refund/batal transaksi nota #${transaction.receiptNumber ?? '-'}`,
              deltas,
            },
          ],
          actor: { uid: caller.uid, name: caller.name },
          refType: 'transaction',
          refId: transactionId,
        });
      });

      if (customerRef && customerSnap?.exists) {
        const pointsToRevert =
          (transaction.pointsRedeemed ?? 0) - (transaction.pointsEarned ?? 0);
        if (pointsToRevert !== 0) {
          tx.update(customerRef, { loyaltyPoints: FieldValue.increment(pointsToRevert) });
        }
      }

      const feeSettings = { ...defaultFeeSettings, ...(feeSnap.data() ?? {}) };
      const feeFromPercentage = transaction.totalAmount * feeSettings.feePercentage;
      const feeToRefund =
        Math.min(Math.max(feeFromPercentage, feeSettings.minFeeRp), feeSettings.maxFeeRp) /
        feeSettings.tokenValueRp;
      tx.update(storeRef, { pradanaTokenBalance: FieldValue.increment(feeToRefund) });
      tx.update(transRef, { status: 'Dibatalkan' });
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Refund failed:', error);
    return NextResponse.json({ error: 'Gagal membatalkan transaksi. Coba lagi.' }, { status: 500 });
  }
}
