// Uji logika murni pending order retail tanpa Firebase sungguhan.
// Jalankan: npm run test:pending-order
import assert from 'node:assert/strict';
import {
  availableStock,
  canTransitionPending,
  claimState,
  computeExpiresAt,
  isPendingExpired,
  paidAmountOf,
  pendingExpiryDays,
  readyStatusFor,
  remainingAmountOf,
  validateDownPayment,
} from '../src/lib/pending-order.ts';
import { validateCatalogOrder } from '../src/lib/server/catalog-order.ts';

// Transisi status bertahap.
assert.equal(canTransitionPending('Baru', 'Disiapkan'), true);
assert.equal(canTransitionPending('Baru', 'Siap Diambil'), true);
assert.equal(canTransitionPending('Disiapkan', 'Siap Dikirim'), true);
assert.equal(canTransitionPending('Siap Diambil', 'Selesai'), true);
assert.equal(canTransitionPending('Baru', 'Selesai'), false);
assert.equal(canTransitionPending('Selesai', 'Baru'), false);
assert.equal(canTransitionPending('Batal', 'Disiapkan'), false);
assert.equal(canTransitionPending('Disiapkan', 'Baru'), false);
assert.equal(readyStatusFor('Dikirim Toko'), 'Siap Dikirim');
assert.equal(readyStatusFor('Ambil Sendiri'), 'Siap Diambil');

// Reservasi: tersedia = fisik - reservasi, tidak pernah negatif.
assert.equal(availableStock({ stock: 5, reservedStock: 2 }), 3);
assert.equal(availableStock({ stock: 5 }), 5);
assert.equal(availableStock({ stock: 2, reservedStock: 5 }), 0);
assert.equal(availableStock({}), 0);

// Validator katalog menolak pesanan melebihi stok tersedia
// (unit yang direservasi pending lain tidak bisa dipesan lagi).
const products = new Map([['p1', { name: 'Kemeja', price: 100000, stock: 5, reservedStock: 4 }]]);
assert.equal(validateCatalogOrder([{ productId: 'p1', quantity: 1 }], products, null).totalAmount, 100000);
assert.throws(() => validateCatalogOrder([{ productId: 'p1', quantity: 2 }], products, null));

// DP dan sisa bayar.
const order = { totalAmount: 230000, downPayments: [{ amount: 50000 }, { amount: 30000 }] };
assert.equal(paidAmountOf(order), 80000);
assert.equal(remainingAmountOf(order), 150000);
assert.equal(remainingAmountOf({ totalAmount: 100000 }), 100000);
assert.deepEqual(validateDownPayment(order, 150000), { ok: true, amount: 150000, remainingAfter: 0 });
assert.equal(validateDownPayment(order, 150001).ok, false);
assert.equal(validateDownPayment(order, 0).ok, false);
assert.equal(validateDownPayment(order, -1000).ok, false);
assert.equal(validateDownPayment({ totalAmount: 100000, downPayments: [{ amount: 100000 }] }, 1000).ok, false);

// Tenggat ambil.
assert.equal(pendingExpiryDays(null), 3);
assert.equal(pendingExpiryDays({ pendingOrderExpiryDays: 7 }), 7);
assert.equal(pendingExpiryDays({ pendingOrderExpiryDays: 0 }), 3);
assert.equal(pendingExpiryDays({ pendingOrderExpiryDays: 99 }), 3);
const created = new Date('2026-12-22T00:00:00.000Z');
assert.equal(computeExpiresAt(created, 3), '2026-12-25T00:00:00.000Z');
assert.equal(
  isPendingExpired({ status: 'Baru', expiresAt: '2026-12-25T00:00:00.000Z' }, new Date('2026-12-25T00:00:01.000Z')),
  true,
);
assert.equal(
  isPendingExpired({ status: 'Siap Diambil', expiresAt: '2026-12-25T00:00:00.000Z' }, new Date('2026-12-24T00:00:00.000Z')),
  false,
);
// Status akhir tidak kedaluwarsa; pending lama tanpa expiresAt
// dihitung dari createdAt + tenggat default.
assert.equal(
  isPendingExpired({ status: 'Selesai', expiresAt: '2026-12-20T00:00:00.000Z' }, new Date('2026-12-22T00:00:00.000Z')),
  false,
);
assert.equal(
  isPendingExpired({ status: 'Baru', createdAt: '2026-12-18T00:00:00.000Z' }, new Date('2026-12-22T00:00:00.000Z')),
  true,
);

// Klaim kasir: bebas / milik sendiri / kasir lain / kedaluwarsa klaim.
const now = new Date('2026-12-22T10:00:00.000Z');
assert.equal(claimState({}, 'u1', now), 'free');
assert.equal(claimState({ claimedBy: 'u1', claimedAt: '2026-12-22T09:50:00.000Z' }, 'u1', now), 'mine');
assert.equal(claimState({ claimedBy: 'u2', claimedAt: '2026-12-22T09:50:00.000Z' }, 'u1', now), 'other');
assert.equal(claimState({ claimedBy: 'u2', claimedAt: '2026-12-22T09:00:00.000Z' }, 'u1', now), 'free');

console.log('test-pending-order: semua lolos');
