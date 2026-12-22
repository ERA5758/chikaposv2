import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import { recordCashMovements, resolveShiftForMoneyInTx } from '@/lib/server/shift';
import {
  MONEY_METHODS,
  transactionPaidAmount,
  validateCashTender,
  validatePiutangPayment,
  type MoneyMethod,
  type TransactionPayment,
} from '@/lib/cashier';
import type { Transaction } from '@/lib/types';

// Pembayaran piutang pelanggan (transaksi 'Belum Dibayar') di server:
// boleh sebagian, sisa tercatat, lunas mengubah status + metode.
// Sebelumnya klien menulis langsung status/metode tanpa jejak uang;
// sekarang transaksional, terikat shift, dan tunai mencatat uang
// diterima + kembalian.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Data pembayaran tidak sah.' }, { status: 400 });
    }
    const storeId = typeof payload.storeId === 'string' ? payload.storeId.trim() : '';
    const transactionId =
      typeof payload.transactionId === 'string' ? payload.transactionId.trim() : '';
    const method =
      typeof payload.paymentMethod === 'string' &&
      (MONEY_METHODS as string[]).includes(payload.paymentMethod)
        ? (payload.paymentMethod as MoneyMethod)
        : null;
    if (!storeId || !transactionId || !method) {
      return NextResponse.json({ error: 'Data pembayaran tidak lengkap.' }, { status: 400 });
    }
    const caller = await requireStoreCaller(req, storeId);
    const now = new Date();

    const result = await db.runTransaction(async (tx) => {
      const storeRef = db.collection('stores').doc(storeId);
      const transRef = storeRef.collection('transactions').doc(transactionId);
      const [storeSnap, transSnap] = await Promise.all([tx.get(storeRef), tx.get(transRef)]);
      if (!storeSnap.exists) throw new PendingOrderApiError('Toko tidak ditemukan.', 404);
      if (!transSnap.exists) throw new PendingOrderApiError('Transaksi tidak ditemukan.', 404);
      const transaction = transSnap.data() as Transaction;
      if (transaction.status === 'Dibatalkan') {
        throw new PendingOrderApiError('Transaksi ini sudah dibatalkan.', 409);
      }
      if (transaction.paymentMethod !== 'Belum Dibayar') {
        throw new PendingOrderApiError('Transaksi ini sudah dibayar.', 409);
      }
      const check = validatePiutangPayment(
        { totalAmount: transaction.totalAmount ?? 0, payments: transaction.payments },
        payload.amount,
      );
      if (!check.ok) throw new PendingOrderApiError(check.error, 409);

      const shift = await resolveShiftForMoneyInTx(tx, db, {
        storeId,
        caller,
        storeData: storeSnap.data() ?? {},
      });

      let cashReceived: number | undefined;
      let changeAmount: number | undefined;
      if (method === 'Cash') {
        const tender = validateCashTender(check.amount, payload.cashReceived);
        if (!tender.ok) throw new PendingOrderApiError(tender.error);
        cashReceived = tender.cashReceived;
        changeAmount = tender.changeAmount;
      }

      const payment: TransactionPayment = {
        amount: check.amount,
        method,
        at: now.toISOString(),
        byUid: caller.uid,
        byName: caller.name,
        ...(shift ? { shiftId: shift.id } : {}),
        ...(cashReceived !== undefined ? { cashReceived, changeAmount } : {}),
      };
      const payments = [...(transaction.payments ?? []), payment];
      const paidAmount = transactionPaidAmount(payments);
      const patch: Record<string, unknown> = { payments, paidAmount };
      if (check.settled) {
        patch.status = 'Selesai Dibayar';
        // Metode transaksi = metode pelunasan terakhir; rincian
        // pembayaran sebagian ada di payments[].
        patch.paymentMethod = method;
        if (cashReceived !== undefined) {
          patch.cashReceived = cashReceived;
          patch.changeAmount = changeAmount;
        }
        if (shift) patch.shiftId = shift.id;
      }
      tx.update(transRef, JSON.parse(JSON.stringify(patch)));
      recordCashMovements(tx, db, {
        storeId,
        caller,
        shift,
        movements: [
          {
            kind: 'pembayaran-piutang',
            method,
            amount: check.amount,
            refType: 'transaction',
            refId: transactionId,
            note: `Piutang nota #${transaction.receiptNumber ?? '-'}${check.settled ? ' (lunas)' : ` (sisa Rp ${check.remainingAfter.toLocaleString('id-ID')})`}`,
          },
        ],
        at: now,
      });
      return {
        amount: check.amount,
        paidAmount,
        remainingAmount: check.remainingAfter,
        settled: check.settled,
        changeAmount: changeAmount ?? 0,
      };
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Pay transaction failed:', error);
    return NextResponse.json({ error: 'Pembayaran gagal. Coba lagi.' }, { status: 500 });
  }
}
