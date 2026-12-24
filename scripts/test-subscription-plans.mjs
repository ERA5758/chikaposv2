// Tes logika harga resmi: node --experimental-strip-types scripts/test-subscription-plans.mjs
import assert from 'node:assert';
import {
  SUBSCRIPTION_PLANS, planById, planPriceRp, planPriceLegacyTokens,
  legacyTokensToRp, decideUsage, TOPUP_MIN_RP, OVERAGE_RP, TRIAL_DAYS,
} from '../src/lib/subscription-plans.ts';

const [starter, growth, bisnis] = SUBSCRIPTION_PLANS;
assert.equal(starter.pricePerOutletMonthlyRp, 49000);
assert.equal(growth.pricePerOutletMonthlyRp, 129000);
assert.equal(bisnis.pricePerOutletMonthlyRp, 299000);
assert.equal(starter.whatsappQuotaMonthly, 300);
assert.equal(starter.aiQuotaMonthly, 0);
assert.equal(growth.aiQuotaMonthly, 1000);
assert.equal(growth.whatsappQuotaMonthly, 1500);
assert.equal(bisnis.aiQuotaMonthly, 3000);
assert.equal(bisnis.maxOutlets, 3);
assert.equal(TRIAL_DAYS, 14);
assert.equal(TOPUP_MIN_RP, 25000);
assert.deepEqual(OVERAGE_RP, { whatsapp: 20, ai: 150 });

// Tahunan bayar 10 bulan; Bisnis per outlet maks 3.
assert.equal(planPriceRp(growth, 1, 'yearly'), 1290000);
assert.equal(planPriceRp(bisnis, 3, 'monthly'), 897000);
assert.equal(planPriceRp(bisnis, 9, 'monthly'), 897000);
assert.equal(planPriceRp(starter, 5, 'monthly'), 49000);

// Token lama tidak hangus: 49 token = Starter sebulan.
assert.equal(legacyTokensToRp(49), 49000);
assert.equal(planPriceLegacyTokens(starter, 1, 'monthly'), 49);
assert.equal(planPriceLegacyTokens(bisnis, 2, 'yearly'), 5980);

// Gerbang kuota.
assert.deepEqual(
  decideUsage({ plan: growth, planActive: true, kind: 'ai', usedThisPeriod: 999, balanceRp: 0 }),
  { allowed: true, source: 'quota', chargeRp: 0 });
assert.deepEqual(
  decideUsage({ plan: growth, planActive: true, kind: 'ai', usedThisPeriod: 1000, balanceRp: 150 }),
  { allowed: true, source: 'overage', chargeRp: 150 });
assert.equal(
  decideUsage({ plan: starter, planActive: true, kind: 'ai', usedThisPeriod: 0, balanceRp: 999999 }).allowed,
  false);
assert.deepEqual(
  decideUsage({ plan: starter, planActive: true, kind: 'whatsapp', usedThisPeriod: 300, balanceRp: 20 }),
  { allowed: true, source: 'overage', chargeRp: 20 });
assert.equal(
  decideUsage({ plan: null, planActive: false, kind: 'whatsapp', usedThisPeriod: 0, balanceRp: 0 }).allowed,
  false);
assert.equal(planById('growth')?.name, 'Growth');
assert.equal(planById('nope'), null);
console.log('test-subscription-plans: OK');
