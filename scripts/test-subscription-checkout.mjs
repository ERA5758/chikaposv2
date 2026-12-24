// Tes checkout QRIS langganan sekali klik: harga resmi, token halaman
// bayar, bingkai QRIS, masa berlaku, dan env yang kurang.
// Jalankan: npm run test:subscription-checkout
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CHECKOUT_TTL_MS,
  PLATFORM_QRIS_KOP,
  QRIS_FRAME_FOOTER,
  checkoutNewExpiry,
  qrisFrameSvg,
  signSubscriptionPayToken,
  subscriptionOrderCode,
  validateSubscriptionCheckout,
  verifySubscriptionPayToken,
} from '../src/lib/subscription-checkout.ts';
import { missingPaymentHubEnv } from '../src/lib/server/payment-hub.ts';

// Harga resmi 49/129/299 per outlet; tahunan bayar 10 bulan masa 12.
assert.deepEqual(validateSubscriptionCheckout({ planId: 'starter' }), {
  ok: true, planId: 'starter', planName: 'Starter', billing: 'monthly',
  outlets: 1, months: 1, amount: 49000,
});
assert.equal(validateSubscriptionCheckout({ planId: 'growth', billing: 'yearly' }).amount, 1290000);
assert.equal(validateSubscriptionCheckout({ planId: 'growth', billing: 'yearly' }).months, 12);
assert.equal(validateSubscriptionCheckout({ planId: 'bisnis', outlets: 3 }).amount, 897000);
assert.equal(validateSubscriptionCheckout({ planId: 'bisnis', outlets: 99 }).amount, 897000);
assert.equal(validateSubscriptionCheckout({ planId: 'starter', outlets: 3 }).amount, 49000);
// Harga kiriman klien diabaikan.
assert.equal(validateSubscriptionCheckout({ planId: 'starter', amount: 1 }).amount, 49000);
assert.equal(validateSubscriptionCheckout({ planId: 'trial14' }).ok, false);
assert.equal(validateSubscriptionCheckout(null).ok, false);

// Perpanjangan dari sisa masa berjalan; kedaluwarsa dari sekarang.
const now = new Date('2026-12-24T08:00:00.000Z');
assert.equal(checkoutNewExpiry('2027-01-10T08:00:00.000Z', 1, now), '2027-02-10T08:00:00.000Z');
assert.equal(checkoutNewExpiry('2026-01-01T08:00:00.000Z', 12, now), '2027-12-24T08:00:00.000Z');
assert.equal(checkoutNewExpiry(undefined, 1, new Date('2026-01-31T08:00:00.000Z')), '2026-02-28T08:00:00.000Z');

// Token halaman bayar: sah, kedaluwarsa bersama QRIS 1x24 jam, anti-ubah.
assert.equal(CHECKOUT_TTL_MS, 24 * 60 * 60_000);
const exp = now.getTime() + CHECKOUT_TTL_MS;
const token = signSubscriptionPayToken('subr_abc123', exp, 'material-uji');
assert.deepEqual(verifySubscriptionPayToken(token, 'material-uji', now.getTime()), {
  orderId: 'subr_abc123', expired: false,
});
assert.equal(verifySubscriptionPayToken(token, 'material-uji', exp + 1).expired, true);
assert.equal(verifySubscriptionPayToken(token, 'material-lain', now.getTime()), null);
assert.equal(verifySubscriptionPayToken(`${token}x`, 'material-uji', now.getTime()), null);
assert.equal(verifySubscriptionPayToken(token, '', now.getTime()), null);
assert.equal(subscriptionOrderCode('subr_abc123def456'), 'SUB-ABC123DEF4');

// Bingkai QRIS: kop produk, footer persis, total persis + kode unik.
assert.equal(PLATFORM_QRIS_KOP, 'Chika POS');
assert.equal(QRIS_FRAME_FOOTER, 'System SaaS by MiraHub');
const svg = qrisFrameSvg(
  {
    storeName: 'Toko Berkah',
    detailLabel: 'Langganan Chika POS Growth bulanan',
    orderCode: 'SUB-ABC123DEF4',
    amount: 129000,
    amountPayable: 129321,
    uniqueCode: 321,
    expiresLabel: '25 Desember 2026 pukul 15.14 WIB',
  },
  '<svg x="170" y="282" width="560" height="560"></svg>',
);
assert.match(svg, />Chika POS</);
assert.match(svg, /System SaaS by MiraHub/);
assert.match(svg, /Rp129\.321/);
assert.match(svg, /kode unik 321/);
assert.match(svg, /Berlaku 1x24 jam/);
assert.doesNotMatch(svg, /MiraPay|MiraWA/);

// Env checkout yang kurang dilaporkan namanya saja.
assert.deepEqual(missingPaymentHubEnv({}), [
  'PAYMENT_HUB_URL', 'PAYMENT_HUB_API_KEY', 'PAYMENT_HUB_WEBHOOK_SECRET',
]);
assert.deepEqual(
  missingPaymentHubEnv({ PAYMENT_HUB_URL: 'https://hub.example', PAYMENT_HUB_API_KEY: 'x' }),
  ['PAYMENT_HUB_WEBHOOK_SECRET'],
);

// Permukaan tenant/publik checkout bersih dari nama internal.
for (const file of [
  'src/components/dashboard/subscription-plans-card.tsx',
  'src/app/bayar-langganan/[token]/page.tsx',
  'src/lib/subscription-checkout.ts',
  'src/lib/server/subscription-checkout.ts',
]) {
  assert.doesNotMatch(readFileSync(file, 'utf8'), /MiraPay|MiraWA/, file);
}

console.log('test-subscription-checkout: OK');
