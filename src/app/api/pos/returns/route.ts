import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import {
  applyStockDeltas,
  cartLineKey,
  resolveUnitPrice,
  sellableUnit,
  type MemberTier,
  type StockDelta,
} from '@/lib/pricing';
import { recordStockLedger, type StockLedgerGroup } from '@/lib/server/stock-ledger';
import { recordCashMovements, resolveShiftForMoneyInTx } from '@/lib/server/shift';
import {
  MONEY_METHODS,
  proportionalPointsToken,
  proportionalReturnValue,
  returnQtyProblems,
  returnSettlement,
  returnedQtyByLine,
  validateCashTender,
  type ExchangeItem,
  type MoneyMethod,
  type ReturnCondition,
  type ReturnItem,
  type SaleReturn,
} from '@/lib/cashier';
import { defaultFeeSettings, type Transaction } from '@/lib/types';

// Retur per item dari transaksi lama (termasuk hasil pelunasan
// pending): pilih item + qty + kondisi (kembali ke stok / rusak),
// pengembalian uang (tunai/transfer/QRIS/kartu — tidak ada saldo
// toko, jadi tidak ada metode "saldo") atau tukar barang dengan
// selisih bayar/kembali. Nilai retur proporsional terhadap diskon/
// pajak/layanan transaksi asal; poin + token disesuaikan
// proporsional terhadap nilai neto (lihat src/lib/cashier.ts).
// Qty tidak bisa melebihi qty beli dikurangi retur sebelumnya:
// dokumen retur sebelumnya dibaca di transaksi yang sama, dan
// requestId klien membuat pengiriman ulang idempoten (anti dobel).
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Data retur tidak sah.' }, { status: 400 });
    }
    const storeId = typeof payload.storeId === 'string' ? payload.storeId.trim() : '';
    const transactionId =
      typeof payload.transactionId === 'string' ? payload.transactionId.trim() : '';
    if (!storeId || !transactionId) {
      return NextResponse.json({ error: 'Data retur tidak lengkap.' }, { status: 400 });
    }
    const mode = payload.mode === 'tukar' ? 'tukar' : payload.mode === 'refund' ? 'refund' : null;
    if (!mode) return NextResponse.json({ error: 'Mode retur tidak sah.' }, { status: 400 });
    const reason = typeof payload.reason === 'string' ? payload.reason.trim().slice(0, 500) : '';
    if (reason.length < 3) {
      return NextResponse.json({ error: 'Alasan retur wajib diisi.' }, { status: 400 });
    }
    const method =
      typeof payload.method === 'string' && (MONEY_METHODS as string[]).includes(payload.method)
        ? (payload.method as MoneyMethod)
        : null;
    if (!method) {
      return NextResponse.json({ error: 'Metode pengembalian tidak sah.' }, { status: 400 });
    }
    const requestId =
      typeof payload.requestId === 'string'
        ? payload.requestId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
        : '';

    type RequestedItem = {
      productId: string;
      variantId: string | null;
      quantity: number;
      condition: ReturnCondition;
    };
    const requested: RequestedItem[] = [];
    if (!Array.isArray(payload.items) || payload.items.length === 0) {
      return NextResponse.json({ error: 'Pilih minimal satu item retur.' }, { status: 400 });
    }
    for (const raw of payload.items) {
      const item = raw as Record<string, unknown>;
      const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
      const variantId =
        typeof item?.variantId === 'string' && item.variantId.trim() ? item.variantId.trim() : null;
      const quantity = item?.quantity;
      const condition: ReturnCondition =
        item?.condition === 'rusak' ? 'rusak' : 'kembali-ke-stok';
      if (!productId || typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
        return NextResponse.json({ error: 'Item retur tidak sah.' }, { status: 400 });
      }
      requested.push({ productId, variantId, quantity, condition });
    }

    type RequestedExchange = { productId: string; variantId: string | null; quantity: number };
    const requestedExchange: RequestedExchange[] = [];
    if (mode === 'tukar') {
      if (!Array.isArray(payload.exchangeItems) || payload.exchangeItems.length === 0) {
        return NextResponse.json(
          { error: 'Mode tukar barang wajib memilih barang pengganti.' },
          { status: 400 },
        );
      }
      for (const raw of payload.exchangeItems) {
        const item = raw as Record<string, unknown>;
        const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
        const variantId =
          typeof item?.variantId === 'string' && item.variantId.trim()
            ? item.variantId.trim()
            : null;
        const quantity = item?.quantity;
        if (
          !productId ||
          typeof quantity !== 'number' ||
          !Number.isInteger(quantity) ||
          quantity < 1
        ) {
          return NextResponse.json({ error: 'Barang pengganti tidak sah.' }, { status: 400 });
        }
        const key = cartLineKey(productId, variantId);
        const existing = requestedExchange.find(
          (line) => cartLineKey(line.productId, line.variantId) === key,
        );
        if (existing) existing.quantity += quantity;
        else requestedExchange.push({ productId, variantId, quantity });
      }
    }

    const caller = await requireStoreCaller(req, storeId);
    const now = new Date();

    const result = await db.runTransaction(async (tx) => {
      const storeRef = db.collection('stores').doc(storeId);
      const transRef = storeRef.collection('transactions').doc(transactionId);
      const returnsRef = storeRef.collection('returns');
      const returnRef = requestId ? returnsRef.doc(`ret-${requestId}`) : returnsRef.doc();
      const [storeSnap, transSnap, feeSnap, previousSnap, existingReturnSnap] =
        await Promise.all([
          tx.get(storeRef),
          tx.get(transRef),
          tx.get(db.collection('appSettings').doc('transactionFees')),
          tx.get(returnsRef.where('transactionId', '==', transactionId)),
          requestId ? tx.get(returnRef) : Promise.resolve(null),
        ]);
      if (!storeSnap.exists) throw new PendingOrderApiError('Toko tidak ditemukan.', 404);
      if (!transSnap.exists) throw new PendingOrderApiError('Transaksi tidak ditemukan.', 404);
      if (existingReturnSnap?.exists) {
        const existing = { id: existingReturnSnap.id, ...existingReturnSnap.data() } as SaleReturn;
        if (existing.transactionId !== transactionId) {
          throw new PendingOrderApiError('requestId sudah dipakai retur lain.', 409);
        }
        return { saleReturn: existing, duplicate: true };
      }
      const storeData = storeSnap.data() ?? {};
      const transaction = transSnap.data() as Transaction;
      if (transaction.status === 'Dibatalkan') {
        throw new PendingOrderApiError(
          'Transaksi ini sudah dibatalkan/refund utuh, tidak bisa diretur lagi.',
          409,
        );
      }
      if (transaction.paymentMethod === 'Belum Dibayar') {
        throw new PendingOrderApiError(
          'Transaksi belum dibayar (piutang). Lunasi dulu atau refund utuh, baru retur per item.',
          409,
        );
      }

      const previousReturns = previousSnap.docs.map(
        (doc) => ({ id: doc.id, ...doc.data() }) as SaleReturn,
      );
      const problems = returnQtyProblems(
        transaction.items ?? [],
        previousReturns,
        requested.map((item) => ({
          productId: item.productId,
          variantId: item.variantId ?? undefined,
          quantity: item.quantity,
        })),
      );
      if (problems.length > 0) throw new PendingOrderApiError(problems[0].message, 409);

      const shift = await resolveShiftForMoneyInTx(tx, db, { storeId, caller, storeData });

      const productIds = [
        ...new Set([
          ...requested.map((item) => item.productId),
          ...requestedExchange.map((item) => item.productId),
        ]),
      ].filter((id) => !id.startsWith('manual-'));
      const productRefs = productIds.map((id) => storeRef.collection('products').doc(id));
      const productSnaps = productRefs.length ? await tx.getAll(...productRefs) : [];
      const productsById = new Map<string, FirebaseFirestore.DocumentData>();
      productSnaps.forEach((snap, i) => {
        if (snap.exists) productsById.set(productIds[i], snap.data()!);
      });

      const customerRef =
        transaction.customerId && transaction.customerId !== 'N/A'
          ? storeRef.collection('customers').doc(transaction.customerId)
          : null;
      const customerSnap = customerRef ? await tx.get(customerRef) : null;
      const customerData = customerSnap?.exists ? customerSnap.data()! : null;
      const memberTier: MemberTier | null = customerData
        ? customerData.memberTier === 'Silver' || customerData.memberTier === 'Gold'
          ? customerData.memberTier
          : 'Bronze'
        : null;

      // Baris asal per unit jual (harga yang benar-benar dibayar).
      const boughtByKey = new Map<string, Transaction['items'][number] & { quantity: number }>();
      for (const item of transaction.items ?? []) {
        const key = cartLineKey(item.productId, item.variantId ?? null);
        const row = boughtByKey.get(key);
        if (row) row.quantity += item.quantity;
        else boughtByKey.set(key, { ...item });
      }

      const returnItems: ReturnItem[] = [];
      let grossValue = 0;
      const restockByLine = new Map<string, number>();
      for (const item of requested) {
        const key = cartLineKey(item.productId, item.variantId);
        const bought = boughtByKey.get(key)!;
        grossValue += bought.price * item.quantity;
        const product = productsById.get(item.productId);
        const unit = product ? sellableUnit(product, item.variantId) : null;
        const stockRestocked = item.condition === 'kembali-ke-stok' && !!unit;
        if (stockRestocked) {
          restockByLine.set(key, (restockByLine.get(key) ?? 0) + item.quantity);
        }
        returnItems.push({
          productId: item.productId,
          productName: bought.productName,
          ...(bought.variantId
            ? { variantId: bought.variantId, variantName: bought.variantName ?? '' }
            : {}),
          ...(bought.sku ? { sku: bought.sku } : {}),
          quantity: item.quantity,
          price: bought.price,
          condition: item.condition,
          stockRestocked,
        });
      }

      const exchangeItems: ExchangeItem[] = [];
      let exchangeValue = 0;
      for (const item of requestedExchange) {
        const product = productsById.get(item.productId);
        if (!product) {
          throw new PendingOrderApiError('Barang pengganti tidak ditemukan di toko ini.', 404);
        }
        const unit = sellableUnit(product, item.variantId);
        if (!unit) {
          throw new PendingOrderApiError(
            item.variantId
              ? `Varian barang pengganti "${product.name}" tidak ditemukan.`
              : `Barang pengganti "${product.name}" punya varian; pilih variannya.`,
          );
        }
        const key = cartLineKey(item.productId, item.variantId);
        const available = unit.available + (restockByLine.get(key) ?? 0);
        if (item.quantity > available) {
          throw new PendingOrderApiError(
            `Stok barang pengganti ${unit.displayName} tidak cukup. Tersedia ${available}.`,
            409,
          );
        }
        const resolved = resolveUnitPrice({
          normalPrice: unit.price,
          wholesaleTiers: unit.wholesaleTiers,
          memberPrices: unit.memberPrices,
          quantity: item.quantity,
          memberTier,
        });
        exchangeValue += resolved.price * item.quantity;
        exchangeItems.push({
          productId: item.productId,
          productName: unit.displayName,
          ...(unit.variantId
            ? { variantId: unit.variantId, variantName: unit.variantName ?? '' }
            : {}),
          ...(unit.sku ? { sku: unit.sku } : {}),
          quantity: item.quantity,
          price: resolved.price,
          normalPrice: resolved.normalPrice,
          priceSource: resolved.source,
        });
      }

      const alreadyReturned = returnedQtyByLine(previousReturns);
      const requestedByKey = new Map<string, number>();
      for (const item of requested) {
        const key = cartLineKey(item.productId, item.variantId);
        requestedByKey.set(key, (requestedByKey.get(key) ?? 0) + item.quantity);
      }
      const completesAllItems = [...boughtByKey.entries()].every(
        ([key, line]) =>
          (alreadyReturned.get(key) ?? 0) + (requestedByKey.get(key) ?? 0) >= line.quantity,
      );
      const previousReturnValue = previousReturns.reduce(
        (sum, ret) => sum + (ret.returnValue ?? 0),
        0,
      );
      const returnValue = proportionalReturnValue({
        transactionSubtotal: transaction.subtotal ?? 0,
        transactionTotal: transaction.totalAmount ?? 0,
        grossValue,
        previousReturnValue,
        completesAllItems,
      });
      const netValue = returnValue - exchangeValue;
      const settlement = returnSettlement({ mode, returnValue, exchangeValue, method });
      if (settlement.direction === 'masuk' && method === 'Cash') {
        const tender = validateCashTender(settlement.amount, payload.cashReceived);
        if (!tender.ok) throw new PendingOrderApiError(tender.error);
        settlement.cashReceived = tender.cashReceived;
        settlement.changeAmount = tender.changeAmount;
      }

      const feeSettings = { ...defaultFeeSettings, ...(feeSnap.data() ?? {}) };
      const tokenFee =
        Math.min(
          Math.max(
            (transaction.totalAmount ?? 0) * feeSettings.feePercentage,
            feeSettings.minFeeRp,
          ),
          feeSettings.maxFeeRp,
        ) / feeSettings.tokenValueRp;
      const adjustment = proportionalPointsToken({
        transactionTotal: transaction.totalAmount ?? 0,
        pointsEarned: customerData ? (transaction.pointsEarned ?? 0) : 0,
        pointsRedeemed: customerData ? (transaction.pointsRedeemed ?? 0) : 0,
        tokenFee,
        previousNetValue: previousReturns.reduce((sum, ret) => sum + (ret.netValue ?? 0), 0),
        netValue,
        previousPointsReversed: previousReturns.reduce(
          (sum, ret) => sum + (ret.pointsReversed ?? 0) + (ret.pointsShortfall ?? 0),
          0,
        ),
        previousPointsRestored: previousReturns.reduce(
          (sum, ret) => sum + (ret.pointsRestored ?? 0),
          0,
        ),
        previousTokenAdjustment: previousReturns.reduce(
          (sum, ret) => sum + (ret.tokenAdjustment ?? 0),
          0,
        ),
        customerPoints: customerData?.loyaltyPoints ?? 0,
      });
      if (adjustment.tokenAdjustment < 0) {
        const tokenBalance = storeData.pradanaTokenBalance ?? 0;
        if (tokenBalance < -adjustment.tokenAdjustment) {
          throw new PendingOrderApiError(
            `Saldo token toko tidak cukup untuk tukar tambah ini. Sisa ${tokenBalance.toFixed(2)}, dibutuhkan ${(-adjustment.tokenAdjustment).toFixed(2)}. Silakan top up.`,
            409,
          );
        }
      }

      // --- Tulis ---
      const deltasByProduct = new Map<string, StockDelta[]>();
      const groupsByProduct = new Map<string, StockLedgerGroup[]>();
      const addDelta = (productId: string, delta: StockDelta) => {
        const deltas = deltasByProduct.get(productId) ?? [];
        deltas.push(delta);
        deltasByProduct.set(productId, deltas);
      };
      const addGroupDelta = (
        productId: string,
        source: 'retur' | 'tukar-barang',
        reasonText: string,
        delta: StockDelta,
      ) => {
        const groups = groupsByProduct.get(productId) ?? [];
        let group = groups.find((g) => g.source === source);
        if (!group) {
          group = { source, reason: reasonText, deltas: [] };
          groups.push(group);
          groupsByProduct.set(productId, groups);
        }
        group.deltas.push(delta);
      };
      for (const item of returnItems) {
        if (!item.stockRestocked) continue;
        const delta: StockDelta = {
          variantId: item.variantId ?? null,
          stockDelta: item.quantity,
        };
        addDelta(item.productId, delta);
        addGroupDelta(
          item.productId,
          'retur',
          `Retur nota #${transaction.receiptNumber ?? '-'}: ${reason}`,
          delta,
        );
      }
      for (const item of exchangeItems) {
        const delta: StockDelta = {
          variantId: item.variantId ?? null,
          stockDelta: -item.quantity,
        };
        addDelta(item.productId, delta);
        addGroupDelta(
          item.productId,
          'tukar-barang',
          `Barang pengganti retur nota #${transaction.receiptNumber ?? '-'}`,
          delta,
        );
      }
      for (const [productId, deltas] of deltasByProduct) {
        const product = productsById.get(productId);
        if (!product) continue;
        tx.update(
          storeRef.collection('products').doc(productId),
          applyStockDeltas(product, deltas),
        );
        recordStockLedger(tx, db, {
          storeId,
          productId,
          productData: product,
          groups: groupsByProduct.get(productId) ?? [],
          actor: { uid: caller.uid, name: caller.name },
          refType: 'return',
          refId: returnRef.id,
          at: now,
        });
      }

      if (customerRef && customerData) {
        const pointsDelta = adjustment.pointsRestored - adjustment.pointsReversed;
        if (pointsDelta !== 0) {
          tx.update(customerRef, {
            loyaltyPoints: Math.max(0, (customerData.loyaltyPoints ?? 0) + pointsDelta),
          });
        }
      }
      if (adjustment.tokenAdjustment !== 0) {
        tx.update(storeRef, {
          pradanaTokenBalance: FieldValue.increment(adjustment.tokenAdjustment),
        });
      }

      const saleReturn: SaleReturn = {
        id: returnRef.id,
        transactionId,
        receiptNumber: transaction.receiptNumber,
        ...(transaction.customerId && transaction.customerId !== 'N/A'
          ? { customerId: transaction.customerId }
          : {}),
        customerName: transaction.customerName,
        mode,
        items: returnItems,
        exchangeItems,
        returnValue,
        exchangeValue,
        netValue,
        settlement,
        pointsReversed: adjustment.pointsReversed,
        pointsRestored: adjustment.pointsRestored,
        pointsShortfall: adjustment.pointsShortfall,
        tokenAdjustment: adjustment.tokenAdjustment,
        reason,
        ...(shift ? { shiftId: shift.id } : {}),
        createdByUid: caller.uid,
        createdByName: caller.name,
        createdAt: now.toISOString(),
      };
      tx.set(returnRef, JSON.parse(JSON.stringify(saleReturn)));

      tx.update(transRef, {
        returnedAmount: previousReturnValue + returnValue,
        returnCount: previousReturns.length + 1,
        lastReturnAt: now.toISOString(),
        fullyReturned: completesAllItems,
      });

      if (settlement.direction !== 'nihil' && settlement.method) {
        recordCashMovements(tx, db, {
          storeId,
          caller,
          shift,
          movements: [
            {
              kind: mode === 'tukar' ? 'tukar-tambah' : 'retur',
              method: settlement.method,
              amount:
                settlement.direction === 'keluar' ? -settlement.amount : settlement.amount,
              refType: 'return',
              refId: returnRef.id,
              note: `Retur nota #${transaction.receiptNumber ?? '-'}: ${reason}`,
            },
          ],
          at: now,
        });
      }

      return { saleReturn, duplicate: false };
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Return failed:', error);
    return NextResponse.json({ error: 'Retur gagal. Coba lagi.' }, { status: 500 });
  }
}
