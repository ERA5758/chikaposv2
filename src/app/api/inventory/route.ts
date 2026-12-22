import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import { recordStockSet } from '@/lib/server/stock-ledger';
import { productVariants, sellableUnit } from '@/lib/pricing';
import { opnameProblems, type OpnameItem } from '@/lib/stock';

// Stok opname retail lewat server: sesi draft (hitung fisik per
// produk/varian) lalu diterapkan transaksional. Saat menerapkan,
// stok sistem & reservasi dibaca ulang dari database: item yang
// hitungannya di bawah reservedStock pending aktif menolak seluruh
// penerapan (tidak diam-diam melanggar reservasi), dan setiap
// selisih tercatat di riwayat stok sumber 'opname' dengan alasan
// per item/sesi. Hanya admin.

type Payload = Record<string, unknown>;

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function fail(message: string, status = 400): never {
  throw new PendingOrderApiError(message, status);
}

const MAX_OPNAME_ITEMS = 500;

function parseItems(raw: unknown): { productId: string; variantId: string; countedStock: number; reason: string }[] {
  if (!Array.isArray(raw) || raw.length === 0) fail('Item opname kosong.');
  if (raw.length > MAX_OPNAME_ITEMS) fail(`Item opname maksimal ${MAX_OPNAME_ITEMS}.`);
  const seen = new Set<string>();
  return raw.map((entry) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const productId = str(item.productId, 128);
    const variantId = str(item.variantId, 64);
    const countedStock = item.countedStock;
    if (!productId) fail('Ada item opname tanpa produk.');
    if (typeof countedStock !== 'number' || !Number.isInteger(countedStock) || countedStock < 0) {
      fail('Hitungan fisik harus bilangan bulat ≥ 0.');
    }
    const key = `${productId}::${variantId}`;
    if (seen.has(key)) fail('Ada item opname dobel untuk unit yang sama.');
    seen.add(key);
    return { productId, variantId, countedStock, reason: str(item.reason, 500) };
  });
}

export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = (await req.json().catch(() => null)) as Payload | null;
    if (!payload || typeof payload !== 'object') fail('Data opname tidak sah.');
    const storeId = str(payload.storeId, 128);
    const action = str(payload.action, 32);
    if (!storeId) fail('Toko tidak sah.');
    const caller = await requireStoreCaller(req, storeId);
    if (caller.role !== 'admin' && !caller.isSuperAdmin) {
      fail('Hanya admin yang boleh melakukan stok opname.', 403);
    }
    const storeRef = db.collection('stores').doc(storeId);
    const opnamesRef = storeRef.collection('stockOpnames');
    const now = new Date();

    if (action === 'opname-save-draft') {
      const items = parseItems(payload.items);
      const note = str(payload.note, 1000);
      const opnameId = str(payload.opnameId, 128);
      const savedId = await db.runTransaction(async (tx) => {
        const productIds = [...new Set(items.map((i) => i.productId))];
        const refs = productIds.map((id) => storeRef.collection('products').doc(id));
        const snaps = await tx.getAll(...refs);
        const productsById = new Map<string, Record<string, unknown>>();
        snaps.forEach((snap, i) => {
          if (snap.exists) productsById.set(productIds[i], snap.data() ?? {});
        });
        const draftItems: OpnameItem[] = items.map((item) => {
          const product = productsById.get(item.productId);
          if (!product) fail('Ada produk opname yang tidak ditemukan.', 404);
          const unit = sellableUnit(product!, item.variantId || null);
          if (!unit) fail(`Unit jual produk "${product!.name}" tidak sah untuk opname.`);
          return {
            productId: item.productId,
            ...(item.variantId ? { variantId: item.variantId } : {}),
            productName: typeof product!.name === 'string' ? product!.name : 'Produk',
            ...(unit!.variantName ? { variantName: unit!.variantName } : {}),
            systemStock: unit!.stock,
            reservedStock: unit!.reservedStock,
            countedStock: item.countedStock,
            ...(item.reason ? { reason: item.reason } : {}),
          };
        });
        if (opnameId) {
          const ref = opnamesRef.doc(opnameId);
          const snap = await tx.get(ref);
          if (!snap.exists) fail('Sesi opname tidak ditemukan.', 404);
          if (snap.data()?.status !== 'draft') fail('Sesi opname ini sudah tidak draft.', 409);
          tx.update(ref, { items: draftItems, note, updatedAt: now.toISOString() });
          return opnameId;
        }
        const ref = opnamesRef.doc();
        tx.set(ref, {
          status: 'draft',
          note,
          items: draftItems,
          createdByUid: caller.uid,
          createdByName: caller.name,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        });
        return ref.id;
      });
      return NextResponse.json({ success: true, opnameId: savedId });
    }

    if (action === 'opname-cancel') {
      const opnameId = str(payload.opnameId, 128);
      if (!opnameId) fail('Sesi opname tidak sah.');
      await db.runTransaction(async (tx) => {
        const ref = opnamesRef.doc(opnameId);
        const snap = await tx.get(ref);
        if (!snap.exists) fail('Sesi opname tidak ditemukan.', 404);
        if (snap.data()?.status !== 'draft') fail('Hanya draft yang bisa dibatalkan.', 409);
        tx.update(ref, { status: 'dibatalkan', updatedAt: now.toISOString() });
      });
      return NextResponse.json({ success: true });
    }

    if (action === 'opname-apply') {
      const opnameId = str(payload.opnameId, 128);
      if (!opnameId) fail('Sesi opname tidak sah.');
      const result = await db.runTransaction(async (tx) => {
        const opnameRef = opnamesRef.doc(opnameId);
        const opnameSnap = await tx.get(opnameRef);
        if (!opnameSnap.exists) fail('Sesi opname tidak ditemukan.', 404);
        const opname = opnameSnap.data() ?? {};
        if (opname.status !== 'draft') {
          fail('Sesi opname ini sudah diterapkan/dibatalkan.', 409);
        }
        const items = (Array.isArray(opname.items) ? opname.items : []) as OpnameItem[];
        if (items.length === 0) fail('Item opname kosong.');

        const productIds = [...new Set(items.map((i) => i.productId))];
        const refs = productIds.map((id) => storeRef.collection('products').doc(id));
        const snaps = await tx.getAll(...refs);
        const productsById = new Map<string, Record<string, unknown>>();
        snaps.forEach((snap, i) => {
          if (snap.exists) productsById.set(productIds[i], snap.data() ?? {});
        });

        // Validasi terhadap keadaan TERKINI (bukan snapshot draft):
        // hitungan di bawah reservasi aktif menolak seluruh sesi.
        const reservedNow: number[] = [];
        for (const item of items) {
          const product = productsById.get(item.productId);
          if (!product) fail(`Produk "${item.productName}" sudah tidak ada; perbarui draft opname.`, 409);
          const unit = sellableUnit(product!, item.variantId ?? null);
          if (!unit) fail(`Unit jual "${item.productName}" berubah; perbarui draft opname.`, 409);
          reservedNow.push(unit!.reservedStock);
        }
        const problems = opnameProblems(items, reservedNow);
        if (problems.length > 0) {
          fail(problems.map((p) => p.message).join(' '), 409);
        }

        // Terapkan per produk: stok unit = hitungan fisik, agregat
        // varian disinkronkan, selisih masuk riwayat stok.
        const itemsByProduct = new Map<string, OpnameItem[]>();
        for (const item of items) {
          const list = itemsByProduct.get(item.productId) ?? [];
          list.push(item);
          itemsByProduct.set(item.productId, list);
        }
        let changedUnits = 0;
        for (const [productId, productItems] of itemsByProduct) {
          const product = productsById.get(productId)!;
          const variants = productVariants(product);
          if (variants.length > 0) {
            const countedByVariant = new Map(
              productItems.map((i) => [i.variantId ?? '', i.countedStock]),
            );
            const nextVariants = variants.map((variant) =>
              countedByVariant.has(variant.id)
                ? { ...variant, stock: countedByVariant.get(variant.id)! }
                : variant,
            );
            tx.update(storeRef.collection('products').doc(productId), {
              variants: nextVariants,
              stock: nextVariants.reduce((sum, v) => sum + v.stock, 0),
              reservedStock: nextVariants.reduce((sum, v) => sum + (v.reservedStock ?? 0), 0),
            });
          } else {
            tx.update(storeRef.collection('products').doc(productId), {
              stock: productItems[0].countedStock,
            });
          }
          for (const item of productItems) {
            const unit = sellableUnit(product, item.variantId ?? null)!;
            if (unit.stock !== item.countedStock) changedUnits += 1;
            const reasonParts = [
              typeof opname.note === 'string' && opname.note ? opname.note : '',
              item.reason ?? '',
            ].filter(Boolean);
            recordStockSet(tx, db, {
              storeId,
              productId,
              productData: product,
              afterByVariant: new Map([[item.variantId ?? '', item.countedStock]]),
              source: 'opname',
              reason: reasonParts.join(' — ') || 'Stok opname',
              actor: { uid: caller.uid, name: caller.name },
              refType: 'stockOpname',
              refId: opnameId,
              at: now,
            });
          }
        }
        tx.update(opnameRef, {
          status: 'diterapkan',
          appliedByUid: caller.uid,
          appliedByName: caller.name,
          appliedAt: now.toISOString(),
          updatedAt: now.toISOString(),
        });
        return { changedUnits, totalUnits: items.length };
      });
      return NextResponse.json({ success: true, ...result });
    }

    fail('Aksi tidak dikenal.');
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Inventory mutation failed:', error);
    return NextResponse.json({ error: 'Gagal memproses opname. Coba lagi.' }, { status: 500 });
  }
}
