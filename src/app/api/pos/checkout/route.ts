import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import { claimState, isActivePendingStatus, paidAmountOf } from '@/lib/pending-order';
import { defaultFeeSettings, type PendingOrder, type Transaction } from '@/lib/types';

// Checkout kasir di server.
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

    // Gabungkan baris produk yang sama.
    const cartByProduct = new Map<string, { quantity: number; notes: string }>();
    for (const raw of cart) {
      const item = raw as { productId?: unknown; quantity?: unknown; notes?: unknown };
      const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
      const quantity = item?.quantity;
      if (!productId || typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
        return NextResponse.json({ error: 'Item keranjang tidak sah.' }, { status: 400 });
      }
      const existing = cartByProduct.get(productId);
      if (existing) existing.quantity += quantity;
      else
        cartByProduct.set(productId, {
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

      const pendingQtyByProduct = new Map<string, number>();
      const pendingPriceByProduct = new Map<string, number>();
      if (pending) {
        for (const item of pending.items ?? []) {
          pendingQtyByProduct.set(
            item.productId,
            (pendingQtyByProduct.get(item.productId) ?? 0) + item.quantity,
          );
          pendingPriceByProduct.set(item.productId, item.price);
        }
      }

      const productIds = [...new Set([...cartByProduct.keys(), ...pendingQtyByProduct.keys()])];
      const productRefs = productIds.map((id) =>
        db.collection('stores').doc(storeId).collection('products').doc(id),
      );
      const productSnaps = await tx.getAll(...productRefs);
      const productsById = new Map<string, FirebaseFirestore.DocumentData>();
      productSnaps.forEach((snap, i) => {
        if (snap.exists) productsById.set(productIds[i], snap.data()!);
      });

      const custId = typeof customerId === 'string' && customerId ? customerId : null;
      const customerRef = custId
        ? db.collection('stores').doc(storeId).collection('customers').doc(custId)
        : null;
      const customerSnap = customerRef ? await tx.get(customerRef) : null;
      const customerData = customerSnap?.exists ? customerSnap.data()! : null;

      // Harga + stok.
      const items: Transaction['items'] = [];
      let subtotal = 0;
      for (const [productId, { quantity, notes }] of cartByProduct) {
        const product = productsById.get(productId);
        if (!product) throw new PendingOrderApiError('Ada produk yang tidak ditemukan di toko ini.');
        const price = pendingPriceByProduct.get(productId) ?? product.price;
        if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) {
          throw new PendingOrderApiError(`Harga produk "${product.name}" tidak sah.`);
        }
        const stock = typeof product.stock === 'number' ? product.stock : 0;
        const reserved = typeof product.reservedStock === 'number' ? product.reservedStock : 0;
        const reservedForThis = pending?.stockReserved
          ? Math.min(reserved, pendingQtyByProduct.get(productId) ?? 0)
          : 0;
        const availableForCart = stock - reserved + reservedForThis;
        if (quantity > availableForCart) {
          throw new PendingOrderApiError(
            `Stok tidak cukup untuk ${product.name}. Tersedia ${Math.max(0, availableForCart)} (di luar reservasi pesanan lain).`,
          );
        }
        items.push({
          productId,
          productName: typeof product.name === 'string' ? product.name : 'Produk',
          quantity,
          price,
          notes,
        });
        subtotal += price * quantity;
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

      // Tulis: stok fisik turun sejumlah keranjang; reservasi pending
      // dilepas penuh (termasuk item yang dikurangi kasir).
      for (const productId of productIds) {
        const product = productsById.get(productId);
        if (!product) continue;
        const cartQty = cartByProduct.get(productId)?.quantity ?? 0;
        const reserved = typeof product.reservedStock === 'number' ? product.reservedStock : 0;
        const release = pending?.stockReserved ? pendingQtyByProduct.get(productId) ?? 0 : 0;
        const update: Record<string, unknown> = {};
        if (cartQty > 0) update.stock = FieldValue.increment(-cartQty);
        if (release > 0) update.reservedStock = Math.max(0, reserved - release);
        if (Object.keys(update).length) {
          tx.update(
            db.collection('stores').doc(storeId).collection('products').doc(productId),
            update,
          );
        }
      }

      const counter = storeData.transactionCounter ?? 0;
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

      const downPaymentAmount = pending ? paidAmountOf(pending) : 0;
      const settlementAmount = Math.max(0, totalAmount - downPaymentAmount);

      const txRef = db.collection('stores').doc(storeId).collection('transactions').doc();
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
