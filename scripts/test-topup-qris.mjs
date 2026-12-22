// Uji kode unik retail + pencocokan mutasi GoPay.
// Jalankan: npm run test:topup-qris
import assert from 'node:assert/strict';
import {
  isRetailTopUpAmount,
  pickRetailUniqueCode,
  RETAIL_UNIQUE_CODE_MIN,
  RETAIL_UNIQUE_CODE_MAX,
} from '../src/lib/topup-unique.ts';
import { mutationMatchesTopUp, normalizeGopayMerchantMutation } from '../src/lib/gopay-mutation.ts';

// Nominal top-up retail wajib kelipatan Rp10.000.
assert.equal(isRetailTopUpAmount(50000), true);
assert.equal(isRetailTopUpAmount(10000), true);
assert.equal(isRetailTopUpAmount(57000), false);
assert.equal(isRetailTopUpAmount(0), false);
assert.equal(isRetailTopUpAmount(50000.5), false);

// Kode unik selalu di rentang retail 7000..7999 (terpisah dari
// MiraTrade 1..999 dan F&B 100..999).
for (let i = 0; i < 200; i++) {
  const picked = pickRetailUniqueCode(50000, new Set());
  assert.ok(picked.uniqueCode >= RETAIL_UNIQUE_CODE_MIN && picked.uniqueCode <= RETAIL_UNIQUE_CODE_MAX);
  assert.equal(picked.totalAmount, 50000 + picked.uniqueCode);
  assert.ok(picked.totalAmount % 10000 >= 7000);
}

// Nominal yang sudah terkunci pengajuan pending dilewati.
const first = pickRetailUniqueCode(50000, new Set(), () => 0);
assert.equal(first.uniqueCode, 7000);
const second = pickRetailUniqueCode(50000, new Set([first.totalAmount]), () => 0);
assert.equal(second.uniqueCode, 7001);
assert.notEqual(second.totalAmount, first.totalAmount);

// Rentang habis -> null; nominal tidak sah -> null.
const allUsed = new Set(Array.from({ length: 1000 }, (_, i) => 50000 + 7000 + i));
assert.equal(pickRetailUniqueCode(50000, allUsed), null);
assert.equal(pickRetailUniqueCode(57000, new Set()), null);

// Normalisasi mutasi: gross_amount sen, hanya settlement/capture.
const mutation = normalizeGopayMerchantMutation({
  id: 'mut-1',
  transaction_status: 'SETTLEMENT',
  gross_amount: 5700000,
  transaction_time: '2026-12-22T06:00:00.000Z',
  payment_type: 'QRIS',
});
assert.equal(mutation.amountIdr, 57000);
assert.equal(normalizeGopayMerchantMutation({ id: 'x', transaction_status: 'PENDING', gross_amount: 5700000, transaction_time: '2026-12-22T06:00:00Z' }), null);
assert.equal(normalizeGopayMerchantMutation(null), null);

// Pencocokan: nominal persis + jendela waktu sejak pengajuan.
const requestedAtMs = Date.parse('2026-12-22T05:55:00.000Z');
assert.equal(mutationMatchesTopUp(mutation, { totalAmount: 57000, requestedAtMs }), true);
assert.equal(mutationMatchesTopUp(mutation, { totalAmount: 57123, requestedAtMs }), false);
assert.equal(mutationMatchesTopUp(mutation, { totalAmount: 57000, requestedAtMs: requestedAtMs + 60 * 60_000 }), false);
assert.equal(mutationMatchesTopUp(mutation, { totalAmount: 57000, requestedAtMs: requestedAtMs - 8 * 24 * 60 * 60_000 }), false);

console.log('Semua uji kode unik retail + mutasi GoPay lolos.');
