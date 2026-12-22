import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import { applyStockDeltas, cartLineKey, type StockDelta } from '@/lib/pricing';
import { recordStockLedger } from '@/lib/server/stock-ledger';
import { recordCashMovements, resolveShiftForMoneyInTx } from '@/lib/server/shift';
import { returnedQtyByLine, type MoneyMethod, type SaleReturn } from '@/lib/cashier';
import { defaultFeeSettings, type Transaction } from '@/lib/types';

// Pembatalan/refund transaksi utuh di server. Transaksional dan
// idempoten: transaksi yang sudah 'Dibatalkan' ditolak. Bila
// sebagian item sudah diretur per item (koleksi returns), refund
// utuh hanya mengembalikan SISA qty/nilai/poin/token yang belum
// diretur — tidak dobel. Uang keluar tercatat di buku kas shift
// kasir pemroses (metode pembayaran asal; piutang terbayar sebagian
// dikembalikan sebesar yang sudah diterima).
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
    const now = new Date();

    const result = await db.runTransaction(async (tx) => {
      const storeRef = db.collection('stores').doc(storeId);
      const transRef = storeRef.collection('transactions').doc(transactionId);
      const [storeSnap, transSnap, feeSnap, returnsSnap] = await Promise.all([
        tx.get(storeRef),
        tx.get(transRef),
        tx.get(db.collection('appSettings').doc('transactionFees')),
        tx.get(storeRef.collection('returns').where('transactionId', '==', transactionId)),
      ]);
      if (!storeSnap.exists) throw new PendingOrderApiError('Toko tidak ditemukan.', 404);
      if (!transSnap.exists) throw new PendingOrderApiError('Transaksi tidak ditemukan.', 404);
      const transaction = transSnap.data() as Transaction;
      if (transaction.status === 'Dibatalkan') {
        throw new PendingOrderApiError('Transaksi ini sudah dibatalkan sebelumnya.', 409);
      }
      const previousReturns = returnsSnap.docs.map(
        (doc) => ({ id: doc.id, ...doc.data() }) as SaleReturn,
      );
      const alreadyReturned = returnedQtyByLine(previousReturns);
      const shift = await resolveShiftForMoneyInTx(tx, db, {
        storeId,
        caller,
        storeData: storeSnap.data() ?? {},
      });

      const deltasByProduct = new Map<string, StockDelta[]>();
      let remainingQty = 0;
      for (const item of transaction.items ?? []) {
        const key = cartLineKey(item.productId, item.variantId ?? null);
        const remaining = Math.max(0, item.quantity - (alreadyReturned.get(key) ?? 0));
        alreadyReturned.set(key, (alreadyReturned.get(key) ?? 0) + remaining);
        remainingQty += remaining;
        if (remaining === 0 || !item.productId || item.productId.startsWith('manual-')) continue;
        const deltas = deltasByProduct.get(item.productId) ?? [];
        deltas.push({ variantId: item.variantId ?? null, stockDelta: remaining });
        deltasByProduct.set(item.productId, deltas);
      }
      if (remainingQty === 0 && previousReturns.length > 0) {
        throw new PendingOrderApiError(
          'Semua item transaksi ini sudah diretur per item; tidak ada sisa untuk refund utuh.',
          409,
        );
      }
      const productIds = [...deltasByProduct.keys()];
      const productRefs = productIds.map((id) => storeRef.collection('products').doc(id));
      const productSnaps = productRefs.length ? await tx.getAll(...productRefs) : [];
      const customerRef =
        transaction.customerId && transaction.customerId !== 'N/A'
          ? storeRef.collection('customers').doc(transaction.customerId)
          : null;
      const customerSnap = customerRef ? await tx.get(customerRef) : null;
      const customerData = customerSnap?.exists ? customerSnap.data()! : null;

      const previousNetValue = previousReturns.reduce((sum, ret) => sum + (ret.netValue ?? 0), 0);
      const previousPointsReversed = previousReturns.reduce(
        (sum, ret) => sum + (ret.pointsReversed ?? 0),
        0,
      );
      const previousPointsRestored = previousReturns.reduce(
        (sum, ret) => sum + (ret.pointsRestored ?? 0),
        0,
      );
      const previousTokenAdjustment = previousReturns.reduce(
        (sum, ret) => sum + (ret.tokenAdjustment ?? 0),
        0,
      );
      const moneyPaid =
        transaction.paymentMethod === 'Belum Dibayar'
          ? Math.min(transaction.totalAmount ?? 0, transaction.paidAmount ?? 0)
          : (transaction.totalAmount ?? 0);
      const moneyBack = Math.max(0, Math.round(moneyPaid - previousNetValue));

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
          at: now,
        });
      });

      if (customerRef && customerData) {
        const restoreLeft = Math.max(0, (transaction.pointsRedeemed ?? 0) - previousPointsRestored);
        const reverseLeft = Math.max(0, (transaction.pointsEarned ?? 0) - previousPointsReversed);
        const available = (customerData.loyaltyPoints ?? 0) + restoreLeft;
        const pointsDelta = restoreLeft - Math.min(reverseLeft, available);
        if (pointsDelta !== 0) {
          tx.update(customerRef, {
            loyaltyPoints: Math.max(0, (customerData.loyaltyPoints ?? 0) + pointsDelta),
          });
        }
      }

      const feeSettings = { ...defaultFeeSettings, ...(feeSnap.data() ?? {}) };
      const tokenFee =
        Math.min(
          Math.max((transaction.totalAmount ?? 0) * feeSettings.feePercentage, feeSettings.minFeeRp),
          feeSettings.maxFeeRp,
        ) / feeSettings.tokenValueRp;
      const tokenBack = Math.max(0, tokenFee - previousTokenAdjustment);
      if (tokenBack !== 0) {
        tx.update(storeRef, { pradanaTokenBalance: FieldValue.increment(tokenBack) });
      }
      tx.update(transRef, { status: 'Dibatalkan' });

      const refundMethod: MoneyMethod | null =
        transaction.paymentMethod === 'Cash' ||
        transaction.paymentMethod === 'Card' ||
        transaction.paymentMethod === 'QRIS' ||
        transaction.paymentMethod === 'Transfer'
          ? transaction.paymentMethod
          : transaction.payments?.length
            ? transaction.payments[transaction.payments.length - 1].method
            : null;
      if (refundMethod && moneyBack > 0) {
        recordCashMovements(tx, db, {
          storeId,
          caller,
          shift,
          movements: [
            {
              kind: 'refund-penuh',
              method: refundMethod,
              amount: -moneyBack,
              refType: 'transaction',
              refId: transactionId,
              note: `Refund utuh nota #${transaction.receiptNumber ?? '-'}`,
            },
          ],
          at: now,
        });
      }
      return { moneyBack, tokenBack };
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Refund failed:', error);
    return NextResponse.json({ error: 'Gagal membatalkan transaksi. Coba lagi.' }, { status: 500 });
  }
}
