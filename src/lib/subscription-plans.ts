// Harga resmi Chika POS (F&B & retail) — sumber kebenaran tunggal.
// Paket per outlet per bulan; tahunan bayar 10 bulan.
// Kelebihan kuota memakai saldo token bersama (top-up min Rp25.000):
// WhatsApp Rp20/pesan, balasan AI Rp150/balasan.
// Token lama tenant TIDAK hangus: 1 token lama = Rp1.000 saldo,
// langsung bisa dipakai membayar paket maupun kelebihan kuota
// (Starter Rp49.000 = 49 token lama, dst).

export type SubscriptionPlanId = 'starter' | 'growth' | 'bisnis';
export type BillingCycle = 'monthly' | 'yearly';
export type UsageKind = 'whatsapp' | 'ai';

export type SubscriptionPlan = {
  id: SubscriptionPlanId;
  name: string;
  /** Harga per outlet per bulan (Rp). */
  pricePerOutletMonthlyRp: number;
  /** Outlet maksimum dalam satu langganan. */
  maxOutlets: number;
  /** Kuota pesan WhatsApp per bulan (total langganan). */
  whatsappQuotaMonthly: number;
  /** Kuota balasan AI CS per bulan; 0 = tanpa AI. */
  aiQuotaMonthly: number;
  features: string[];
};

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'starter',
    name: 'Starter',
    pricePerOutletMonthlyRp: 49000,
    maxOutlets: 1,
    whatsappQuotaMonthly: 300,
    aiQuotaMonthly: 0,
    features: ['Kasir (POS)', 'Katalog digital', 'QRIS', '300 pesan WhatsApp/bulan', 'Tanpa AI'],
  },
  {
    id: 'growth',
    name: 'Growth',
    pricePerOutletMonthlyRp: 129000,
    maxOutlets: 1,
    whatsappQuotaMonthly: 1500,
    aiQuotaMonthly: 1000,
    features: [
      'Semua fitur Starter',
      'AI CS 1.000 balasan/bulan',
      '1.500 pesan WhatsApp/bulan',
    ],
  },
  {
    id: 'bisnis',
    name: 'Bisnis',
    pricePerOutletMonthlyRp: 299000,
    maxOutlets: 3,
    whatsappQuotaMonthly: 4500,
    aiQuotaMonthly: 3000,
    features: [
      'Semua fitur Growth',
      'Sampai 3 outlet',
      'AI CS 3.000 balasan/bulan',
      '4.500 pesan WhatsApp/bulan',
    ],
  },
];

export const TRIAL_DAYS = 14;
/** Kuota selama trial mengikuti paket Growth. */
export const TRIAL_PLAN_ID: SubscriptionPlanId = 'growth';
export const YEARLY_MONTHS_PAID = 10;
export const TOPUP_MIN_RP = 25000;
export const OVERAGE_RP: Record<UsageKind, number> = { whatsapp: 20, ai: 150 };
/** Nilai konversi token lama ke saldo rupiah bersama. */
export const LEGACY_TOKEN_VALUE_RP = 1000;

export function planById(id: unknown): SubscriptionPlan | null {
  return SUBSCRIPTION_PLANS.find((p) => p.id === id) ?? null;
}

export function clampOutlets(plan: SubscriptionPlan, outlets: unknown): number {
  const n = typeof outlets === 'number' && Number.isFinite(outlets) ? Math.floor(outlets) : 1;
  return Math.min(plan.maxOutlets, Math.max(1, n));
}

/** Total harga paket (Rp) untuk jumlah outlet & siklus tagihan. */
export function planPriceRp(
  plan: SubscriptionPlan,
  outlets: unknown,
  billing: BillingCycle,
): number {
  const monthly = plan.pricePerOutletMonthlyRp * clampOutlets(plan, outlets);
  return billing === 'yearly' ? monthly * YEARLY_MONTHS_PAID : monthly;
}

/** Harga paket dalam token lama (saldo yang sudah dimiliki tenant). */
export function planPriceLegacyTokens(
  plan: SubscriptionPlan,
  outlets: unknown,
  billing: BillingCycle,
): number {
  return planPriceRp(plan, outlets, billing) / LEGACY_TOKEN_VALUE_RP;
}

/** Saldo token lama -> rupiah bersama (tidak hangus). */
export function legacyTokensToRp(tokens: number): number {
  return (Number.isFinite(tokens) ? tokens : 0) * LEGACY_TOKEN_VALUE_RP;
}

export type UsageDecision =
  | { allowed: true; source: 'quota' | 'overage'; chargeRp: number }
  | { allowed: false; reason: 'no-ai-on-plan' | 'insufficient-balance'; chargeRp: number };

/**
 * Keputusan gerbang kuota satu pemakaian (1 pesan WA / 1 balasan AI).
 * - Paket aktif & kuota tersisa: gratis dari kuota.
 * - Kuota habis: potong saldo bersama tarif kelebihan.
 * - Starter tanpa AI: AI ditolak (upgrade), tidak bisa dibeli satuan.
 * - Tanpa paket aktif (tenant lama): tetap jalan dari saldo bersama
 *   tarif kelebihan, supaya layanan lama tidak putus mendadak.
 */
export function decideUsage(input: {
  plan: SubscriptionPlan | null;
  planActive: boolean;
  kind: UsageKind;
  usedThisPeriod: number;
  balanceRp: number;
}): UsageDecision {
  const chargeRp = OVERAGE_RP[input.kind];
  if (input.planActive && input.plan) {
    const quota =
      input.kind === 'whatsapp' ? input.plan.whatsappQuotaMonthly : input.plan.aiQuotaMonthly;
    if (quota === 0) return { allowed: false, reason: 'no-ai-on-plan', chargeRp };
    if (input.usedThisPeriod < quota) return { allowed: true, source: 'quota', chargeRp: 0 };
  }
  if (input.balanceRp >= chargeRp) return { allowed: true, source: 'overage', chargeRp };
  return { allowed: false, reason: 'insufficient-balance', chargeRp };
}

export function usageBlockedMessage(kind: UsageKind, reason: string): string {
  if (reason === 'no-ai-on-plan') {
    return 'Paket Starter tidak termasuk AI. Upgrade ke Growth atau Bisnis untuk memakai AI CS.';
  }
  const label = kind === 'whatsapp' ? 'pesan WhatsApp' : 'balasan AI';
  return `Kuota ${label} habis dan saldo token tidak cukup untuk kelebihan Rp${OVERAGE_RP[kind].toLocaleString('id-ID')}. Silakan top up (min Rp${TOPUP_MIN_RP.toLocaleString('id-ID')}) atau upgrade paket.`;
}
