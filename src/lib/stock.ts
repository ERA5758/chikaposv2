// Logika murni riwayat stok (ledger), stok opname, supplier,
// pembelian, dan hutang supplier retail.
//
// Koleksi (subkoleksi stores/{storeId}, tulis hanya server):
// - stockLedger/{id}   satu baris per unit jual (produk/varian) per
//                      kejadian: siapa/kapan/sebelum/sesudah/selisih/
//                      alasan/sumber. Reservasi dicatat terpisah dari
//                      stok fisik (reservedBefore/After/Delta).
// - stockOpnames/{id}  sesi opname draft -> diterapkan/dibatalkan.
// - suppliers/{id}     data supplier.
// - purchases/{id}     pesanan pembelian -> terima barang; pembayaran
//                      sebagian tercatat di array payments, sisa
//                      hutang = total - terbayar.
//
// Harga modal (costPrice): RATA-RATA TERTIMBANG per unit jual.
// Saat barang diterima: modal baru =
// (stok fisik sebelum x modal lama + qty masuk x harga beli) /
// (stok fisik sebelum + qty masuk), dibulatkan ke rupiah. Dipilih
// karena stok lama dan baru tercampur di rak yang sama; harga
// terakhir akan menggelembungkan/menekan nilai persediaan dan laba
// kotor. Varian punya costPrice sendiri; costPrice level produk
// untuk produk bervarian adalah agregat tertimbang stok variannya
// (untuk tampilan/laporan lama), sumber kebenaran per varian.

export type StockSource =
  | 'penjualan'
  | 'pelunasan-pending'
  | 'refund'
  | 'retur'
  | 'tukar-barang'
  | 'pembelian'
  | 'opname'
  | 'penyesuaian-manual'
  | 'reservasi'
  | 'pelepasan-reservasi'
  | 'stok-awal'
  | 'ubah-produk'
  | 'hapus-produk';

export const STOCK_SOURCE_LABELS: Record<StockSource, string> = {
  penjualan: 'Penjualan kasir',
  'pelunasan-pending': 'Pelunasan pending',
  refund: 'Refund/batal transaksi',
  retur: 'Retur per item',
  'tukar-barang': 'Tukar barang (pengganti keluar)',
  pembelian: 'Pembelian (terima barang)',
  opname: 'Stok opname',
  'penyesuaian-manual': 'Penyesuaian manual',
  reservasi: 'Reservasi pending',
  'pelepasan-reservasi': 'Pelepasan reservasi',
  'stok-awal': 'Stok awal produk baru',
  'ubah-produk': 'Ubah lewat form produk',
  'hapus-produk': 'Produk dihapus',
};

export type StockLedgerEntry = {
  id: string;
  productId: string;
  productName: string;
  variantId?: string;
  variantName?: string;
  source: StockSource;
  reason: string;
  stockBefore: number;
  stockAfter: number;
  stockDelta: number;
  reservedBefore: number;
  reservedAfter: number;
  reservedDelta: number;
  actorUid: string;
  actorName: string;
  refType?: string;
  refId?: string;
  createdAt: string; // ISO 8601
};

// --- Opname ---

export type OpnameItem = {
  productId: string;
  variantId?: string;
  productName: string;
  variantName?: string;
  /** Stok sistem saat draft dibuat (snapshot untuk selisih tampil). */
  systemStock: number;
  reservedStock: number;
  countedStock: number;
  reason?: string;
};

export type OpnameStatus = 'draft' | 'diterapkan' | 'dibatalkan';

export type StockOpname = {
  id: string;
  status: OpnameStatus;
  note: string;
  items: OpnameItem[];
  createdByUid: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  appliedByUid?: string;
  appliedByName?: string;
  appliedAt?: string;
};

/** Selisih opname: hitung fisik - stok sistem (negatif = kurang). */
export function opnameDifference(systemStock: number, countedStock: number): number {
  return countedStock - systemStock;
}

export type OpnameProblem = { index: number; message: string };

/**
 * Item bermasalah: hitungan tidak sah, atau hasil opname di bawah
 * reservedStock pending aktif (stok fisik tidak boleh lebih kecil
 * dari yang sudah dijanjikan ke pelanggan). Item seperti ini ditolak
 * saat menerapkan, tidak diam-diam dilanggar.
 */
export function opnameProblems(
  items: Pick<OpnameItem, 'productName' | 'variantName' | 'countedStock'>[],
  reservedByIndex: number[],
): OpnameProblem[] {
  const problems: OpnameProblem[] = [];
  items.forEach((item, index) => {
    const label = item.variantName ? `${item.productName} — ${item.variantName}` : item.productName;
    if (!Number.isInteger(item.countedStock) || item.countedStock < 0) {
      problems.push({ index, message: `${label}: hitungan fisik harus bilangan bulat ≥ 0.` });
      return;
    }
    const reserved = reservedByIndex[index] ?? 0;
    if (item.countedStock < reserved) {
      problems.push({
        index,
        message: `${label}: hitungan ${item.countedStock} di bawah ${reserved} unit yang direservasi pending order aktif. Selesaikan/batalkan pesanannya dulu atau perbaiki hitungan.`,
      });
    }
  });
  return problems;
}

// --- Harga modal rata-rata tertimbang ---

/**
 * Modal baru sesudah barang masuk. Stok lama <= 0 atau modal lama
 * belum diketahui (0) -> modal = harga beli masuk (tidak ada stok
 * lama yang tercampur). Hasil dibulatkan ke rupiah terdekat.
 */
export function weightedAverageCost(
  stockBefore: number,
  costBefore: number,
  qtyIn: number,
  unitCostIn: number,
): number {
  if (qtyIn <= 0) return Math.max(0, Math.round(costBefore || 0));
  if (stockBefore <= 0 || !(costBefore > 0)) return Math.max(0, Math.round(unitCostIn));
  const total = stockBefore * costBefore + qtyIn * unitCostIn;
  return Math.max(0, Math.round(total / (stockBefore + qtyIn)));
}

/** Agregat modal produk bervarian: tertimbang stok tiap varian. */
export function aggregateVariantCost(
  variants: { stock?: number; costPrice?: number }[],
): number {
  let stockTotal = 0;
  let valueTotal = 0;
  for (const variant of variants) {
    const stock = Math.max(0, Math.floor(variant.stock ?? 0));
    const cost = variant.costPrice ?? 0;
    if (stock > 0 && cost > 0) {
      stockTotal += stock;
      valueTotal += stock * cost;
    }
  }
  if (stockTotal > 0) return Math.round(valueTotal / stockTotal);
  const costs = variants.map((v) => v.costPrice ?? 0).filter((c) => c > 0);
  return costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) / costs.length) : 0;
}

// --- Supplier + pembelian + hutang ---

export type Supplier = {
  id: string;
  name: string;
  contactName?: string;
  whatsapp?: string;
  address?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
};

export type PurchaseItem = {
  productId: string;
  variantId?: string;
  productName: string;
  variantName?: string;
  quantity: number;
  unitCost: number;
  subtotal: number;
};

export type PurchasePaymentMethod = 'Cash' | 'Transfer' | 'QRIS' | 'Card';

export type PurchasePayment = {
  amount: number;
  method: PurchasePaymentMethod;
  at: string; // ISO 8601
  byUid: string;
  byName: string;
  note?: string;
};

export type PurchaseStatus = 'dipesan' | 'diterima' | 'dibatalkan';
export type PurchasePaymentStatus = 'belum-bayar' | 'sebagian' | 'lunas';

export type Purchase = {
  id: string;
  supplierId: string;
  supplierName: string;
  items: PurchaseItem[];
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  status: PurchaseStatus;
  paymentStatus: PurchasePaymentStatus;
  payments: PurchasePayment[];
  note?: string;
  invoiceNumber?: string;
  dueDate?: string; // YYYY-MM-DD jatuh tempo hutang (opsional)
  createdByUid: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  receivedByUid?: string;
  receivedByName?: string;
  receivedAt?: string;
};

export function purchaseItemsTotal(
  items: Pick<PurchaseItem, 'quantity' | 'unitCost'>[],
): number {
  return items.reduce((sum, item) => sum + item.quantity * item.unitCost, 0);
}

export function purchasePaidAmount(payments: Pick<PurchasePayment, 'amount'>[]): number {
  return payments.reduce((sum, payment) => sum + payment.amount, 0);
}

/** Total/terbayar/sisa hutang + status lunas dari item & pembayaran. */
export function purchaseDebt(input: {
  totalAmount: number;
  payments: Pick<PurchasePayment, 'amount'>[];
}): { totalAmount: number; paidAmount: number; remainingAmount: number; paymentStatus: PurchasePaymentStatus } {
  const totalAmount = Math.max(0, Math.round(input.totalAmount));
  const paidAmount = Math.min(totalAmount, Math.max(0, purchasePaidAmount(input.payments)));
  const remainingAmount = totalAmount - paidAmount;
  const paymentStatus: PurchasePaymentStatus =
    remainingAmount <= 0 ? 'lunas' : paidAmount > 0 ? 'sebagian' : 'belum-bayar';
  return { totalAmount, paidAmount, remainingAmount, paymentStatus };
}

export type PaymentCheck =
  | { ok: true; amount: number }
  | { ok: false; error: string };

/** Pembayaran hutang: positif, bulat, tidak melebihi sisa hutang. */
export function validatePurchasePayment(
  totalAmount: number,
  payments: Pick<PurchasePayment, 'amount'>[],
  amount: unknown,
): PaymentCheck {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
    return { ok: false, error: 'Nominal pembayaran harus bilangan bulat > 0.' };
  }
  const { remainingAmount } = purchaseDebt({ totalAmount, payments });
  if (remainingAmount <= 0) return { ok: false, error: 'Pembelian ini sudah lunas.' };
  if (amount > remainingAmount) {
    return {
      ok: false,
      error: `Pembayaran melebihi sisa hutang Rp ${remainingAmount.toLocaleString('id-ID')}.`,
    };
  }
  return { ok: true, amount };
}

/** Ringkasan hutang per supplier dari daftar pembelian. */
export function supplierDebtSummary(
  purchases: Pick<Purchase, 'supplierId' | 'supplierName' | 'totalAmount' | 'payments' | 'status'>[],
): { supplierId: string; supplierName: string; totalPurchases: number; paidAmount: number; remainingAmount: number; unpaidCount: number }[] {
  const bySupplier = new Map<string, ReturnType<typeof supplierDebtSummary>[number]>();
  for (const purchase of purchases) {
    if (purchase.status === 'dibatalkan') continue;
    const debt = purchaseDebt(purchase);
    const row = bySupplier.get(purchase.supplierId) ?? {
      supplierId: purchase.supplierId,
      supplierName: purchase.supplierName,
      totalPurchases: 0,
      paidAmount: 0,
      remainingAmount: 0,
      unpaidCount: 0,
    };
    row.totalPurchases += debt.totalAmount;
    row.paidAmount += debt.paidAmount;
    row.remainingAmount += debt.remainingAmount;
    if (debt.remainingAmount > 0) row.unpaidCount += 1;
    bySupplier.set(purchase.supplierId, row);
  }
  return [...bySupplier.values()].sort((a, b) => b.remainingAmount - a.remainingAmount);
}
