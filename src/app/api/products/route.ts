import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import {
  productVariants,
  validatePricingConfig,
  validateVariants,
  type ProductVariant,
} from '@/lib/pricing';
import { productCategories } from '@/lib/types';
import { recordStockLedger, recordStockSet } from '@/lib/server/stock-ledger';
import { aggregateVariantCost } from '@/lib/stock';

// Mutasi produk retail (buat/ubah/hapus/stok) lewat server:
// terautentikasi, cek keanggotaan toko, transaksional. reservedStock
// tidak pernah dipercaya dari klien — dipertahankan dari data
// tersimpan per varian/produk, stok tidak boleh turun di bawah
// reservasi pending aktif, perubahan struktur varian (tambah/hapus
// varian, beralih varian<->tanpa varian) ditolak selama ada reservasi
// agar pending aktif tidak kehilangan unit jualnya, dan SKU/barcode
// wajib unik se-toko (produk + semua varian) agar scan tidak ambigu.
// Rules Firestore juga menolak tulis produk langsung dari klien untuk
// toko retail terklasifikasi; F&B memakai jalur kliennya sendiri.

type ProductPayload = Record<string, unknown>;

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function isIntAtLeast(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= min;
}

function fail(message: string, status = 400): never {
  throw new PendingOrderApiError(message, status);
}

/** Kode SKU/barcode yang dipakai satu dokumen produk. */
function codesOf(data: Record<string, unknown>): string[] {
  const codes: string[] = [];
  const attributes = (data.attributes ?? {}) as Record<string, unknown>;
  if (typeof attributes.barcode === 'string' && attributes.barcode.trim()) {
    codes.push(attributes.barcode.trim());
  }
  for (const variant of productVariants(data)) {
    if (variant.sku?.trim()) codes.push(variant.sku.trim());
    if (variant.barcode?.trim()) codes.push(variant.barcode.trim());
  }
  return codes;
}

export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = (await req.json().catch(() => null)) as ProductPayload | null;
    if (!payload || typeof payload !== 'object') fail('Data produk tidak sah.');
    const storeId = str(payload.storeId, 128);
    const action = str(payload.action, 32);
    if (!storeId) fail('Toko tidak sah.');
    const caller = await requireStoreCaller(req, storeId);
    const productsRef = db.collection('stores').doc(storeId).collection('products');

    if (action === 'stock') {
      // Penyesuaian stok manual (produk tanpa varian atau satu
      // varian): hanya admin, alasan wajib, tercatat di riwayat stok.
      if (caller.role !== 'admin' && !caller.isSuperAdmin) {
        fail('Hanya admin yang boleh mengubah stok.', 403);
      }
      const productId = str(payload.productId, 128);
      const variantId = str(payload.variantId, 64);
      const stock = payload.stock;
      const reason = str(payload.reason, 500);
      if (!productId || !isIntAtLeast(stock, 0)) fail('Stok tidak sah.');
      if (reason.length < 3) fail('Alasan penyesuaian stok wajib diisi.');
      await db.runTransaction(async (tx) => {
        const ref = productsRef.doc(productId);
        const snap = await tx.get(ref);
        if (!snap.exists) fail('Produk tidak ditemukan.', 404);
        const data = snap.data() ?? {};
        const variants = productVariants(data);
        if (variants.length > 0) {
          if (!variantId) fail('Produk bervarian: pilih varian yang stoknya disesuaikan.');
          const variant = variants.find((v) => v.id === variantId);
          if (!variant) fail('Varian tidak ditemukan.', 404);
          const reserved = variant.reservedStock ?? 0;
          if ((stock as number) < reserved) {
            fail(
              `${reserved} unit varian "${variant.name}" sedang direservasi pending order aktif; stok fisik tidak bisa lebih kecil dari itu.`,
            );
          }
          const nextVariants = variants.map((v) =>
            v.id === variantId ? { ...v, stock: stock as number } : v,
          );
          tx.update(ref, {
            variants: nextVariants,
            stock: nextVariants.reduce((sum, v) => sum + v.stock, 0),
            reservedStock: nextVariants.reduce((sum, v) => sum + (v.reservedStock ?? 0), 0),
          });
        } else {
          if (variantId) fail('Produk ini tidak punya varian.');
          const reserved = typeof data.reservedStock === 'number' ? data.reservedStock : 0;
          if ((stock as number) < reserved) {
            fail(
              `${reserved} unit sedang direservasi pending order aktif; stok fisik tidak bisa lebih kecil dari itu.`,
            );
          }
          tx.update(ref, { stock });
        }
        recordStockSet(tx, db, {
          storeId,
          productId,
          productData: data,
          afterByVariant: new Map([[variantId, stock as number]]),
          source: 'penyesuaian-manual',
          reason,
          actor: { uid: caller.uid, name: caller.name },
        });
      });
      return NextResponse.json({ success: true });
    }

    if (action === 'delete') {
      const productId = str(payload.productId, 128);
      if (!productId) fail('Produk tidak sah.');
      await db.runTransaction(async (tx) => {
        const ref = productsRef.doc(productId);
        const snap = await tx.get(ref);
        if (!snap.exists) fail('Produk tidak ditemukan.', 404);
        const data = snap.data() ?? {};
        const reserved =
          typeof data.reservedStock === 'number'
            ? data.reservedStock
            : productVariants(data).reduce((sum, v) => sum + (v.reservedStock ?? 0), 0);
        if (reserved > 0) {
          fail(
            'Produk masih direservasi pending order aktif; selesaikan/batalkan pesanannya dulu.',
            409,
          );
        }
        const afterByVariant = new Map<string, number>();
        const variants = productVariants(data);
        if (variants.length > 0) {
          for (const variant of variants) afterByVariant.set(variant.id, 0);
        } else {
          afterByVariant.set('', 0);
        }
        recordStockSet(tx, db, {
          storeId,
          productId,
          productData: data,
          afterByVariant,
          source: 'hapus-produk',
          reason: 'Produk dihapus dari inventaris',
          actor: { uid: caller.uid, name: caller.name },
        });
        tx.delete(ref);
      });
      return NextResponse.json({ success: true });
    }

    if (action !== 'create' && action !== 'update') fail('Aksi tidak dikenal.');

    const productId = action === 'update' ? str(payload.productId, 128) : '';
    if (action === 'update' && !productId) fail('Produk tidak sah.');
    const name = str(payload.name, 200);
    const brand = str(payload.brand, 100);
    const category = str(payload.category, 64);
    if (name.length < 2) fail('Nama produk minimal 2 karakter.');
    if (brand.length < 2) fail('Merek minimal 2 karakter.');
    if (!(productCategories as readonly string[]).includes(category)) fail('Kategori tidak sah.');
    const description = str(payload.description, 2000);
    const imageUrl = str(payload.imageUrl, 2000);
    if (!imageUrl) fail('Gambar produk wajib diisi.');
    const barcode = str(payload.barcode, 64);

    const variantsResult = validateVariants(payload.variants);
    if (!variantsResult.ok) fail(variantsResult.error);
    const variants = variantsResult.variants;
    const hasVariantList = variants.length > 0;

    let price = 0;
    let stock = 0;
    let wholesaleTiers: unknown = [];
    let memberPrices: unknown = {};
    if (!hasVariantList) {
      if (!isIntAtLeast(payload.price, 0)) fail('Harga jual harus bilangan bulat ≥ 0.');
      price = payload.price;
      if (action === 'create') {
        if (!isIntAtLeast(payload.stock, 0)) fail('Stok awal harus bilangan bulat ≥ 0.');
        stock = payload.stock;
      }
      const pricing = validatePricingConfig(payload.wholesaleTiers, payload.memberPrices, 'produk');
      if (!pricing.ok) fail(pricing.error);
      wholesaleTiers = pricing.wholesaleTiers;
      memberPrices = pricing.memberPrices;
    }
    const costPriceRaw = payload.costPrice;
    const costPrice =
      caller.role === 'admin' || caller.isSuperAdmin
        ? isIntAtLeast(costPriceRaw, 0)
          ? costPriceRaw
          : undefined
        : undefined;

    const savedId = await db.runTransaction(async (tx) => {
      // Baca semua produk toko untuk cek unik SKU/barcode se-toko.
      const allSnap = await tx.get(productsRef);
      const existingRef = action === 'update' ? productsRef.doc(productId) : productsRef.doc();
      const existingSnap =
        action === 'update' ? allSnap.docs.find((doc) => doc.id === productId) : undefined;
      if (action === 'update' && !existingSnap) fail('Produk tidak ditemukan.', 404);
      const existing = existingSnap?.data() ?? {};
      const existingVariants = productVariants(existing);
      const existingReservedByVariant = new Map(
        existingVariants.map((v) => [v.id, v.reservedStock ?? 0]),
      );
      const existingReservedTotal =
        typeof existing.reservedStock === 'number'
          ? existing.reservedStock
          : existingVariants.reduce((sum, v) => sum + (v.reservedStock ?? 0), 0);

      // Struktur varian tidak boleh berubah selama ada reservasi.
      if (action === 'update' && existingReservedTotal > 0) {
        const before = existingVariants.map((v) => v.id).sort().join(',');
        const after = variants.map((v) => v.id).sort().join(',');
        if (before !== after) {
          fail(
            'Produk masih direservasi pending order aktif; tambah/hapus varian menunggu pesanan selesai/batal/kedaluwarsa.',
            409,
          );
        }
      }

      // Pertahankan reservedStock tersimpan; stok tidak boleh di
      // bawah reservasi unit jualnya.
      const existingVariantById = new Map(existingVariants.map((v) => [v.id, v]));
      const isAdminCaller = caller.role === 'admin' || caller.isSuperAdmin;
      const finalVariants: ProductVariant[] = variants.map((variant) => {
        const reservedStock = existingReservedByVariant.get(variant.id) ?? 0;
        if (variant.stock < reservedStock) {
          fail(
            `Stok varian "${variant.name}" tidak bisa di bawah ${reservedStock} unit yang direservasi pending order.`,
          );
        }
        // Harga modal varian hanya diubah admin; bila tidak dikirim,
        // pertahankan modal tersimpan (mis. sesudah pembelian).
        const existingCost = existingVariantById.get(variant.id)?.costPrice;
        const costPrice =
          isAdminCaller && variant.costPrice !== undefined ? variant.costPrice : existingCost;
        return {
          ...variant,
          reservedStock,
          ...(costPrice !== undefined ? { costPrice } : {}),
        };
      });

      let finalStock = stock;
      let finalPrice = price;
      let finalReserved = 0;
      if (hasVariantList) {
        finalStock = finalVariants.reduce((sum, v) => sum + v.stock, 0);
        finalReserved = finalVariants.reduce((sum, v) => sum + (v.reservedStock ?? 0), 0);
        finalPrice = Math.min(...finalVariants.map((v) => v.price));
      } else if (action === 'update') {
        // Stok produk tanpa varian diubah lewat aksi stok/form edit
        // yang mengirim stok; bila tidak dikirim, pertahankan.
        finalStock = isIntAtLeast(payload.stock, 0)
          ? payload.stock
          : typeof existing.stock === 'number'
            ? existing.stock
            : 0;
        finalReserved = existingReservedTotal;
        if (finalStock < finalReserved) {
          fail(
            `Stok tidak bisa di bawah ${finalReserved} unit yang direservasi pending order.`,
          );
        }
      }

      // Stok minimum peringatan menipis (produk tanpa varian;
      // bervarian memakai minStock tiap varian). Tidak dikirim =
      // pertahankan nilai tersimpan.
      const minStock = hasVariantList
        ? 0
        : isIntAtLeast(payload.minStock, 0)
          ? payload.minStock
          : typeof existing.minStock === 'number'
            ? existing.minStock
            : 0;
      const doc: Record<string, unknown> = {
        name,
        minStock,
        category,
        description,
        price: finalPrice,
        stock: finalStock,
        reservedStock: finalReserved,
        imageUrl,
        imageHint: typeof existing.imageHint === 'string' ? existing.imageHint : '',
        supplierId:
          (caller.role === 'admin' || caller.isSuperAdmin) && typeof payload.supplierId === 'string'
            ? payload.supplierId.trim().slice(0, 128)
            : typeof existing.supplierId === 'string'
              ? existing.supplierId
              : '',
        attributes: {
          ...((existing.attributes as Record<string, unknown>) ?? {}),
          brand,
          barcode,
        },
        variants: finalVariants,
        wholesaleTiers: hasVariantList ? [] : wholesaleTiers,
        memberPrices: hasVariantList ? {} : memberPrices,
      };
      if (hasVariantList && aggregateVariantCost(finalVariants) > 0) {
        // Modal produk bervarian = agregat tertimbang stok varian.
        doc.costPrice = aggregateVariantCost(finalVariants);
      } else if (costPrice !== undefined) doc.costPrice = costPrice;
      else if (action === 'create') doc.costPrice = finalPrice;
      else if (typeof existing.costPrice === 'number') doc.costPrice = existing.costPrice;

      // Unik SKU/barcode se-toko (di luar produk ini sendiri).
      const myCodes = codesOf(doc);
      if (new Set(myCodes).size !== myCodes.length) {
        fail('SKU/barcode produk dobel dengan variannya sendiri.');
      }
      const taken = new Set<string>();
      for (const other of allSnap.docs) {
        if (other.id === existingRef.id) continue;
        for (const code of codesOf(other.data())) taken.add(code);
      }
      const clash = myCodes.find((code) => taken.has(code));
      if (clash) fail(`SKU/barcode "${clash}" sudah dipakai produk/varian lain di toko ini.`, 409);

      if (action === 'create') tx.set(existingRef, doc);
      else tx.update(existingRef, doc);

      // Riwayat stok: stok awal produk baru, atau selisih stok yang
      // diubah lewat form produk (per varian/produk).
      const afterByVariant = new Map<string, number>();
      if (hasVariantList) {
        for (const variant of finalVariants) afterByVariant.set(variant.id, variant.stock);
      } else {
        afterByVariant.set('', finalStock);
      }
      // Varian yang dihapus dari form: stoknya tercatat turun ke 0.
      if (action === 'update') {
        for (const variant of existingVariants) {
          if (!afterByVariant.has(variant.id)) afterByVariant.set(variant.id, 0);
        }
      }
      recordStockSet(tx, db, {
        storeId,
        productId: existingRef.id,
        productData: action === 'create' ? { name } : existing,
        afterByVariant,
        source: action === 'create' ? 'stok-awal' : 'ubah-produk',
        reason:
          action === 'create'
            ? 'Stok awal saat produk dibuat'
            : 'Stok diubah lewat form produk',
        actor: { uid: caller.uid, name: caller.name },
      });
      return existingRef.id;
    });

    return NextResponse.json({ success: true, productId: savedId });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Product mutation failed:', error);
    return NextResponse.json({ error: 'Gagal menyimpan produk. Coba lagi.' }, { status: 500 });
  }
}
