import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import { claimState, isActivePendingStatus, paidAmountOf } from '@/lib/pending-order';
import { defaultFeeSettings, type PendingOrder, type Transaction } from '@/lib/types';
import { recordStockLedger, type StockLedgerGroup } from '@/lib/server/stock-ledger';
import { recordCashMovements, resolveShiftForMoneyInTx } from '@/lib/server/shift';
import { validateCashTender } from '@/lib/cashier';
import {
  applyStockDeltas,
  cartLineKey,
  resolveUnitPrice,
  sellableUnit,
  type MemberTier,
  type StockDelta,
} from '@/lib/pricing';

// Checkout kasir di server. Harga baris baru dihitung ulang dari
// database (grosir/member termurah, tidak ditumpuk); baris pending
// memakai harga snapshot per produk+varian. Diskon manual kasir
// diterapkan sekali atas subtotal sesudahnya.
//
// Alasan dipindah dari klien: (1) saldo token toko hanya boleh diubah
// server menurut rules, (2) pelunasan pending order harus atomik
// dengan pelepasan reservasi + status Selesai + cek klaim kasir,
// (3) harga dihitung ulang dari database (item pending memakai harga
// snapshot saat pesanan dibuat, sesuai total yang dijanjikan ke
// pelanggan). DP yang sudah diterima tidak dihitung ulang sebagai
// pendapatan: totalAmount tetap nilai penuh, DP dan sisa pelunasan
// dicatat terpisah; token dan poin dihitung sekali dari total.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = await req.json().catch(() => null);
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Data transaksi tidak sah.' }, { status: 400 });
    }
    const {
      storeId,
      cart,
      customerId,
      customerName,
      discountType,
      discountValue,
      pointsToRedeem,
      paymentMethod,
      pendingOrderId,
      cashReceived,
    } = payload as Record<string, unknown>;

    if (typeof storeId !== 'string' || !storeId.trim()) {
      return NextResponse.json({ error: 'Toko tidak sah.' }, { status: 400 });
    }
    const caller = await requireStoreCaller(req, storeId);
    if (paymentMethod !== 'Cash' && paymentMethod !== 'Card' && paymentMethod !== 'QRIS') {
      return NextResponse.json({ error: 'Metode pembayaran tidak sah.' }, { status: 400 });
    }
    if (!Array.isArray(cart) || cart.length === 0) {
      return NextResponse.json({ error: 'Keranjang kosong.' }, { status: 400 });
    }

    // Gabungkan baris unit jual yang sama (produk+varian).
    const cartByLine = new Map<
      string,
      { productId: string; variantId: string | null; quantity: number; notes: string }
    >();
    for (const raw of cart) {
      const item = raw as {
        productId?: unknown;
        variantId?: unknown;
        quantity?: unknown;
        notes?: unknown;
      };
      const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
      const variantId =
        typeof item?.variantId === 'string' && item.variantId.trim() ? item.variantId.trim() : null;
      const quantity = item?.quantity;
      if (!productId || typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
        return NextResponse.json({ error: 'Item keranjang tidak sah.' }, { status: 400 });
      }
      const key = cartLineKey(productId, variantId);
      const existing = cartByLine.get(key);
      if (existing) existing.quantity += quantity;
      else
        cartByLine.set(key, {
          productId,
          variantId,
          quantity,
          notes: typeof item.notes === 'string' ? item.notes.slice(0, 500) : '',
        });
    }

    const now = new Date();
    const transaction = await db.runTransaction(async (tx) => {
      const storeRef = db.collection('stores').doc(storeId);
      const storeSnap = await tx.get(storeRef);
      if (!storeSnap.exists) throw new PendingOrderApiError('Toko tidak ditemukan.', 404);
      const storeData = storeSnap.data() ?? {};

      // Shift kasir: terikat bila terbuka; wajib bila toko
      // menyalakan shiftSettings.requireShift.
      const shift = await resolveShiftForMoneyInTx(tx, db, { storeId, caller, storeData });

      const feeSnap = await tx.get(db.collection('appSettings').doc('transactionFees'));
      const feeSettings = { ...defaultFeeSettings, ...(feeSnap.data() ?? {}) };

      let pending: PendingOrder | null = null;
      let pendingRef = null as FirebaseFirestore.DocumentReference | null;
      if (typeof pendingOrderId === 'string' && pendingOrderId) {
        pendingRef = db.collection('pendingOrders').doc(pendingOrderId);
        const pendingSnap = await tx.get(pendingRef);
        if (!pendingSnap.exists) throw new PendingOrderApiError('Pesanan tertunda tidak ditemukan.', 404);
        pending = { id: pendingSnap.id, ...pendingSnap.data() } as PendingOrder;
        if (pending.storeId !== storeId) {
          throw new PendingOrderApiError('Pesanan ini milik toko lain.', 403);
        }
        if (!isActivePendingStatus(pending.status)) {
          throw new PendingOrderApiError(
            `Pesanan berstatus ${pending.status}, tidak bisa dilunasi lagi.`,
            409,
          );
        }
        if (claimState(pending, caller.uid, now) === 'other') {
          throw new PendingOrderApiError(
            `Pesanan sedang diproses ${pending.claimedByName ?? 'kasir lain'}.`,
            409,
          );
        }
      }

      const pendingQtyByLine = new Map<string, number>();
      const pendingItemByLine = new Map<string, PendingOrder['items'][number]>();
      if (pending) {
        for (const item of pending.items ?? []) {
          const key = cartLineKey(item.productId, item.variantId ?? null);
          pendingQtyByLine.set(key, (pendingQtyByLine.get(key) ?? 0) + item.quantity);
          pendingItemByLine.set(key, item);
        }
      }

      const productIds = [
        ...new Set([
          ...[...cartByLine.values()].map((line) => line.productId),
          ...(pending?.items ?? []).map((item) => item.productId),
        ]),
      ];
      const productRefs = productIds.map((id) =>
        db.collection('stores').doc(storeId).collection('products').doc(id),
      );
      const productSnaps = await tx.getAll(...productRefs);
      const productsById = new Map<string, FirebaseFirestore.DocumentData>();
      productSnaps.forEach((snap, i) => {
        if (snap.exists) productsById.set(productIds[i], snap.data()!);
      });

      const custId =
        typeof customerId === 'string' && customerId
          ? customerId
          : pending?.customer?.id
            ? pending.customer.id
            : null;
      const customerRef = custId
        ? db.collection('stores').doc(storeId).collection('customers').doc(custId)
        : null;
      const customerSnap = customerRef ? await tx.get(customerRef) : null;
      const customerData = customerSnap?.exists ? customerSnap.data()! : null;

      // Harga + stok per unit jual. Baris pending memakai harga
      // snapshot-nya; baris baru grosir/member termurah dari database
      // (tier member dari dokumen pelanggan terdaftar, bukan klien).
      const memberTier: MemberTier | null = customerData
        ? customerData.memberTier === 'Silver' || customerData.memberTier === 'Gold'
          ? customerData.memberTier
          : 'Bronze'
        : null;
      const items: Transaction['items'] = [];
      let subtotal = 0;
      for (const [key, line] of cartByLine) {
        const product = productsById.get(line.productId);
        if (!product) throw new PendingOrderApiError('Ada produk yang tidak ditemukan di toko ini.');
        const unit = sellableUnit(product, line.variantId);
        if (!unit) {
          throw new PendingOrderApiError(
            line.variantId
              ? `Varian produk "${product.name}" tidak ditemukan. Muat ulang kasir.`
              : `Produk "${product.name}" punya varian; pilih variannya dulu.`,
          );
        }
        const snapshot = pendingItemByLine.get(key);
        let price: number;
        let normalPrice: number;
        let priceSource: Transaction['items'][number]['priceSource'];
        if (snapshot) {
          price = snapshot.price;
          normalPrice = snapshot.normalPrice ?? snapshot.price;
          priceSource = 'snapshot';
        } else {
          const resolved = resolveUnitPrice({
            normalPrice: unit.price,
            wholesaleTiers: unit.wholesaleTiers,
            memberPrices: unit.memberPrices,
            quantity: line.quantity,
            memberTier,
          });
          price = resolved.price;
          normalPrice = resolved.normalPrice;
          priceSource = resolved.source;
        }
        if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
          throw new PendingOrderApiError(`Harga produk "${unit.displayName}" tidak sah.`);
        }
        const reservedForThis = pending?.stockReserved
          ? Math.min(unit.reservedStock, pendingQtyByLine.get(key) ?? 0)
          : 0;
        const availableForCart = unit.stock - unit.reservedStock + reservedForThis;
        if (line.quantity > availableForCart) {
          throw new PendingOrderApiError(
            `Stok tidak cukup untuk ${unit.displayName}. Tersedia ${Math.max(0, availableForCart)} (di luar reservasi pesanan lain).`,
          );
        }
        items.push({
          productId: line.productId,
          productName: unit.displayName,
          ...(unit.variantId
            ? { variantId: unit.variantId, variantName: unit.variantName ?? '' }
            : {}),
          ...(unit.sku ? { sku: unit.sku } : {}),
          quantity: line.quantity,
          price,
          normalPrice,
          priceSource,
          notes: line.notes,
        });
        subtotal += price * line.quantity;
      }

      const discountRaw = typeof discountValue === 'number' && Number.isFinite(discountValue) ? discountValue : 0;
      let discountAmount =
        discountType === 'nominal' ? discountRaw : (subtotal * discountRaw) / 100;
      discountAmount = Math.min(Math.max(0, Math.round(discountAmount)), subtotal);
      const afterDiscount = subtotal - discountAmount;
      const taxRate = storeData.financialSettings?.taxPercentage ?? 0;
      const serviceRate = storeData.financialSettings?.serviceFeePercentage ?? 0;
      const taxAmount = Math.round(afterDiscount * (taxRate / 100));
      const serviceFeeAmount = Math.round(afterDiscount * (serviceRate / 100));
      const totalAmount = Math.max(0, afterDiscount + taxAmount + serviceFeeAmount);

      // Uang diterima + kembalian tunai: terhadap sisa bayar saat
      // pelunasan pending (DP sudah diterima sebelumnya), terhadap
      // total penuh pada penjualan biasa.
      const downPaymentAmount = pending ? paidAmountOf(pending) : 0;
      const settlementAmount = Math.max(0, totalAmount - downPaymentAmount);
      const amountDueNow = pending ? settlementAmount : totalAmount;
      let tenderCashReceived: number | undefined;
      let tenderChangeAmount: number | undefined;
      if (paymentMethod === 'Cash') {
        const tender = validateCashTender(amountDueNow, cashReceived);
        if (!tender.ok) throw new PendingOrderApiError(tender.error);
        tenderCashReceived = tender.cashReceived;
        tenderChangeAmount = tender.changeAmount;
      }

      // Biaya token platform, sekali dari total penuh.
      const feeFromPercentage = totalAmount * feeSettings.feePercentage;
      const transactionFee =
        Math.min(Math.max(feeFromPercentage, feeSettings.minFeeRp), feeSettings.maxFeeRp) /
        feeSettings.tokenValueRp;
      const tokenBalance = storeData.pradanaTokenBalance ?? 0;
      if (tokenBalance < transactionFee) {
        throw new PendingOrderApiError(
          `Saldo token toko tidak cukup. Sisa ${tokenBalance.toFixed(2)}, dibutuhkan ${transactionFee.toFixed(2)}. Silakan top up.`,
        );
      }

      const rpPerPoint = storeData.pointEarningSettings?.rpPerPoint ?? 10000;
      const pointsEarned = customerData && rpPerPoint > 0 ? Math.floor(totalAmount / rpPerPoint) : 0;
      const redeemRaw =
        typeof pointsToRedeem === 'number' && Number.isFinite(pointsToRedeem) ? Math.floor(pointsToRedeem) : 0;
      const customerPoints = customerData?.loyaltyPoints ?? 0;
      if (redeemRaw < 0 || redeemRaw > customerPoints) {
        throw new PendingOrderApiError('Poin yang ditukar melebihi poin pelanggan.');
      }

      // Tulis: stok fisik turun sejumlah keranjang per unit jual;
      // reservasi pending dilepas penuh (termasuk item yang dikurangi
      // kasir). Agregat produk disinkronkan dari varian.
      const counter = storeData.transactionCounter ?? 0;
      const deltasByProduct = new Map<string, StockDelta[]>();
      const addDelta = (productId: string, delta: StockDelta) => {
        const deltas = deltasByProduct.get(productId) ?? [];
        deltas.push(delta);
        deltasByProduct.set(productId, deltas);
      };
      for (const line of cartByLine.values()) {
        addDelta(line.productId, { variantId: line.variantId, stockDelta: -line.quantity });
      }
      if (pending?.stockReserved) {
        for (const item of pending.items ?? []) {
          addDelta(item.productId, {
            variantId: item.variantId ?? null,
            reservedDelta: -item.quantity,
          });
        }
      }
      const txRef = db.collection('stores').doc(storeId).collection('transactions').doc();
      for (const [productId, deltas] of deltasByProduct) {
        const product = productsById.get(productId);
        if (!product) continue;
        tx.update(
          db.collection('stores').doc(storeId).collection('products').doc(productId),
          applyStockDeltas(product, deltas),
        );
        // Riwayat stok dalam transaksi yang sama: bagian pending
        // (stok + reservasi turun bersama) dibedakan dari penjualan
        // tambahan dan pelepasan sisa reservasi yang tidak diambil.
        const groups: StockLedgerGroup[] = [];
        const cartQtyByLine = new Map<string, number>();
        for (const line of cartByLine.values()) {
          if (line.productId === productId) {
            cartQtyByLine.set(cartLineKey(line.productId, line.variantId), line.quantity);
          }
        }
        if (pending) {
          const settleDeltas: StockDelta[] = [];
          const saleDeltas: StockDelta[] = [];
          const releaseDeltas: StockDelta[] = [];
          for (const line of cartByLine.values()) {
            if (line.productId !== productId) continue;
            const pendingQty = pendingQtyByLine.get(cartLineKey(line.productId, line.variantId)) ?? 0;
            const settleQty = Math.min(line.quantity, pendingQty);
            if (settleQty > 0) {
              settleDeltas.push({
                variantId: line.variantId,
                stockDelta: -settleQty,
                ...(pending.stockReserved ? { reservedDelta: -settleQty } : {}),
              });
            }
            if (line.quantity > settleQty) {
              saleDeltas.push({ variantId: line.variantId, stockDelta: -(line.quantity - settleQty) });
            }
          }
          if (pending.stockReserved) {
            const seenLines = new Set<string>();
            for (const item of pending.items ?? []) {
              if (item.productId !== productId) continue;
              const key = cartLineKey(item.productId, item.variantId ?? null);
              if (seenLines.has(key)) continue;
              seenLines.add(key);
              const leftover = (pendingQtyByLine.get(key) ?? 0) - (cartQtyByLine.get(key) ?? 0);
              if (leftover > 0) {
                releaseDeltas.push({ variantId: item.variantId ?? null, reservedDelta: -leftover });
              }
            }
          }
          if (settleDeltas.length) {
            groups.push({
              source: 'pelunasan-pending',
              reason: `Pelunasan ${pending.orderCode ?? 'pending order'} (nota #${counter + 1})`,
              deltas: settleDeltas,
            });
          }
          if (saleDeltas.length) {
            groups.push({ source: 'penjualan', reason: `Penjualan kasir nota #${counter + 1}`, deltas: saleDeltas });
          }
          if (releaseDeltas.length) {
            groups.push({
              source: 'pelepasan-reservasi',
              reason: `Sisa reservasi ${pending.orderCode ?? 'pending order'} tidak diambil saat pelunasan`,
              deltas: releaseDeltas,
            });
          }
        } else {
          groups.push({
            source: 'penjualan',
            reason: `Penjualan kasir nota #${counter + 1}`,
            deltas: deltas.filter((d) => (d.stockDelta ?? 0) !== 0),
          });
        }
        recordStockLedger(tx, db, {
          storeId,
          productId,
          productData: product,
          groups,
          actor: { uid: caller.uid, name: caller.name },
          refType: 'transaction',
          refId: txRef.id,
          at: now,
        });
      }

      const storeUpdate: Record<string, unknown> = {
        transactionCounter: FieldValue.increment(1),
        pradanaTokenBalance: FieldValue.increment(-transactionFee),
      };
      if (counter === 0) storeUpdate.firstTransactionDate = now.toISOString();
      tx.update(storeRef, storeUpdate);

      if (customerRef && customerData) {
        tx.update(customerRef, {
          loyaltyPoints: customerPoints + pointsEarned - redeemRaw,
        });
      }

      const transactionData: Transaction = {
        id: txRef.id,
        receiptNumber: counter + 1,
        storeId,
        customerId: custId ?? 'N/A',
        customerName:
          (typeof customerData?.name === 'string' && customerData.name) ||
          pending?.customer?.name ||
          (typeof customerName === 'string' && customerName.slice(0, 100)) ||
          'Guest',
        staffId: caller.uid,
        staffName: caller.name,
        ...(shift ? { shiftId: shift.id } : {}),
        ...(tenderCashReceived !== undefined
          ? { cashReceived: tenderCashReceived, changeAmount: tenderChangeAmount }
          : {}),
        createdAt: now.toISOString(),
        subtotal,
        discountAmount,
        taxAmount,
        serviceFeeAmount,
        totalAmount,
        paymentMethod,
        pointsEarned,
        pointsRedeemed: redeemRaw,
        items,
        status: 'Selesai Dibayar',
        ...(pending
          ? {
              pendingOrderId: pending.id,
              pendingOrderCode: pending.orderCode,
              downPaymentAmount,
              settlementAmount,
            }
          : {}),
      };
      tx.set(txRef, JSON.parse(JSON.stringify(transactionData)));

      if (pending && pendingRef) {
        const history = Array.isArray(pending.statusHistory) ? [...pending.statusHistory] : [];
        history.push({
          status: 'Selesai',
          at: now.toISOString(),
          byUid: caller.uid,
          byName: caller.name,
          note: `Dilunasi di kasir (nota #${counter + 1})`,
        });
        tx.update(pendingRef, {
          status: 'Selesai',
          stockReserved: false,
          claimedBy: null,
          claimedByName: null,
          claimedAt: null,
          completedTransactionId: txRef.id,
          statusHistory: history,
          updatedAt: now.toISOString(),
        });
      }

      recordCashMovements(tx, db, {
        storeId,
        caller,
        shift,
        movements: [
          {
            kind: pending ? 'pelunasan-pending' : 'penjualan',
            method: paymentMethod,
            amount: amountDueNow,
            refType: 'transaction',
            refId: txRef.id,
            note: pending
              ? `Pelunasan ${pending.orderCode ?? 'pending order'} nota #${counter + 1}`
              : `Penjualan kasir nota #${counter + 1}`,
          },
        ],
        at: now,
      });

      return transactionData;
    });

    return NextResponse.json({ success: true, transaction });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Checkout failed:', error);
    return NextResponse.json({ error: 'Checkout gagal. Coba lagi.' }, { status: 500 });
  }
}
