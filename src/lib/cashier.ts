// Logika murni retur per item, shift/tutup kasir, uang diterima/
// kembalian, piutang pelanggan, dan peringatan stok menipis (retail).
//
// Koleksi (subkoleksi stores/{storeId}, tulis hanya API server):
// - returns/{id}          dokumen retur per item dari satu transaksi.
// - cashierShifts/{id}    sesi shift kasir (buka -> tutup + rekonsiliasi).
// - cashMovements/{id}    buku kas per kejadian uang kasir; tiap baris
//                         terikat shiftId bila kasir punya shift terbuka.
// - cashierShiftState/{uid} pointer shift terbuka per kasir (satu kasir
//                         maksimal satu shift terbuka, dicek transaksional).
//
// Kebijakan shift (keputusan fase 3): toko lama TIDAK dikunci.
// `stores.shiftSettings.requireShift` default mati: transaksi kasir
// tetap jalan tanpa shift, tetapi bila kasir punya shift terbuka,
// semua uangnya otomatis terikat shift itu dan UI kasir memperingatkan
// bila shift belum dibuka. Admin dapat menyalakan "wajib buka shift"
// di menu Shift Kasir; sesudah itu checkout/DP/retur/refund/pelunasan
// piutang tanpa shift terbuka ditolak server. Jalan keluar admin:
// matikan lagi pengaturan itu, atau tutup paksa shift kasir lain
// (admin) — tidak ada keadaan terkunci permanen.

export type MoneyMethod = 'Cash' | 'Card' | 'QRIS' | 'Transfer';

export const MONEY_METHODS: MoneyMethod[] = ['Cash', 'QRIS', 'Transfer', 'Card'];

export function moneyMethodLabel(method: string): string {
  return method === 'Cash' ? 'Tunai' : method;
}

// --- Uang diterima + kembalian ---

export type CashTenderCheck =
  | { ok: true; cashReceived: number; changeAmount: number }
  | { ok: false; error: string };

/**
 * Validasi uang diterima untuk pembayaran tunai sebesar `amountDue`.
 * Tidak dikirim (undefined/null, klien lama) = dianggap pas.
 * Dikirim tetapi kurang/pecahan/negatif = ditolak.
 */
export function validateCashTender(amountDue: number, cashReceived: unknown): CashTenderCheck {
  const due = Math.max(0, Math.round(amountDue));
  if (cashReceived === undefined || cashReceived === null || cashReceived === '') {
    return { ok: true, cashReceived: due, changeAmount: 0 };
  }
  if (
    typeof cashReceived !== 'number' ||
    !Number.isFinite(cashReceived) ||
    !Number.isInteger(cashReceived) ||
    cashReceived < 0
  ) {
    return { ok: false, error: 'Uang diterima harus bilangan bulat ≥ 0.' };
  }
  if (cashReceived < due) {
    return {
      ok: false,
      error: `Uang diterima kurang Rp ${(due - cashReceived).toLocaleString('id-ID')} dari yang harus dibayar Rp ${due.toLocaleString('id-ID')}.`,
    };
  }
  return { ok: true, cashReceived, changeAmount: cashReceived - due };
}

const QUICK_DENOMINATIONS = [5000, 10000, 20000, 50000, 100000];

/**
 * Tombol nominal cepat uang diterima: nominal pas + pembulatan ke
 * atas pecahan uang kertas berikutnya (unik, terurut, maks 6).
 */
export function quickCashAmounts(amountDue: number): number[] {
  const due = Math.max(0, Math.round(amountDue));
  const amounts = new Set<number>([due]);
  for (const denom of QUICK_DENOMINATIONS) {
    const rounded = Math.ceil(due / denom) * denom;
    if (rounded > due) amounts.add(rounded);
  }
  return [...amounts].sort((a, b) => a - b).slice(0, 6);
}

// --- Retur per item ---

export type ReturnCondition = 'kembali-ke-stok' | 'rusak';

export type ReturnItem = {
  productId: string;
  productName: string;
  variantId?: string;
  variantName?: string;
  sku?: string;
  quantity: number;
  /** Harga satuan yang dibayar saat transaksi asal. */
  price: number;
  condition: ReturnCondition;
  /** Stok benar-benar kembali (kondisi baik + produk masih ada). */
  stockRestocked: boolean;
};

export type ExchangeItem = {
  productId: string;
  productName: string;
  variantId?: string;
  variantName?: string;
  sku?: string;
  quantity: number;
  /** Harga satuan pengganti saat retur (grosir/member termurah). */
  price: number;
  normalPrice?: number;
  priceSource?: string;
};

export type ReturnSettlement = {
  /** keluar = toko mengembalikan uang; masuk = pelanggan menambah bayar. */
  direction: 'keluar' | 'masuk' | 'nihil';
  method?: MoneyMethod;
  amount: number;
  cashReceived?: number;
  changeAmount?: number;
};

export type SaleReturn = {
  id: string;
  transactionId: string;
  receiptNumber?: number;
  customerId?: string;
  customerName?: string;
  mode: 'refund' | 'tukar';
  items: ReturnItem[];
  exchangeItems: ExchangeItem[];
  /** Nilai barang yang diretur (proporsional diskon/pajak/layanan). */
  returnValue: number;
  /** Nilai barang pengganti (mode tukar). */
  exchangeValue: number;
  /** returnValue - exchangeValue (positif = hak pelanggan). */
  netValue: number;
  settlement: ReturnSettlement;
  /** Poin yang ditarik kembali (tidak pernah membuat poin negatif). */
  pointsReversed: number;
  /** Poin hasil tukar yang dikembalikan proporsional. */
  pointsRestored: number;
  /** Poin yang seharusnya ditarik tetapi saldo pelanggan kurang. */
  pointsShortfall: number;
  /** Token dikembalikan (+) / dipotong (-) proporsional nilai neto. */
  tokenAdjustment: number;
  reason: string;
  shiftId?: string;
  createdByUid: string;
  createdByName: string;
  createdAt: string; // ISO 8601
};

export type ReturnableLine = {
  productId: string;
  variantId?: string;
  productName: string;
  quantity: number;
  price: number;
};

/** Kunci unit jual baris transaksi/retur. */
export function returnLineKey(productId: string, variantId?: string | null): string {
  return variantId ? `${productId}::${variantId}` : productId;
}

/** Qty yang sudah diretur per unit jual dari dokumen retur sebelumnya. */
export function returnedQtyByLine(
  previousReturns: Pick<SaleReturn, 'items'>[],
): Map<string, number> {
  const map = new Map<string, number>();
  for (const ret of previousReturns) {
    for (const item of ret.items ?? []) {
      const key = returnLineKey(item.productId, item.variantId ?? null);
      map.set(key, (map.get(key) ?? 0) + (item.quantity || 0));
    }
  }
  return map;
}

export type ReturnQtyProblem = { key: string; message: string };

/**
 * Retur tidak boleh melebihi qty beli dikurangi retur sebelumnya,
 * per unit jual (produk+varian). Dipakai server di dalam transaksi
 * yang membaca dokumen retur sebelumnya, jadi anti dobel.
 */
export function returnQtyProblems(
  boughtItems: ReturnableLine[],
  previousReturns: Pick<SaleReturn, 'items'>[],
  requested: { productId: string; variantId?: string; quantity: number }[],
): ReturnQtyProblem[] {
  const bought = new Map<string, { quantity: number; productName: string }>();
  for (const item of boughtItems) {
    const key = returnLineKey(item.productId, item.variantId ?? null);
    const row = bought.get(key) ?? { quantity: 0, productName: item.productName };
    row.quantity += item.quantity;
    bought.set(key, row);
  }
  const already = returnedQtyByLine(previousReturns);
  const problems: ReturnQtyProblem[] = [];
  const requestedByKey = new Map<string, number>();
  for (const item of requested) {
    const key = returnLineKey(item.productId, item.variantId ?? null);
    requestedByKey.set(key, (requestedByKey.get(key) ?? 0) + item.quantity);
  }
  for (const [key, qty] of requestedByKey) {
    const line = bought.get(key);
    if (!line) {
      problems.push({ key, message: 'Item yang diretur tidak ada di transaksi asal.' });
      continue;
    }
    if (!Number.isInteger(qty) || qty < 1) {
      problems.push({ key, message: `${line.productName}: qty retur harus bilangan bulat ≥ 1.` });
      continue;
    }
    const remaining = line.quantity - (already.get(key) ?? 0);
    if (qty > remaining) {
      problems.push({
        key,
        message:
          remaining <= 0
            ? `${line.productName} sudah diretur semua (${line.quantity} dari ${line.quantity}).`
            : `${line.productName}: hanya ${remaining} unit yang masih bisa diretur (beli ${line.quantity}, sudah diretur ${already.get(key) ?? 0}).`,
      });
    }
  }
  return problems;
}

/**
 * Nilai retur proporsional: harga baris yang dibayar x qty, diskalakan
 * faktor total/subtotal transaksi asal agar diskon manual, pajak, dan
 * biaya layanan ikut terbagi adil. Kumulatif tidak pernah melebihi
 * total transaksi: retur terakhir yang menghabiskan semua item
 * mengambil sisa persisnya (tidak ada selisih pembulatan tertinggal).
 */
export function proportionalReturnValue(input: {
  transactionSubtotal: number;
  transactionTotal: number;
  /** Nilai kotor item retur ini (harga bayar x qty). */
  grossValue: number;
  /** Nilai retur kumulatif dokumen sebelumnya. */
  previousReturnValue: number;
  /** True bila sesudah retur ini semua item transaksi habis diretur. */
  completesAllItems: boolean;
}): number {
  const total = Math.max(0, Math.round(input.transactionTotal));
  const previous = Math.min(total, Math.max(0, Math.round(input.previousReturnValue)));
  if (input.completesAllItems) return total - previous;
  const subtotal = Math.max(0, input.transactionSubtotal);
  const factor = subtotal > 0 ? total / subtotal : 1;
  const value = Math.round(Math.max(0, input.grossValue) * factor);
  return Math.min(value, total - previous);
}

/**
 * Penyesuaian poin + token proporsional terhadap nilai NETO retur
 * (returnValue - exchangeValue), dihitung kumulatif agar retur
 * bertahap tidak dobel: target kumulatif sesudah retur ini dikurangi
 * yang sudah disesuaikan dokumen sebelumnya.
 *
 * - Poin didapat ditarik sebesar pointsEarned x (neto kumulatif/total),
 *   dibulatkan; penarikan aktual dibatasi saldo pelanggan (tidak
 *   negatif), kekurangannya dicatat sebagai pointsShortfall.
 * - Poin ditukar dikembalikan dengan proporsi yang sama.
 * - Token biaya transaksi dikembalikan fee x (neto kumulatif/total);
 *   tukar tambah yang neto negatif memotong token tambahan dengan
 *   proporsi yang sama (nilai penjualan bertambah).
 */
export function proportionalPointsToken(input: {
  transactionTotal: number;
  pointsEarned: number;
  pointsRedeemed: number;
  /** Biaya token transaksi asal. */
  tokenFee: number;
  previousNetValue: number;
  netValue: number;
  previousPointsReversed: number;
  previousPointsRestored: number;
  previousTokenAdjustment: number;
  customerPoints: number;
}): {
  pointsReversed: number;
  pointsRestored: number;
  pointsShortfall: number;
  tokenAdjustment: number;
} {
  const total = Math.max(0, input.transactionTotal);
  const ratio = (net: number) => (total > 0 ? net / total : 0);
  const cumulativeNet = input.previousNetValue + input.netValue;

  const targetReversed = Math.round((input.pointsEarned || 0) * ratio(cumulativeNet));
  const wantedReversed = targetReversed - input.previousPointsReversed;
  // Saldo sesudah poin ditukar dikembalikan ikut dihitung agar
  // penarikan tidak membuat poin pelanggan negatif.
  const targetRestored = Math.round((input.pointsRedeemed || 0) * ratio(cumulativeNet));
  const pointsRestored = targetRestored - input.previousPointsRestored;
  const available = Math.max(0, input.customerPoints) + Math.max(0, pointsRestored);
  const pointsReversed = Math.min(Math.max(0, wantedReversed), available);
  const pointsShortfall = Math.max(0, wantedReversed) - pointsReversed;

  const targetToken = (input.tokenFee || 0) * ratio(cumulativeNet);
  const tokenAdjustment = targetToken - input.previousTokenAdjustment;

  return { pointsReversed, pointsRestored, pointsShortfall, tokenAdjustment };
}

/** Penyelesaian uang retur/tukar dari nilai retur vs pengganti. */
export function returnSettlement(input: {
  mode: 'refund' | 'tukar';
  returnValue: number;
  exchangeValue: number;
  method: MoneyMethod;
}): ReturnSettlement {
  const net = Math.round(input.returnValue) - Math.round(input.exchangeValue);
  if (net > 0) return { direction: 'keluar', method: input.method, amount: net };
  if (net < 0) return { direction: 'masuk', method: input.method, amount: -net };
  return { direction: 'nihil', amount: 0 };
}

// --- Shift kasir + buku kas ---

export type CashMovementKind =
  | 'penjualan'
  | 'pelunasan-pending'
  | 'dp-pending'
  | 'retur'
  | 'tukar-tambah'
  | 'refund-penuh'
  | 'pembayaran-piutang';

export const CASH_MOVEMENT_LABELS: Record<CashMovementKind, string> = {
  penjualan: 'Penjualan kasir',
  'pelunasan-pending': 'Pelunasan pending',
  'dp-pending': 'DP pending order',
  retur: 'Retur per item',
  'tukar-tambah': 'Tukar barang (selisih)',
  'refund-penuh': 'Refund transaksi utuh',
  'pembayaran-piutang': 'Pembayaran piutang',
};

export type CashMovement = {
  id: string;
  shiftId?: string;
  cashierUid: string;
  cashierName: string;
  kind: CashMovementKind;
  method: MoneyMethod;
  /** Bertanda: positif masuk ke kas, negatif keluar dari kas. */
  amount: number;
  refType?: string;
  refId?: string;
  note?: string;
  createdAt: string; // ISO 8601
};

export type MethodTotals = { in: number; out: number };

export type ShiftTotals = Record<MoneyMethod, MethodTotals>;

export function emptyShiftTotals(): ShiftTotals {
  return {
    Cash: { in: 0, out: 0 },
    Card: { in: 0, out: 0 },
    QRIS: { in: 0, out: 0 },
    Transfer: { in: 0, out: 0 },
  };
}

export function normalizeShiftTotals(raw: unknown): ShiftTotals {
  const totals = emptyShiftTotals();
  if (raw && typeof raw === 'object') {
    for (const method of MONEY_METHODS) {
      const row = (raw as Record<string, unknown>)[method] as
        | { in?: unknown; out?: unknown }
        | undefined;
      if (row) {
        totals[method] = {
          in: typeof row.in === 'number' && Number.isFinite(row.in) ? row.in : 0,
          out: typeof row.out === 'number' && Number.isFinite(row.out) ? row.out : 0,
        };
      }
    }
  }
  return totals;
}

/** Tambahkan satu gerakan uang ke total per metode (murni). */
export function addMovementToTotals(
  totals: ShiftTotals,
  method: MoneyMethod,
  amount: number,
): ShiftTotals {
  const next = normalizeShiftTotals(totals);
  if (amount >= 0) next[method].in += amount;
  else next[method].out += -amount;
  return next;
}

export type CashierShift = {
  id: string;
  cashierUid: string;
  cashierName: string;
  status: 'terbuka' | 'ditutup';
  openingCash: number;
  openedAt: string; // ISO 8601
  totals: ShiftTotals;
  movementCount: number;
  note?: string;
  closedAt?: string;
  closedByUid?: string;
  closedByName?: string;
  /** Uang fisik tunai hasil hitung saat tutup. */
  countedCash?: number;
  /** Tunai yang seharusnya ada: modal + tunai masuk - tunai keluar. */
  expectedCash?: number;
  /** countedCash - expectedCash (negatif = kurang). */
  cashDifference?: number;
  closeNote?: string;
};

/**
 * Rekonsiliasi tutup shift: tunai seharusnya = modal awal + tunai
 * masuk - tunai keluar (retur/refund tunai). Metode non-tunai
 * (QRIS/kartu/transfer) dilaporkan terpisah sebagai neto, tidak
 * ikut hitungan uang fisik laci.
 */
export function shiftReconciliation(input: {
  openingCash: number;
  totals: ShiftTotals;
  countedCash: number;
}): {
  expectedCash: number;
  cashDifference: number;
  netByMethod: Record<MoneyMethod, number>;
} {
  const totals = normalizeShiftTotals(input.totals);
  const netByMethod = {} as Record<MoneyMethod, number>;
  for (const method of MONEY_METHODS) {
    netByMethod[method] = totals[method].in - totals[method].out;
  }
  const expectedCash = Math.round(input.openingCash) + netByMethod.Cash;
  return {
    expectedCash,
    cashDifference: Math.round(input.countedCash) - expectedCash,
    netByMethod,
  };
}

// --- Piutang pelanggan (transaksi Belum Dibayar, bayar sebagian) ---

export type TransactionPayment = {
  amount: number;
  method: MoneyMethod;
  at: string; // ISO 8601
  byUid: string;
  byName: string;
  shiftId?: string;
  cashReceived?: number;
  changeAmount?: number;
};

export function transactionPaidAmount(payments: Pick<TransactionPayment, 'amount'>[] | undefined): number {
  return (payments ?? []).reduce((sum, payment) => sum + (payment.amount || 0), 0);
}

export function transactionRemainingAmount(input: {
  totalAmount: number;
  payments?: Pick<TransactionPayment, 'amount'>[];
}): number {
  return Math.max(0, Math.round(input.totalAmount) - transactionPaidAmount(input.payments));
}

export type PiutangPaymentCheck =
  | { ok: true; amount: number; remainingAfter: number; settled: boolean }
  | { ok: false; error: string };

/** Pembayaran piutang: positif, bulat, tidak melebihi sisa. */
export function validatePiutangPayment(
  input: { totalAmount: number; payments?: Pick<TransactionPayment, 'amount'>[] },
  amount: unknown,
): PiutangPaymentCheck {
  const remaining = transactionRemainingAmount(input);
  if (remaining <= 0) return { ok: false, error: 'Transaksi ini sudah lunas.' };
  const value =
    amount === undefined || amount === null || amount === '' ? remaining : amount;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value <= 0
  ) {
    return { ok: false, error: 'Nominal pembayaran harus bilangan bulat > 0.' };
  }
  if (value > remaining) {
    return {
      ok: false,
      error: `Pembayaran melebihi sisa piutang Rp ${remaining.toLocaleString('id-ID')}.`,
    };
  }
  return {
    ok: true,
    amount: value,
    remainingAfter: remaining - value,
    settled: remaining - value === 0,
  };
}

// --- Peringatan stok menipis ---

export type LowStockUnit = {
  productId: string;
  productName: string;
  variantId?: string;
  variantName?: string;
  available: number;
  minStock: number;
};

/**
 * Unit jual yang stok tersedianya (fisik - reservasi) di bawah atau
 * sama dengan stok minimumnya. minStock kosong/0 = tidak dipantau.
 */
export function lowStockUnits(
  products: {
    id: string;
    name: string;
    stock?: number;
    reservedStock?: number;
    minStock?: number;
    variants?: {
      id: string;
      name: string;
      stock?: number;
      reservedStock?: number;
      minStock?: number;
    }[];
  }[],
): LowStockUnit[] {
  const units: LowStockUnit[] = [];
  for (const product of products) {
    const variants = Array.isArray(product.variants) ? product.variants : [];
    if (variants.length > 0) {
      for (const variant of variants) {
        const minStock = Math.floor(variant.minStock ?? 0);
        if (minStock <= 0) continue;
        const available = Math.max(
          0,
          Math.floor(variant.stock ?? 0) - Math.floor(variant.reservedStock ?? 0),
        );
        if (available <= minStock) {
          units.push({
            productId: product.id,
            productName: product.name,
            variantId: variant.id,
            variantName: variant.name,
            available,
            minStock,
          });
        }
      }
    } else {
      const minStock = Math.floor(product.minStock ?? 0);
      if (minStock <= 0) continue;
      const available = Math.max(
        0,
        Math.floor(product.stock ?? 0) - Math.floor(product.reservedStock ?? 0),
      );
      if (available <= minStock) {
        units.push({
          productId: product.id,
          productName: product.name,
          available,
          minStock,
        });
      }
    }
  }
  return units.sort((a, b) => a.available - b.available || a.productName.localeCompare(b.productName));
}
