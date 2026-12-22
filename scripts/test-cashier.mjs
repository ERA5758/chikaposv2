// Uji logika murni retur per item, shift kasir, uang diterima/
// kembalian, piutang pelanggan, dan stok menipis retail.
// Jalankan: npm run test:cashier
import assert from 'node:assert/strict';
import {
  addMovementToTotals,
  emptyShiftTotals,
  lowStockUnits,
  proportionalPointsToken,
  proportionalReturnValue,
  quickCashAmounts,
  returnQtyProblems,
  returnSettlement,
  shiftReconciliation,
  transactionRemainingAmount,
  validateCashTender,
  validatePiutangPayment,
} from '../src/lib/cashier.ts';

// --- Uang diterima + kembalian ---
assert.deepEqual(validateCashTender(75000, 100000), {
  ok: true,
  cashReceived: 100000,
  changeAmount: 25000,
});
assert.deepEqual(validateCashTender(75000, 75000), {
  ok: true,
  cashReceived: 75000,
  changeAmount: 0,
});
// Tidak dikirim (klien lama) = pas; kurang/pecahan ditolak.
assert.deepEqual(validateCashTender(75000, undefined), {
  ok: true,
  cashReceived: 75000,
  changeAmount: 0,
});
assert.equal(validateCashTender(75000, 50000).ok, false);
assert.equal(validateCashTender(75000, 75000.5).ok, false);
assert.equal(validateCashTender(0, 0).ok, true);
assert.deepEqual(quickCashAmounts(75000), [75000, 80000, 100000]);
assert.deepEqual(quickCashAmounts(12345), [12345, 15000, 20000, 50000, 100000]);
assert.deepEqual(quickCashAmounts(100000), [100000]);

// --- Batas qty retur ---
const bought = [
  { productId: 'p1', variantId: 'v1', productName: 'Kemeja — M', quantity: 3, price: 100000 },
  { productId: 'p2', productName: 'Celana', quantity: 1, price: 150000 },
];
const previous = [
  { items: [{ productId: 'p1', variantId: 'v1', quantity: 2 }] },
];
assert.equal(
  returnQtyProblems(bought, previous, [{ productId: 'p1', variantId: 'v1', quantity: 1 }]).length,
  0,
);
// Melebihi sisa (beli 3, sudah retur 2, minta 2 lagi) ditolak.
let problems = returnQtyProblems(bought, previous, [
  { productId: 'p1', variantId: 'v1', quantity: 2 },
]);
assert.equal(problems.length, 1);
assert.match(problems[0].message, /hanya 1 unit/);
// Baris dobel dalam satu permintaan digabung sebelum dicek.
problems = returnQtyProblems(bought, [], [
  { productId: 'p2', quantity: 1 },
  { productId: 'p2', quantity: 1 },
]);
assert.equal(problems.length, 1);
// Item yang tidak dibeli ditolak; varian lain tidak ikut terhitung.
problems = returnQtyProblems(bought, [], [{ productId: 'p1', variantId: 'v2', quantity: 1 }]);
assert.equal(problems.length, 1);
assert.match(problems[0].message, /tidak ada di transaksi/);

// --- Nilai retur proporsional ---
// Subtotal 450rb, diskon+pajak membuat total 405rb (faktor 0,9).
assert.equal(
  proportionalReturnValue({
    transactionSubtotal: 450000,
    transactionTotal: 405000,
    grossValue: 100000,
    previousReturnValue: 0,
    completesAllItems: false,
  }),
  90000,
);
// Retur terakhir mengambil sisa persis total (anti selisih bulat).
assert.equal(
  proportionalReturnValue({
    transactionSubtotal: 100000,
    transactionTotal: 99999,
    grossValue: 33333,
    previousReturnValue: 66666,
    completesAllItems: true,
  }),
  33333,
);
// Kumulatif tidak pernah melebihi total.
assert.equal(
  proportionalReturnValue({
    transactionSubtotal: 100000,
    transactionTotal: 100000,
    grossValue: 80000,
    previousReturnValue: 50000,
    completesAllItems: false,
  }),
  50000,
);

// --- Poin + token proporsional ---
// Total 200rb, poin didapat 20, ditukar 10, token 1. Retur neto
// 50rb (25%): tarik 5 poin, kembalikan 3 (2,5 dibulatkan), token 0,25.
let adj = proportionalPointsToken({
  transactionTotal: 200000,
  pointsEarned: 20,
  pointsRedeemed: 10,
  tokenFee: 1,
  previousNetValue: 0,
  netValue: 50000,
  previousPointsReversed: 0,
  previousPointsRestored: 0,
  previousTokenAdjustment: 0,
  customerPoints: 100,
});
assert.deepEqual(
  [adj.pointsReversed, adj.pointsRestored, adj.pointsShortfall, adj.tokenAdjustment],
  [5, 3, 0, 0.25],
);
// Retur kedua 50rb lagi: kumulatif 50%, tidak dobel.
adj = proportionalPointsToken({
  transactionTotal: 200000,
  pointsEarned: 20,
  pointsRedeemed: 10,
  tokenFee: 1,
  previousNetValue: 50000,
  netValue: 50000,
  previousPointsReversed: 5,
  previousPointsRestored: 3,
  previousTokenAdjustment: 0.25,
  customerPoints: 98,
});
assert.deepEqual(
  [adj.pointsReversed, adj.pointsRestored, adj.tokenAdjustment],
  [5, 2, 0.25],
);
// Saldo poin kurang: penarikan dibatasi, kekurangan dicatat,
// poin tidak negatif.
adj = proportionalPointsToken({
  transactionTotal: 200000,
  pointsEarned: 20,
  pointsRedeemed: 0,
  tokenFee: 1,
  previousNetValue: 0,
  netValue: 200000,
  previousPointsReversed: 0,
  previousPointsRestored: 0,
  previousTokenAdjustment: 0,
  customerPoints: 7,
});
assert.deepEqual([adj.pointsReversed, adj.pointsShortfall], [7, 13]);
// Tukar tambah neto negatif: token dipotong proporsional.
adj = proportionalPointsToken({
  transactionTotal: 100000,
  pointsEarned: 10,
  pointsRedeemed: 0,
  tokenFee: 0.5,
  previousNetValue: 0,
  netValue: -50000,
  previousPointsReversed: 0,
  previousPointsRestored: 0,
  previousTokenAdjustment: 0,
  customerPoints: 50,
});
assert.equal(adj.tokenAdjustment, -0.25);
assert.equal(adj.pointsReversed, 0);

// --- Penyelesaian uang retur/tukar ---
assert.deepEqual(
  returnSettlement({ mode: 'refund', returnValue: 90000, exchangeValue: 0, method: 'Cash' }),
  { direction: 'keluar', method: 'Cash', amount: 90000 },
);
assert.deepEqual(
  returnSettlement({ mode: 'tukar', returnValue: 90000, exchangeValue: 120000, method: 'QRIS' }),
  { direction: 'masuk', method: 'QRIS', amount: 30000 },
);
assert.deepEqual(
  returnSettlement({ mode: 'tukar', returnValue: 90000, exchangeValue: 90000, method: 'Cash' }),
  { direction: 'nihil', amount: 0 },
);

// --- Rekonsiliasi shift ---
let totals = emptyShiftTotals();
totals = addMovementToTotals(totals, 'Cash', 300000); // penjualan tunai
totals = addMovementToTotals(totals, 'Cash', -50000); // retur tunai
totals = addMovementToTotals(totals, 'QRIS', 200000);
totals = addMovementToTotals(totals, 'Transfer', 100000);
totals = addMovementToTotals(totals, 'Card', -20000); // refund kartu
const reconciliation = shiftReconciliation({
  openingCash: 200000,
  totals,
  countedCash: 445000,
});
// Tunai seharusnya = modal 200rb + masuk 300rb - keluar 50rb.
assert.equal(reconciliation.expectedCash, 450000);
assert.equal(reconciliation.cashDifference, -5000);
assert.deepEqual(reconciliation.netByMethod, {
  Cash: 250000,
  Card: -20000,
  QRIS: 200000,
  Transfer: 100000,
});
// Hitung pas = selisih nol.
assert.equal(
  shiftReconciliation({ openingCash: 200000, totals, countedCash: 450000 }).cashDifference,
  0,
);

// --- Piutang pelanggan ---
const piutang = {
  totalAmount: 300000,
  payments: [{ amount: 100000 }, { amount: 50000 }],
};
assert.equal(transactionRemainingAmount(piutang), 150000);
assert.deepEqual(validatePiutangPayment(piutang, 150000), {
  ok: true,
  amount: 150000,
  remainingAfter: 0,
  settled: true,
});
assert.equal(validatePiutangPayment(piutang, 150001).ok, false);
assert.equal(validatePiutangPayment(piutang, 0).ok, false);
// Nominal kosong = bayar sisa penuh.
assert.equal(validatePiutangPayment(piutang, undefined).amount, 150000);
assert.equal(
  validatePiutangPayment({ totalAmount: 100000, payments: [{ amount: 100000 }] }, 1).ok,
  false,
);

// --- Stok menipis ---
const low = lowStockUnits([
  { id: 'a', name: 'A', stock: 5, reservedStock: 2, minStock: 3 }, // tersedia 3 <= 3
  { id: 'b', name: 'B', stock: 10, minStock: 3 }, // aman
  { id: 'c', name: 'C', stock: 0, minStock: 0 }, // tidak dipantau
  {
    id: 'd',
    name: 'D',
    stock: 99,
    variants: [
      { id: 'd1', name: 'M', stock: 1, minStock: 2 },
      { id: 'd2', name: 'L', stock: 9, minStock: 2 },
    ],
  },
]);
assert.equal(low.length, 2);
assert.equal(low[0].variantId, 'd1');
assert.equal(low[1].productId, 'a');
assert.equal(low[1].available, 3);

console.log('test-cashier: semua lolos');
