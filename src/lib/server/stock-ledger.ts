// Penulis riwayat stok (stock ledger) di dalam transaksi pemanggil.
//
// Setiap mutasi stok/reservasi server memanggil helper ini dengan
// data produk SEBELUM mutasi dan delta per unit jual, di transaksi
// Firestore yang sama dengan perubahan stoknya — ledger tidak bisa
// tertinggal atau mendahului stok. Satu baris per unit jual per
// kelompok sumber; kelompok diterapkan berurutan agar sebelum/sesudah
// tiap baris konsisten (mis. pelunasan pending lalu penjualan
// tambahan di checkout yang sama).
//
// Koleksi: stores/{storeId}/stockLedger/{autoId}. Rules: anggota
// toko boleh membaca, tulis hanya server (Admin SDK).

import type { Firestore } from 'firebase-admin/firestore';
import { productVariants, sellableUnit, type StockDelta } from '@/lib/pricing';
import type { StockSource } from '@/lib/stock';

export type StockActor = { uid: string; name: string };

export type StockLedgerGroup = {
  source: StockSource;
  reason: string;
  deltas: StockDelta[];
};

function clampStock(value: number): number {
  return Math.max(0, Math.floor(value));
}

/**
 * Catat delta stok/reservasi satu produk ke ledger. `productData`
 * adalah dokumen produk sebelum mutasi (hasil baca transaksi yang
 * sama). Baris tanpa perubahan nyata (delta 0 / terpotong clamp)
 * tidak ditulis.
 */
export function recordStockLedger(
  tx: FirebaseFirestore.Transaction,
  db: Firestore,
  input: {
    storeId: string;
    productId: string;
    productData: Record<string, unknown>;
    groups: StockLedgerGroup[];
    actor: StockActor;
    refType?: string;
    refId?: string;
    at?: Date;
  },
): void {
  const productName =
    typeof input.productData.name === 'string' && input.productData.name.trim()
      ? input.productData.name
      : 'Produk';
  const variants = productVariants(input.productData);
  const createdAt = (input.at ?? new Date()).toISOString();
  const ledgerRef = db.collection('stores').doc(input.storeId).collection('stockLedger');

  // Keadaan berjalan per unit jual (kunci variantId atau '').
  const state = new Map<string, { stock: number; reserved: number; variantName?: string }>();
  const unitState = (variantId: string | null | undefined) => {
    const key = variantId ?? '';
    let entry = state.get(key);
    if (!entry) {
      const unit = sellableUnit(input.productData, variantId ?? null);
      entry = {
        stock: unit ? unit.stock : 0,
        reserved: unit ? unit.reservedStock : 0,
        variantName: unit?.variantName ?? undefined,
      };
      state.set(key, entry);
    }
    return entry;
  };

  for (const group of input.groups) {
    // Gabungkan delta unit yang sama dalam satu kelompok.
    const byUnit = new Map<string, { variantId: string | null; stockDelta: number; reservedDelta: number }>();
    for (const delta of group.deltas) {
      const variantId = delta.variantId ?? null;
      // Produk bervarian: delta tanpa variantId tidak menunjuk unit
      // jual mana pun (agregat turunan) — lewati.
      if (variants.length > 0 && !variantId) continue;
      const key = variantId ?? '';
      const row = byUnit.get(key) ?? { variantId, stockDelta: 0, reservedDelta: 0 };
      row.stockDelta += delta.stockDelta ?? 0;
      row.reservedDelta += delta.reservedDelta ?? 0;
      byUnit.set(key, row);
    }
    for (const row of byUnit.values()) {
      const before = unitState(row.variantId);
      const stockAfter = clampStock(before.stock + row.stockDelta);
      const reservedAfter = clampStock(before.reserved + row.reservedDelta);
      const stockDelta = stockAfter - before.stock;
      const reservedDelta = reservedAfter - before.reserved;
      if (stockDelta === 0 && reservedDelta === 0) continue;
      const doc: Record<string, unknown> = {
        productId: input.productId,
        productName,
        source: group.source,
        reason: group.reason.slice(0, 500),
        stockBefore: before.stock,
        stockAfter,
        stockDelta,
        reservedBefore: before.reserved,
        reservedAfter,
        reservedDelta,
        actorUid: input.actor.uid,
        actorName: input.actor.name,
        createdAt,
      };
      if (row.variantId) {
        doc.variantId = row.variantId;
        if (before.variantName) doc.variantName = before.variantName;
      }
      if (input.refType) doc.refType = input.refType;
      if (input.refId) doc.refId = input.refId;
      tx.set(ledgerRef.doc(), doc);
      before.stock = stockAfter;
      before.reserved = reservedAfter;
    }
  }
}

/**
 * Catat perubahan stok absolut (sebelum -> sesudah per unit jual),
 * untuk opname/penyesuaian/form produk yang menetapkan stok akhir,
 * bukan delta. `afterByVariant` kunci variantId ('' = produk tanpa
 * varian).
 */
export function recordStockSet(
  tx: FirebaseFirestore.Transaction,
  db: Firestore,
  input: {
    storeId: string;
    productId: string;
    productData: Record<string, unknown>;
    afterByVariant: Map<string, number>;
    source: StockSource;
    reason: string;
    actor: StockActor;
    refType?: string;
    refId?: string;
    at?: Date;
  },
): void {
  const deltas: StockDelta[] = [];
  for (const [variantId, after] of input.afterByVariant) {
    const unit = sellableUnit(input.productData, variantId || null);
    const before = unit ? unit.stock : 0;
    deltas.push({ variantId: variantId || null, stockDelta: after - before });
  }
  recordStockLedger(tx, db, {
    storeId: input.storeId,
    productId: input.productId,
    productData: input.productData,
    groups: [{ source: input.source, reason: input.reason, deltas }],
    actor: input.actor,
    refType: input.refType,
    refId: input.refId,
    at: input.at,
  });
}
