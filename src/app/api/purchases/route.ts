import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import { recordStockLedger } from '@/lib/server/stock-ledger';
import { productVariants, sellableUnit } from '@/lib/pricing';
import {
  aggregateVariantCost,
  purchaseDebt,
  validatePurchasePayment,
  weightedAverageCost,
  type PurchaseItem,
  type PurchasePayment,
  type PurchasePaymentMethod,
} from '@/lib/stock';

// Pembelian + hutang supplier retail lewat server (admin saja).
//
// Alur: buat pesanan pembelian (status 'dipesan', stok belum
// berubah) -> terima barang ('diterima': stok naik transaksional,
// harga modal rata-rata tertimbang per unit jual, riwayat stok
// sumber 'pembelian'), atau langsung terima saat dibuat
// (receiveNow). Pembayaran dicatat sebagian demi sebagian
// (nominal/metode/waktu/petugas); sisa hutang dan status lunas
// selalu dihitung server dari total - pembayaran, tidak dipercaya
// dari klien. Pesanan yang belum diterima bisa dibatalkan bila
// belum ada pembayaran; barang yang sudah diterima tidak bisa
// dibatalkan di sini (retur pembelian belum ada).
//
// Koleksi stores/{storeId}/purchases; rules: anggota toko membaca,
// tulis hanya server.

type Payload = Record<string, unknown>;

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isIntAtLeast(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= min;
}

function fail(message: string, status = 400): never {
  throw new PendingOrderApiError(message, status);
}

const PAYMENT_METHODS: PurchasePaymentMethod[] = ['Cash', 'Transfer', 'QRIS', 'Card'];
const MAX_PURCHASE_ITEMS = 200;

type ParsedItem = { productId: string; variantId: string; quantity: number; unitCost: number };

function parseItems(raw: unknown): ParsedItem[] {
  if (!Array.isArray(raw) || raw.length === 0) fail('Item pembelian kosong.');
  if (raw.length > MAX_PURCHASE_ITEMS) fail(`Item pembelian maksimal ${MAX_PURCHASE_ITEMS}.`);
  const byUnit = new Map<string, ParsedItem>();
  for (const entry of raw) {
    const item = (entry ?? {}) as Record<string, unknown>;
    const productId = str(item.productId, 128);
    const variantId = str(item.variantId, 64);
    if (!productId) fail('Ada item pembelian tanpa produk.');
    if (!isIntAtLeast(item.quantity, 1)) fail('Qty pembelian harus bilangan bulat ≥ 1.');
    if (!isIntAtLeast(item.unitCost, 0)) fail('Harga beli harus bilangan bulat ≥ 0.');
    const key = `${productId}::${variantId}`;
    const existing = byUnit.get(key);
    if (existing) {
      // Unit sama dua baris harga beda: gabung dengan rata-rata
      // tertimbang agar total tetap sama persis.
      const totalQty = existing.quantity + item.quantity;
      const totalCost = existing.quantity * existing.unitCost + item.quantity * item.unitCost;
      existing.unitCost = Math.round(totalCost / totalQty);
      existing.quantity = totalQty;
    } else {
      byUnit.set(key, { productId, variantId, quantity: item.quantity, unitCost: item.unitCost });
    }
  }
  return [...byUnit.values()];
}

export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = (await req.json().catch(() => null)) as Payload | null;
    if (!payload || typeof payload !== 'object') fail('Data pembelian tidak sah.');
    const storeId = str(payload.storeId, 128);
    const action = str(payload.action, 32);
    if (!storeId) fail('Toko tidak sah.');
    const caller = await requireStoreCaller(req, storeId);
    if (caller.role !== 'admin' && !caller.isSuperAdmin) {
      fail('Hanya admin yang boleh mengelola pembelian.', 403);
    }
    const storeRef = db.collection('stores').doc(storeId);
    const purchasesRef = storeRef.collection('purchases');
    const now = new Date();

    /**
     * Terima barang di dalam transaksi pemanggil: stok naik, modal
     * rata-rata tertimbang per unit jual, ledger 'pembelian'.
     * Semua dokumen produk harus sudah dibaca pemanggil? Tidak —
     * helper ini membaca sendiri, jadi panggil sebelum menulis apa
     * pun di transaksi yang sama.
     */
    async function receiveInTx(
      tx: FirebaseFirestore.Transaction,
      purchaseId: string,
      supplierName: string,
      items: PurchaseItem[],
    ) {
      const productIds = [...new Set(items.map((i) => i.productId))];
      const refs = productIds.map((id) => storeRef.collection('products').doc(id));
      const snaps = await tx.getAll(...refs);
      const productsById = new Map<string, Record<string, unknown>>();
      snaps.forEach((snap, i) => {
        if (snap.exists) productsById.set(productIds[i], snap.data() ?? {});
      });
      const itemsByProduct = new Map<string, PurchaseItem[]>();
      for (const item of items) {
        const list = itemsByProduct.get(item.productId) ?? [];
        list.push(item);
        itemsByProduct.set(item.productId, list);
      }
      for (const [productId, productItems] of itemsByProduct) {
        const product = productsById.get(productId);
        if (!product) fail('Ada produk pembelian yang sudah tidak ada.', 409);
        const variants = productVariants(product!);
        const patch: Record<string, unknown> = {};
        if (variants.length > 0) {
          const itemByVariant = new Map(productItems.map((i) => [i.variantId ?? '', i]));
          const nextVariants = variants.map((variant) => {
            const item = itemByVariant.get(variant.id);
            if (!item) return variant;
            return {
              ...variant,
              stock: variant.stock + item.quantity,
              costPrice: weightedAverageCost(
                variant.stock,
                variant.costPrice ?? 0,
                item.quantity,
                item.unitCost,
              ),
            };
          });
          patch.variants = nextVariants;
          patch.stock = nextVariants.reduce((sum, v) => sum + v.stock, 0);
          patch.reservedStock = nextVariants.reduce((sum, v) => sum + (v.reservedStock ?? 0), 0);
          const aggregate = aggregateVariantCost(nextVariants);
          if (aggregate > 0) patch.costPrice = aggregate;
        } else {
          const item = productItems[0];
          const stockBefore = typeof product!.stock === 'number' ? product!.stock : 0;
          patch.stock = stockBefore + item.quantity;
          patch.costPrice = weightedAverageCost(
            stockBefore,
            typeof product!.costPrice === 'number' ? product!.costPrice : 0,
            item.quantity,
            item.unitCost,
          );
        }
        tx.update(storeRef.collection('products').doc(productId), patch);
        recordStockLedger(tx, db, {
          storeId,
          productId,
          productData: product!,
          groups: [
            {
              source: 'pembelian',
              reason: `Terima barang dari ${supplierName}`,
              deltas: productItems.map((item) => ({
                variantId: item.variantId ?? null,
                stockDelta: item.quantity,
              })),
            },
          ],
          actor: { uid: caller.uid, name: caller.name },
          refType: 'purchase',
          refId: purchaseId,
          at: now,
        });
      }
    }

    if (action === 'create') {
      const supplierId = str(payload.supplierId, 128);
      if (!supplierId) fail('Supplier wajib dipilih.');
      const parsedItems = parseItems(payload.items);
      const receiveNow = payload.receiveNow === true;
      const note = str(payload.note, 1000);
      const invoiceNumber = str(payload.invoiceNumber, 100);
      const dueDateRaw = str(payload.dueDate, 10);
      const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(dueDateRaw) ? dueDateRaw : '';
      // Pembayaran awal opsional (mis. DP / langsung lunas).
      const initialPayment = payload.initialPayment as Record<string, unknown> | undefined;
      const purchaseRef = purchasesRef.doc();

      const created = await db.runTransaction(async (tx) => {
        const supplierSnap = await tx.get(storeRef.collection('suppliers').doc(supplierId));
        if (!supplierSnap.exists) fail('Supplier tidak ditemukan.', 404);
        const supplierName =
          typeof supplierSnap.data()?.name === 'string' ? supplierSnap.data()!.name : 'Supplier';

        const productIds = [...new Set(parsedItems.map((i) => i.productId))];
        const refs = productIds.map((id) => storeRef.collection('products').doc(id));
        const snaps = await tx.getAll(...refs);
        const productsById = new Map<string, Record<string, unknown>>();
        snaps.forEach((snap, i) => {
          if (snap.exists) productsById.set(productIds[i], snap.data() ?? {});
        });
        const items: PurchaseItem[] = parsedItems.map((item) => {
          const product = productsById.get(item.productId);
          if (!product) fail('Ada produk pembelian yang tidak ditemukan.', 404);
          const unit = sellableUnit(product!, item.variantId || null);
          if (!unit) fail(`Unit jual produk "${product!.name}" tidak sah untuk pembelian.`);
          return {
            productId: item.productId,
            ...(item.variantId ? { variantId: item.variantId } : {}),
            productName: typeof product!.name === 'string' ? product!.name : 'Produk',
            ...(unit!.variantName ? { variantName: unit!.variantName } : {}),
            quantity: item.quantity,
            unitCost: item.unitCost,
            subtotal: item.quantity * item.unitCost,
          };
        });
        const totalAmount = items.reduce((sum, item) => sum + item.subtotal, 0);

        const payments: PurchasePayment[] = [];
        if (initialPayment && initialPayment.amount !== undefined && initialPayment.amount !== 0) {
          const method = initialPayment.method as PurchasePaymentMethod;
          if (!PAYMENT_METHODS.includes(method)) fail('Metode pembayaran tidak sah.');
          const check = validatePurchasePayment(totalAmount, payments, initialPayment.amount);
          if (!check.ok) fail(check.error);
          payments.push({
            amount: check.amount,
            method,
            at: now.toISOString(),
            byUid: caller.uid,
            byName: caller.name,
            ...(str(initialPayment.note, 500) ? { note: str(initialPayment.note, 500) } : {}),
          });
        }
        const debt = purchaseDebt({ totalAmount, payments });

        if (receiveNow) {
          await receiveInTx(tx, purchaseRef.id, supplierName, items);
        }
        const doc: Record<string, unknown> = {
          supplierId,
          supplierName,
          items,
          totalAmount: debt.totalAmount,
          paidAmount: debt.paidAmount,
          remainingAmount: debt.remainingAmount,
          paymentStatus: debt.paymentStatus,
          payments,
          status: receiveNow ? 'diterima' : 'dipesan',
          note,
          invoiceNumber,
          dueDate,
          createdByUid: caller.uid,
          createdByName: caller.name,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        };
        if (receiveNow) {
          doc.receivedByUid = caller.uid;
          doc.receivedByName = caller.name;
          doc.receivedAt = now.toISOString();
        }
        tx.set(purchaseRef, doc);
        return { purchaseId: purchaseRef.id, ...debt, status: doc.status as string };
      });
      return NextResponse.json({ success: true, ...created });
    }

    if (action === 'receive') {
      const purchaseId = str(payload.purchaseId, 128);
      if (!purchaseId) fail('Pembelian tidak sah.');
      await db.runTransaction(async (tx) => {
        const ref = purchasesRef.doc(purchaseId);
        const snap = await tx.get(ref);
        if (!snap.exists) fail('Pembelian tidak ditemukan.', 404);
        const purchase = snap.data() ?? {};
        if (purchase.status !== 'dipesan') {
          fail(
            purchase.status === 'diterima'
              ? 'Barang pembelian ini sudah diterima sebelumnya.'
              : 'Pembelian ini sudah dibatalkan.',
            409,
          );
        }
        const items = (Array.isArray(purchase.items) ? purchase.items : []) as PurchaseItem[];
        if (items.length === 0) fail('Item pembelian kosong.');
        await receiveInTx(
          tx,
          purchaseId,
          typeof purchase.supplierName === 'string' ? purchase.supplierName : 'Supplier',
          items,
        );
        tx.update(ref, {
          status: 'diterima',
          receivedByUid: caller.uid,
          receivedByName: caller.name,
          receivedAt: now.toISOString(),
          updatedAt: now.toISOString(),
        });
      });
      return NextResponse.json({ success: true });
    }

    if (action === 'pay') {
      const purchaseId = str(payload.purchaseId, 128);
      if (!purchaseId) fail('Pembelian tidak sah.');
      const method = payload.method as PurchasePaymentMethod;
      if (!PAYMENT_METHODS.includes(method)) fail('Metode pembayaran tidak sah.');
      const note = str(payload.note, 500);
      const result = await db.runTransaction(async (tx) => {
        const ref = purchasesRef.doc(purchaseId);
        const snap = await tx.get(ref);
        if (!snap.exists) fail('Pembelian tidak ditemukan.', 404);
        const purchase = snap.data() ?? {};
        if (purchase.status === 'dibatalkan') fail('Pembelian ini sudah dibatalkan.', 409);
        const payments = (Array.isArray(purchase.payments) ? purchase.payments : []) as PurchasePayment[];
        const totalAmount = typeof purchase.totalAmount === 'number' ? purchase.totalAmount : 0;
        const check = validatePurchasePayment(totalAmount, payments, payload.amount);
        if (!check.ok) fail(check.error);
        const nextPayments: PurchasePayment[] = [
          ...payments,
          {
            amount: check.amount,
            method,
            at: now.toISOString(),
            byUid: caller.uid,
            byName: caller.name,
            ...(note ? { note } : {}),
          },
        ];
        const debt = purchaseDebt({ totalAmount, payments: nextPayments });
        tx.update(ref, {
          payments: nextPayments,
          paidAmount: debt.paidAmount,
          remainingAmount: debt.remainingAmount,
          paymentStatus: debt.paymentStatus,
          updatedAt: now.toISOString(),
        });
        return debt;
      });
      return NextResponse.json({ success: true, ...result });
    }

    if (action === 'cancel') {
      const purchaseId = str(payload.purchaseId, 128);
      if (!purchaseId) fail('Pembelian tidak sah.');
      await db.runTransaction(async (tx) => {
        const ref = purchasesRef.doc(purchaseId);
        const snap = await tx.get(ref);
        if (!snap.exists) fail('Pembelian tidak ditemukan.', 404);
        const purchase = snap.data() ?? {};
        if (purchase.status === 'diterima') {
          fail('Barang sudah diterima dan stok sudah masuk; pembelian tidak bisa dibatalkan di sini.', 409);
        }
        if (purchase.status === 'dibatalkan') fail('Pembelian ini sudah dibatalkan.', 409);
        const payments = Array.isArray(purchase.payments) ? purchase.payments : [];
        if (payments.length > 0) {
          fail('Sudah ada pembayaran tercatat; selesaikan dengan supplier dulu sebelum membatalkan.', 409);
        }
        tx.update(ref, { status: 'dibatalkan', updatedAt: now.toISOString() });
      });
      return NextResponse.json({ success: true });
    }

    fail('Aksi tidak dikenal.');
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Purchase mutation failed:', error);
    return NextResponse.json({ error: 'Gagal memproses pembelian. Coba lagi.' }, { status: 500 });
  }
}
