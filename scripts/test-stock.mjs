// Uji logika murni riwayat stok/opname/pembelian/hutang retail.
// Jalankan: npm run test:stock
import assert from 'node:assert/strict';
import {
  aggregateVariantCost,
  opnameDifference,
  opnameProblems,
  purchaseDebt,
  purchaseItemsTotal,
  supplierDebtSummary,
  validatePurchasePayment,
  weightedAverageCost,
} from '../src/lib/stock.ts';

// Selisih opname: fisik - sistem.
assert.equal(opnameDifference(10, 10), 0);
assert.equal(opnameDifference(10, 7), -3);
assert.equal(opnameDifference(10, 12), 2);

// Batas reservasi: hitungan di bawah reservedStock = bermasalah.
const items = [
  { productName: 'Kemeja', variantName: 'M — Hitam', countedStock: 2 },
  { productName: 'Celana', countedStock: 5 },
  { productName: 'Topi', countedStock: -1 },
];
let problems = opnameProblems(items, [3, 5, 0]);
assert.equal(problems.length, 2);
assert.equal(problems[0].index, 0);
assert.match(problems[0].message, /direservasi pending/);
assert.equal(problems[1].index, 2);
// Hitungan persis sebesar reservasi boleh.
assert.equal(opnameProblems([{ productName: 'A', countedStock: 3 }], [3]).length, 0);

// Modal rata-rata tertimbang.
assert.equal(weightedAverageCost(10, 50000, 10, 60000), 55000);
assert.equal(weightedAverageCost(3, 10000, 1, 20000), 12500);
assert.equal(weightedAverageCost(0, 50000, 5, 60000), 60000); // stok lama habis
assert.equal(weightedAverageCost(10, 0, 5, 60000), 60000); // modal lama belum diketahui
assert.equal(weightedAverageCost(10, 50000, 0, 60000), 50000); // tidak ada barang masuk
assert.equal(weightedAverageCost(1, 10000, 2, 10001), 10001); // pembulatan rupiah

// Agregat modal varian tertimbang stok.
assert.equal(
  aggregateVariantCost([
    { stock: 10, costPrice: 50000 },
    { stock: 10, costPrice: 60000 },
  ]),
  55000,
);
assert.equal(aggregateVariantCost([{ stock: 0, costPrice: 50000 }, { stock: 0, costPrice: 60000 }]), 55000);
assert.equal(aggregateVariantCost([{ stock: 5 }]), 0);

// Total pembelian + hutang/pembayaran sebagian.
assert.equal(purchaseItemsTotal([{ quantity: 2, unitCost: 50000 }, { quantity: 3, unitCost: 10000 }]), 130000);
let debt = purchaseDebt({ totalAmount: 1000000, payments: [] });
assert.deepEqual([debt.paidAmount, debt.remainingAmount, debt.paymentStatus], [0, 1000000, 'belum-bayar']);
debt = purchaseDebt({ totalAmount: 1000000, payments: [{ amount: 400000 }, { amount: 250000 }] });
assert.deepEqual([debt.paidAmount, debt.remainingAmount, debt.paymentStatus], [650000, 350000, 'sebagian']);
debt = purchaseDebt({ totalAmount: 1000000, payments: [{ amount: 1000000 }] });
assert.deepEqual([debt.remainingAmount, debt.paymentStatus], [0, 'lunas']);

// Validasi pembayaran: tidak boleh melebihi sisa, nol, atau pecahan.
assert.equal(validatePurchasePayment(1000000, [{ amount: 400000 }], 600000).ok, true);
assert.equal(validatePurchasePayment(1000000, [{ amount: 400000 }], 600001).ok, false);
assert.equal(validatePurchasePayment(1000000, [], 0).ok, false);
assert.equal(validatePurchasePayment(1000000, [], 100.5).ok, false);
assert.equal(validatePurchasePayment(1000000, [{ amount: 1000000 }], 1).ok, false);

// Ringkasan hutang per supplier (dibatalkan tidak dihitung).
const summary = supplierDebtSummary([
  { supplierId: 's1', supplierName: 'CV A', totalAmount: 1000000, payments: [{ amount: 400000 }], status: 'diterima' },
  { supplierId: 's1', supplierName: 'CV A', totalAmount: 500000, payments: [{ amount: 500000 }], status: 'diterima' },
  { supplierId: 's2', supplierName: 'PT B', totalAmount: 2000000, payments: [], status: 'dipesan' },
  { supplierId: 's2', supplierName: 'PT B', totalAmount: 999000, payments: [], status: 'dibatalkan' },
]);
assert.equal(summary[0].supplierId, 's2'); // sisa terbesar di atas
assert.equal(summary[0].remainingAmount, 2000000);
assert.equal(summary[1].supplierId, 's1');
assert.deepEqual(
  [summary[1].totalPurchases, summary[1].paidAmount, summary[1].remainingAmount, summary[1].unpaidCount],
  [1500000, 900000, 600000, 1],
);

console.log('test-stock: semua lolos');
